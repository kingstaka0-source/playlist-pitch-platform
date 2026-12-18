import type { BusinessEmailDraft, PrismaClient } from "@prisma/client";
import { isAgentPreparedDraft } from "./agents/commercialPreparationRules";
import { readBusinessMessage } from "./businessMailbox";
import { normalizeCommercialEmail } from "./agents/commercialContactMemory";

type DraftInput = {
  recipient: string;
  subject: string;
  body: string;
  leadId?: string;
};

function validateDraft(input: DraftInput) {
  if (
    typeof input.recipient !== "string" ||
    typeof input.subject !== "string" ||
    typeof input.body !== "string"
  ) {
    throw new Error("INVALID_BUSINESS_DRAFT");
  }

  const recipient = normalizeCommercialEmail(input.recipient);
  const subject = input.subject.trim();
  const body = input.body.trim();

  if (
    !subject ||
    subject.length > 200 ||
    /[\r\n\x00]/.test(subject) ||
    !body ||
    body.length > 20000 ||
    body.includes("\x00")
  ) {
    throw new Error("INVALID_BUSINESS_DRAFT");
  }

  if (
    input.leadId !== undefined &&
    (
      typeof input.leadId !== "string" ||
      !input.leadId.trim() ||
      input.leadId.length > 200
    )
  ) {
    throw new Error("INVALID_LEAD_ID");
  }

  return {
    recipient,
    subject,
    body,
    leadId: input.leadId || null,
  };
}

export function serializeBusinessDraft(draft: BusinessEmailDraft) {
  return {
    ...draft,
    replyToMailboxUid:
      draft.replyToMailboxUid?.toString() ?? null,
    automaticSending: false,
    agentPrepared: isAgentPreparedDraft(draft.id),
  };
}

export function createBusinessEmailDrafts(prisma: PrismaClient) {
  async function createDraft(
    input: DraftInput,
    founderId: string
  ) {
    if (!founderId) {
      throw new Error("FOUNDER_ACCESS_REQUIRED");
    }

    const data = validateDraft(input);

    return prisma.$transaction(async tx => {
      if (data.leadId) {
        const lead = await tx.agentLead.findUnique({
          where: { id: data.leadId },
        });

        if (!lead) {
          throw new Error("AGENT_LEAD_NOT_FOUND");
        }

        if (lead.sourceType === "BRAVE_STORAGE_RIGHTS") {
            throw new Error("BRAVE_RESEARCH_ONLY");
        }

        if (lead.status === "DO_NOT_CONTACT") {
          throw new Error("CONTACT_BLOCKED");
        }
      }

      const draft = await tx.businessEmailDraft.create({
        data: {
          ...data,
          createdBy: founderId,
          kind: "COMPOSE",
          status: "DRAFT",
        },
      });

      return serializeBusinessDraft(draft);
    });
  }

  async function listDrafts(founderId: string) {
    if (!founderId) {
      throw new Error("FOUNDER_ACCESS_REQUIRED");
    }

    const drafts = await prisma.businessEmailDraft.findMany({
      where: { createdBy: founderId, status: { not: "DISMISSED" } },
      orderBy: { updatedAt: "desc" },
      take: 100,
    });

    return drafts.map(serializeBusinessDraft);
  }

  async function getDraft(id: string, founderId: string) {
    if (!founderId) {
      throw new Error("FOUNDER_ACCESS_REQUIRED");
    }

    const draft = await prisma.businessEmailDraft.findFirst({
      where: {
        id,
        createdBy: founderId,
        status: { not: "DISMISSED" },
      },
    });

    if (!draft) {
      throw new Error("BUSINESS_DRAFT_NOT_FOUND");
    }

    return serializeBusinessDraft(draft);
  }

  async function updateDraft(
    id: string,
    input: DraftInput,
    founderId: string
  ) {
    if (!founderId) {
      throw new Error("FOUNDER_ACCESS_REQUIRED");
    }

    const data = validateDraft(input);

    return prisma.$transaction(async tx => {
      if (isAgentPreparedDraft(id)) {
        const original = await tx.businessEmailDraft.findFirst({
          where: { id, createdBy: founderId, status: "DRAFT" },
          select: { leadId: true, recipient: true },
        });
        if (!original || original.leadId !== data.leadId || original.recipient !== data.recipient) {
          throw new Error("AGENT_PREPARED_DRAFT_CONTACT_LOCKED");
        }
      }
      if (data.leadId) {
        const lead = await tx.agentLead.findUnique({
          where: { id: data.leadId },
        });

        if (!lead) {
          throw new Error("AGENT_LEAD_NOT_FOUND");
        }

        if (lead.sourceType === "BRAVE_STORAGE_RIGHTS") {
            throw new Error("BRAVE_RESEARCH_ONLY");
        }

        if (lead.status === "DO_NOT_CONTACT") {
          throw new Error("CONTACT_BLOCKED");
        }
      }

      const result = await tx.businessEmailDraft.updateMany({
        where: {
          id,
          createdBy: founderId,
          status: "DRAFT",
          kind: "COMPOSE",
        },
        data: {
          ...data,
          approvedBy: null,
          approvedAt: null,
          approvalNote: null,
        },
      });

      if (result.count !== 1) {
        throw new Error("BUSINESS_DRAFT_NOT_EDITABLE");
      }

      const draft = await tx.businessEmailDraft.findUniqueOrThrow({
        where: { id },
      });

      return serializeBusinessDraft(draft);
    });
  }

  async function deleteDraft(id: string, founderId: string) {
    if (!founderId) {
      throw new Error("FOUNDER_ACCESS_REQUIRED");
    }

    const where = { id, createdBy: founderId, status: "DRAFT", sendStartedAt: null };
    // Retain a minimal dismissal receipt to prevent regeneration of a rejected agent proposal.
    // The draft's text and recipient are removed; the receipt is not a sendable draft.
    const result = isAgentPreparedDraft(id)
      ? await prisma.businessEmailDraft.updateMany({
          where,
          data: { status: "DISMISSED", subject: "", body: "", recipient: "", leadId: null },
        })
      : await prisma.businessEmailDraft.deleteMany({ where });

    if (result.count !== 1) {
      throw new Error("BUSINESS_DRAFT_NOT_DELETABLE");
    }

    return {
      deleted: true,
      automaticSending: false,
    };
  }

  async function createReplyDraft(
    input: {
      uid: number;
      uidValidity: string;
      body: string;
      leadId?: string;
    },
    founderId: string
  ) {
    if (!founderId) {
      throw new Error("FOUNDER_ACCESS_REQUIRED");
    }

    if (
      !Number.isSafeInteger(input.uid) ||
      input.uid < 1 ||
      input.uid > 4294967295 ||
      typeof input.uidValidity !== "string" ||
      !/^\d{1,20}$/.test(input.uidValidity)
    ) {
      throw new Error("INVALID_REPLY_REFERENCE");
    }

    const message = await readBusinessMessage(
      input.uid,
      input.uidValidity
    );

    const addresses = message.replyToAddresses.length
      ? message.replyToAddresses
      : message.fromAddresses;

    if (addresses.length !== 1) {
      throw new Error("AMBIGUOUS_REPLY_RECIPIENT");
    }

    const recipient = normalizeCommercialEmail(
      addresses[0].address
    );

    if (recipient === "dimitri@tunereach.app") {
      throw new Error("INVALID_REPLY_RECIPIENT");
    }

    const messageId = message.messageId;

    if (
      !messageId ||
      messageId.length > 998 ||
      !/^<[^<>\s]+>$/.test(messageId)
    ) {
      throw new Error("INVALID_REPLY_MESSAGE_ID");
    }

    const originalSubject = message.subject
      .replace(/[\r\n\x00]/g, " ")
      .trim();

    const subject = (
      /^re:/i.test(originalSubject)
        ? originalSubject
        : `Re: ${originalSubject}`
    ).slice(0, 200);

    const data = validateDraft({
      recipient,
      subject,
      body: input.body,
      leadId: input.leadId,
    });

    return prisma.$transaction(async tx => {
      if (data.leadId) {
        const lead = await tx.agentLead.findUnique({
          where: { id: data.leadId },
        });

        if (!lead) {
          throw new Error("AGENT_LEAD_NOT_FOUND");
        }

        if (lead.sourceType === "BRAVE_STORAGE_RIGHTS") {
            throw new Error("BRAVE_RESEARCH_ONLY");
        }

        if (lead.status === "DO_NOT_CONTACT") {
          throw new Error("CONTACT_BLOCKED");
        }

        const contact = await tx.agentLeadContact.findFirst({
          where: {
            leadId: data.leadId,
            email: recipient,
            active: true,
            confirmedAt: { not: null },
          },
        });

        if (!contact) {
          throw new Error("REPLY_CONTACT_NOT_CONFIRMED");
        }
      }

      const draft = await tx.businessEmailDraft.create({
        data: {
          ...data,
          createdBy: founderId,
          kind: "REPLY",
          status: "DRAFT",
          replyToMessageId: messageId,
          replyToMailboxUid: BigInt(message.uid),
          replyToUidValidity: message.uidValidity,
        },
      });

      return serializeBusinessDraft(draft);
    });
  }

  async function updateReplyDraft(
    id: string,
    body: string,
    founderId: string
  ) {
    if (!founderId) {
      throw new Error("FOUNDER_ACCESS_REQUIRED");
    }

    if (
      typeof body !== "string" ||
      !body.trim() ||
      body.trim().length > 20000 ||
      body.includes("\x00")
    ) {
      throw new Error("INVALID_BUSINESS_DRAFT");
    }

    return prisma.$transaction(async tx => {
      const result = await tx.businessEmailDraft.updateMany({
        where: {
          id,
          createdBy: founderId,
          status: "DRAFT",
          kind: "REPLY",
        },
        data: {
          body: body.trim(),
          approvedBy: null,
          approvedAt: null,
          approvalNote: null,
        },
      });

      if (result.count !== 1) {
        throw new Error("BUSINESS_DRAFT_NOT_EDITABLE");
      }

      const draft = await tx.businessEmailDraft.findUniqueOrThrow({
        where: { id },
      });

      return serializeBusinessDraft(draft);
    });
  }

  return {
    createDraft,
    createReplyDraft,
    updateReplyDraft,
    listDrafts,
    getDraft,
    updateDraft,
    deleteDraft,
  };
}