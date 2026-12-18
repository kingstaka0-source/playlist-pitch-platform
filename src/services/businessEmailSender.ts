import * as nodemailer from "nodemailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport";
import { randomUUID } from "crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { assertPreparedDraftCurrent } from "./agents/commercialPreparation";
import { serializeBusinessDraft } from "./businessEmailDrafts";
import { normalizeCommercialEmail } from "./agents/commercialContactMemory";

const MAILBOX = "dimitri@tunereach.app";

export function createBusinessEmailSender(prisma: PrismaClient) {
  async function sendDraft(
    id: string,
    input: {
      confirmed: boolean;
      expectedUpdatedAt: string;
      approvalNote: string;
    },
    founderId: string
  ) {
    if (
      !founderId ||
      founderId !== process.env.BUSINESS_MAIL_FOUNDER_USER_ID
    ) {
      throw new Error("FOUNDER_ACCESS_REQUIRED");
    }

    if (
      process.env.BUSINESS_MAIL_ENABLED !== "true" ||
      process.env.BUSINESS_MAIL_SEND_ENABLED !== "true" ||
      process.env.RENDER !== "true" ||
      process.env.NODE_ENV !== "production" ||
      !process.env.BUSINESS_MAIL_PASSWORD
    ) {
      throw new Error("BUSINESS_MAIL_SENDING_DISABLED");
    }

    if (
      input.confirmed !== true ||
      typeof input.approvalNote !== "string" ||
      !input.approvalNote.trim() ||
      input.approvalNote.length > 2000 ||
      typeof input.expectedUpdatedAt !== "string"
    ) {
      throw new Error("BUSINESS_SEND_CONFIRMATION_REQUIRED");
    }

    const expectedDate = new Date(input.expectedUpdatedAt);

    if (!Number.isFinite(expectedDate.getTime())) {
      throw new Error("INVALID_DRAFT_VERSION");
    }

    const reserved = await prisma.$transaction(async tx => {
      const draft = await tx.businessEmailDraft.findFirst({
        where: {
          id,
          createdBy: founderId,
        },
      });

      if (!draft) {
        throw new Error("BUSINESS_DRAFT_NOT_FOUND");
      }

      if (
        draft.status !== "DRAFT" ||
        draft.sendStartedAt ||
        draft.messageId
      ) {
        throw new Error("BUSINESS_DRAFT_NOT_SENDABLE");
      }

      if (
        draft.updatedAt.getTime() !== expectedDate.getTime()
      ) {
        throw new Error("BUSINESS_DRAFT_VERSION_CHANGED");
      }

      const recipient = normalizeCommercialEmail(draft.recipient);
      const domain = recipient.split("@")[1];

      if (
        recipient !== draft.recipient ||
        recipient === MAILBOX ||
        /^(.*\.)?example\.(com|org|net)$/.test(domain) ||
        /(^|\.)(invalid|test|example|localhost)$/.test(domain)
      ) {
        throw new Error("BUSINESS_RECIPIENT_BLOCKED");
      }

      if (
        !draft.subject.trim() ||
        draft.subject.length > 200 ||
        /[\r\n\x00]/.test(draft.subject) ||
        !draft.body.trim() ||
        draft.body.length > 20000 ||
        draft.body.includes("\x00")
      ) {
        throw new Error("INVALID_BUSINESS_DRAFT");
      }

      if (!draft.leadId) {
        throw new Error("COMMERCIAL_RELATIONSHIP_REQUIRED");
      }

      const lead = await tx.agentLead.findUnique({
        where: { id: draft.leadId },
      });

      if (
        !lead ||
        ["DO_NOT_CONTACT", "NOT_INTERESTED"].includes(lead.status)
      ) {
        throw new Error("CONTACT_BLOCKED");
      }

      if (lead.sourceType === "BRAVE_STORAGE_RIGHTS") {
        throw new Error("BRAVE_RESEARCH_ONLY");
      }

      const blockedContact = await tx.agentLeadContact.findFirst({
        where: {
          email: recipient,
          lead: {
            is: {
              status: {
                in: ["DO_NOT_CONTACT", "NOT_INTERESTED"],
              },
            },
          },
        },
      });

      if (blockedContact) {
        throw new Error("CONTACT_BLOCKED");
      }

      const contact = await tx.agentLeadContact.findFirst({
        where: {
          leadId: draft.leadId,
          email: recipient,
          active: true,
          confirmedAt: { not: null },
        },
      });

      if (!contact) {
        throw new Error("COMMERCIAL_CONTACT_NOT_CONFIRMED");
      }

      if (draft.kind === "COMPOSE") {
        if (
          !lead.identityVerified ||
          !lead.contactVerified ||
          !lead.consentVerified ||
          ![
            "READY_FOR_OUTREACH",
            "CONTACTED",
            "FOLLOW_UP_DUE",
            "REPLIED",
            "CONVERTED",
          ].includes(lead.status)
        ) {
          throw new Error("COMMERCIAL_PERMISSION_REQUIRED");
        }
      } else if (draft.kind === "REPLY") {
        if (
          !draft.replyToMessageId ||
          !/^<[^<>\s]+>$/.test(draft.replyToMessageId) ||
          draft.replyToMessageId.length > 998 ||
          !draft.replyToMailboxUid ||
          !draft.replyToUidValidity
        ) {
          throw new Error("INVALID_REPLY_REFERENCE");
        }
      } else {
        throw new Error("INVALID_BUSINESS_EMAIL_KIND");
      }

      await assertPreparedDraftCurrent(tx, draft, lead);

      const now = new Date();
      const messageId = `<${randomUUID()}@tunereach.app>`;

      const result = await tx.businessEmailDraft.updateMany({
        where: {
          id,
          createdBy: founderId,
          status: "DRAFT",
          updatedAt: expectedDate,
          sendStartedAt: null,
          messageId: null,
        },
        data: {
          status: "SENDING",
          approvedBy: founderId,
          approvedAt: now,
          approvalNote: input.approvalNote.trim(),
          messageId,
          sendStartedAt: now,
          lastError: null,
        },
      });

      if (result.count !== 1) {
        throw new Error("BUSINESS_DRAFT_RESERVATION_FAILED");
      }

      return tx.businessEmailDraft.findUniqueOrThrow({
        where: { id },
      });
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      timeout: 15000,
    });

    let outcome = "UNKNOWN";
    let lastError: string | null = "SMTP_OUTCOME_UNCERTAIN";

    try {
      const smtpOptions: SMTPTransport.Options = {
        host: "smtp.porkbun.com",
        port: 50587,
        secure: false,
        requireTLS: true,
        auth: {
          user: MAILBOX,
          pass: process.env.BUSINESS_MAIL_PASSWORD!,
        },
        tls: {
          rejectUnauthorized: true,
          minVersion: "TLSv1.2",
        },
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 20000,
        logger: false,
        debug: false,
        disableFileAccess: true,
        disableUrlAccess: true,
      };

      const transport = nodemailer.createTransport(smtpOptions);

      try {
        const info = await transport.sendMail({
          from: {
            name: "Dimitri | TuneReach",
            address: MAILBOX,
          },
          to: reserved.recipient,
          envelope: {
            from: MAILBOX,
            to: [reserved.recipient],
          },
          subject: reserved.subject,
          text: reserved.body,
          messageId: reserved.messageId!,
          ...(reserved.kind === "REPLY"
            ? {
                inReplyTo: reserved.replyToMessageId!,
                references: reserved.replyToMessageId!,
              }
            : {}),
        });

        if (
          info.accepted.length === 1 &&
          info.rejected.length === 0
        ) {
          outcome = "SENT";
          lastError = null;
        }
      } finally {
        transport.close();
      }
    } catch {
      // Never retry automatically after an SMTP attempt.
      outcome = "UNKNOWN";
      lastError = "SMTP_OUTCOME_UNCERTAIN";
    }

    const draft = await prisma.$transaction(async tx => {
      const completedAt = new Date();

      const finalized = await tx.businessEmailDraft.updateMany({
        where: {
          id,
          createdBy: founderId,
          status: "SENDING",
          messageId: reserved.messageId,
        },
        data: {
          status: outcome,
          sentAt: outcome === "SENT" ? completedAt : null,
          lastError,
        },
      });

      if (finalized.count !== 1) {
        throw new Error("BUSINESS_SEND_RECONCILIATION_REQUIRED");
      }

      const saved = await tx.businessEmailDraft.findUniqueOrThrow({
        where: { id },
      });

      if (outcome !== "SENT" || !saved.leadId) {
        return saved;
      }

      const lead = await tx.agentLead.findUnique({
        where: { id: saved.leadId },
      });

      if (!lead) {
        return saved;
      }

      const evidence = lead.evidence;

      if (
        evidence !== null &&
        (typeof evidence !== "object" || Array.isArray(evidence))
      ) {
        throw new Error("INVALID_EXISTING_EVIDENCE");
      }

      const existing = (evidence ?? {}) as Prisma.JsonObject;
      const previousHistory = existing.commercialHistory;

      if (
        previousHistory !== undefined &&
        !Array.isArray(previousHistory)
      ) {
        throw new Error("INVALID_COMMERCIAL_HISTORY");
      }

      const history = previousHistory ?? [];

      const alreadyRecorded = history.some(entry =>
        entry !== null &&
        typeof entry === "object" &&
        !Array.isArray(entry) &&
        entry.businessEmailDraftId === saved.id
      );

      if (alreadyRecorded) {
        return saved;
      }

      let action = "BUSINESS_EMAIL_SENT_HISTORY";
      let nextStatus = lead.status;
      let scheduleFollowUp = false;

      if (lead.status === "READY_FOR_OUTREACH") {
        action = "CONTACTED";
        nextStatus = "CONTACTED";
        scheduleFollowUp = true;
      } else if (lead.status === "FOLLOW_UP_DUE") {
        action = "FOLLOW_UP_SENT";
        nextStatus = "CONTACTED";
        scheduleFollowUp = true;
      }

      const nextEvidence: Prisma.InputJsonObject = {
        ...existing,
        commercialHistory: [
          ...history,
          {
            action,
            note: "Founder-approved business email accepted by SMTP.",
            occurredAt: completedAt.toISOString(),
            recordedAt: completedAt.toISOString(),
            source: "BUSINESS_EMAIL",
            businessEmailDraftId: saved.id,
            messageId: saved.messageId,
            approvedBy: founderId,
          },
        ],
      };

      await tx.agentLead.update({
        where: { id: lead.id },
        data: {
          status: nextStatus,
          evidence: nextEvidence,
          lastReviewedAt: completedAt,
          outreachAllowed: false,
        },
      });

      if (scheduleFollowUp) {
        await tx.agentTask.updateMany({
          where: {
            leadId: lead.id,
            status: {
              in: ["PENDING", "RUNNING", "WAITING_REVIEW"],
            },
          },
          data: {
            status: "CANCELLED",
            completedAt,
            lastError: "COMMERCIAL_EMAIL_SENT",
          },
        });

        await tx.agentTask.create({
          data: {
            agent: "SALES_MANAGER",
            leadId: lead.id,
            taskType: "REVIEW_COMMERCIAL_FOLLOW_UP",
            title: "Review commercial follow-up",
            priority: lead.priority,
            status: "PENDING",
            runAt: new Date(
              completedAt.getTime() + 7 * 24 * 60 * 60 * 1000
            ),
          },
        });
      }

      return saved;
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      timeout: 30000,
    });

    return serializeBusinessDraft(draft);
  }

  return { sendDraft };
}