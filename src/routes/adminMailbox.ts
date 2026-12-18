import { createBusinessEmailDrafts } from "../services/businessEmailDrafts";
import { createBusinessEmailSender } from "../services/businessEmailSender";

import { prisma as contactPrisma } from "../db";
import { createMailboxRecognition } from "../services/agents/mailboxRecognition";
import { createCommercialContactMemory } from "../services/agents/commercialContactMemory";

import { Router } from "express";
import { requireAdmin } from "../auth/requireAdmin";
import { listBusinessInbox, readBusinessMessage } from "../services/businessMailbox";

const router = Router();

router.use((_req, res, next) => {
  res.setHeader("Cache-Control", "private, no-store");
  next();
});

router.use(requireAdmin);

router.use((_req, res, next) => {
  const founderId = process.env.BUSINESS_MAIL_FOUNDER_USER_ID;

  if (!founderId || res.locals.adminUserId !== founderId) {
    return res.status(403).json({
      error: "BUSINESS_MAIL_FOUNDER_ACCESS_REQUIRED",
    });
  }

  return next();
});

router.get("/status", (_req, res) => {
  res.json({
    configured:
      process.env.BUSINESS_MAIL_ENABLED === "true" &&
      Boolean(process.env.BUSINESS_MAIL_PASSWORD),
    mailbox: "dimitri@tunereach.app",
    readOnly: true,
    automaticSending: false,
  });
});

router.get("/inbox", async (_req, res) => {
  try {
    const inbox = await listBusinessInbox();
    const messages = await Promise.all(
      inbox.messages.map(async message => ({
        ...message,
        recognition: await mailboxRecognition.recognize(message.from),
      }))
    );

    return res.json({
      ...inbox,
      messages,
    });
  } catch (error) {
    const code =
      error instanceof Error ? error.message : "";

    if (code === "BUSINESS_MAIL_NOT_CONFIGURED") {
      return res.status(503).json({
        error: "BUSINESS_MAIL_NOT_CONFIGURED",
      });
    }

    if (code === "BUSINESS_MAIL_BUSY") {
      return res.status(429).json({
        error: "BUSINESS_MAIL_BUSY",
      });
    }

    return res.status(502).json({
      error: "BUSINESS_MAIL_CONNECTION_FAILED",
    });
  }
});

router.get("/messages/:uid", async (req, res) => {
  const rawUid = req.params.uid;

  if (!/^[1-9]\d{0,9}$/.test(rawUid)) {
    return res.status(400).json({
      error: "INVALID_MESSAGE_UID",
    });
  }

  try {
    const message = await readBusinessMessage(Number(rawUid));

    const recognition = await mailboxRecognition.recognize(
      message.fromAddresses
    );

    return res.json({
      ...message,
      recognition,
    });
  } catch (error) {
    const code = error instanceof Error ? error.message : "";

    const statuses: Record<string, number> = {
      INVALID_MESSAGE_UID: 400,
      MESSAGE_NOT_FOUND: 404,
      MESSAGE_TOO_LARGE: 413,
      BUSINESS_MAIL_BUSY: 429,
      BUSINESS_MAIL_NOT_CONFIGURED: 503,
    };

    if (Object.prototype.hasOwnProperty.call(statuses, code)) {
      return res.status(statuses[code]).json({ error: code });
    }

    return res.status(502).json({
      error: "BUSINESS_MAIL_CONNECTION_FAILED",
    });
  }
});

const mailboxRecognition = createMailboxRecognition(contactPrisma);
const contactMemory = createCommercialContactMemory(contactPrisma);

function contactError(error: unknown) {
  const code = error instanceof Error ? error.message : "";

  const statuses: Record<string, number> = {
    INVALID_COMMERCIAL_EMAIL: 400,
    INVALID_CONTACT_NAME: 400,
    CONTACT_CONFIRMATION_REQUIRED: 400,
    AGENT_LEAD_NOT_FOUND: 404,
        BRAVE_RESEARCH_ONLY: 409,
    CONTACT_BLOCKED: 409,
  };

  if (Object.prototype.hasOwnProperty.call(statuses, code)) {
    return { status: statuses[code], error: code };
  }

  return {
    status: 500,
    error: "COMMERCIAL_CONTACT_REQUEST_FAILED",
  };
}

router.get("/contacts/:leadId", async (req, res) => {
  try {
    const contacts = await contactPrisma.agentLeadContact.findMany({
      where: { leadId: req.params.leadId },
      orderBy: [{ active: "desc" }, { createdAt: "desc" }],
      take: 100,
    });

    return res.json({
      ok: true,
      contacts,
      automaticSending: false,
    });
  } catch (error) {
    const result = contactError(error);
    return res.status(result.status).json({ error: result.error });
  }
});

router.post("/contacts/:leadId", async (req, res) => {
  try {
    const { email, displayName, confirmed } = req.body ?? {};

    if (
      typeof email !== "string" ||
      (displayName !== undefined && typeof displayName !== "string") ||
      confirmed !== true
    ) {
      return res.status(400).json({
        error: "INVALID_CONTACT_CONFIRMATION",
      });
    }

    const contact = await contactMemory.confirmContact({
      leadId: req.params.leadId,
      email,
      displayName,
      confirmed,
    });

    return res.json({
      ok: true,
      contact,
      outreachAllowed: false,
      automaticSending: false,
    });
  } catch (error) {
    const result = contactError(error);
    return res.status(result.status).json({ error: result.error });
  }
});

router.post("/contacts/:leadId/:contactId/deactivate", async (req, res) => {
  try {
    if (req.body?.confirmed !== true) {
      return res.status(400).json({
        error: "CONTACT_CONFIRMATION_REQUIRED",
      });
    }

    const result = await contactMemory.deactivateContact(
      req.params.leadId,
      req.params.contactId
    );

    if (result.count !== 1) {
      return res.status(404).json({
        error: "ACTIVE_CONTACT_NOT_FOUND",
      });
    }

    return res.json({
      ok: true,
      automaticSending: false,
    });
  } catch (error) {
    const result = contactError(error);
    return res.status(result.status).json({ error: result.error });
  }
});

router.post("/recognize-sender", async (req, res) => {
  try {
    if (typeof req.body?.email !== "string") {
      return res.status(400).json({
        error: "INVALID_COMMERCIAL_EMAIL",
      });
    }

    const recognition = await contactMemory.recognizeSender(
      req.body.email
    );

    return res.json({
      ok: true,
      recognition,
      automaticSending: false,
    });
  } catch (error) {
    const result = contactError(error);
    return res.status(result.status).json({ error: result.error });
  }
});

const businessDrafts = createBusinessEmailDrafts(contactPrisma);
const businessSender = createBusinessEmailSender(contactPrisma);

function businessEmailError(error: unknown) {
  const code = error instanceof Error ? error.message : "";

  const statuses: Record<string, number> = {
    FOUNDER_ACCESS_REQUIRED: 403,
    BUSINESS_MAIL_SENDING_DISABLED: 503,
    BUSINESS_MAIL_NOT_CONFIGURED: 503,
    BUSINESS_MAIL_BUSY: 429,
    INVALID_BUSINESS_DRAFT: 400,
    INVALID_COMMERCIAL_EMAIL: 400,
    INVALID_LEAD_ID: 400,
    INVALID_DRAFT_VERSION: 400,
    INVALID_REPLY_REFERENCE: 400,
    INVALID_REPLY_MESSAGE_ID: 400,
    INVALID_REPLY_RECIPIENT: 400,
    AMBIGUOUS_REPLY_RECIPIENT: 400,
    INVALID_BUSINESS_EMAIL_KIND: 400,
    BUSINESS_SEND_CONFIRMATION_REQUIRED: 400,
    BUSINESS_DRAFT_NOT_FOUND: 404,
    AGENT_LEAD_NOT_FOUND: 404,
        BRAVE_RESEARCH_ONLY: 409,
    MESSAGE_NOT_FOUND: 404,
    MESSAGE_TOO_LARGE: 413,
    CONTACT_BLOCKED: 409,
    BUSINESS_RECIPIENT_BLOCKED: 409,
    COMMERCIAL_RELATIONSHIP_REQUIRED: 409,
    COMMERCIAL_CONTACT_NOT_CONFIRMED: 409,
    REPLY_CONTACT_NOT_CONFIRMED: 409,
    COMMERCIAL_PERMISSION_REQUIRED: 409,
    AGENT_PREPARED_DRAFT_STALE: 409,
    AGENT_PREPARED_DRAFT_CONTACT_LOCKED: 409,
    BUSINESS_DRAFT_NOT_EDITABLE: 409,
    BUSINESS_DRAFT_NOT_DELETABLE: 409,
    BUSINESS_DRAFT_NOT_SENDABLE: 409,
    BUSINESS_DRAFT_VERSION_CHANGED: 409,
    BUSINESS_DRAFT_RESERVATION_FAILED: 409,
    MAILBOX_UID_VALIDITY_CHANGED: 409,
    BUSINESS_SEND_RECONCILIATION_REQUIRED: 409,
  };

  if (Object.prototype.hasOwnProperty.call(statuses, code)) {
    return { status: statuses[code], error: code };
  }

  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "P2034"
  ) {
    return {
      status: 409,
      error: "BUSINESS_EMAIL_TRANSACTION_CONFLICT",
    };
  }

  return {
    status: 500,
    error: "BUSINESS_EMAIL_REQUEST_FAILED",
  };
}

router.get("/sending-status", (_req, res) => {
  return res.json({
    ok: true,
    enabled:
      process.env.BUSINESS_MAIL_ENABLED === "true" &&
      process.env.BUSINESS_MAIL_SEND_ENABLED === "true" &&
      process.env.RENDER === "true" &&
      process.env.NODE_ENV === "production" &&
      Boolean(process.env.BUSINESS_MAIL_PASSWORD),
    mailbox: "dimitri@tunereach.app",
    founderApprovalRequired: true,
    automaticSending: false,
  });
});

router.get("/drafts", async (_req, res) => {
  try {
    const drafts = await businessDrafts.listDrafts(
      res.locals.adminUserId
    );

    return res.json({
      ok: true,
      drafts,
      automaticSending: false,
    });
  } catch (error) {
    const result = businessEmailError(error);
    return res.status(result.status).json({ error: result.error });
  }
});

router.get("/drafts/:id", async (req, res) => {
  try {
    const draft = await businessDrafts.getDraft(
      req.params.id,
      res.locals.adminUserId
    );

    return res.json({ ok: true, draft });
  } catch (error) {
    const result = businessEmailError(error);
    return res.status(result.status).json({ error: result.error });
  }
});

router.post("/drafts", async (req, res) => {
  try {
    const { recipient, subject, body, leadId } = req.body ?? {};

    const draft = await businessDrafts.createDraft(
      { recipient, subject, body, leadId },
      res.locals.adminUserId
    );

    return res.status(201).json({ ok: true, draft });
  } catch (error) {
    const result = businessEmailError(error);
    return res.status(result.status).json({ error: result.error });
  }
});

router.post("/drafts/reply", async (req, res) => {
  try {
    const { uid, uidValidity, body, leadId } = req.body ?? {};

    const draft = await businessDrafts.createReplyDraft(
      { uid, uidValidity, body, leadId },
      res.locals.adminUserId
    );

    return res.status(201).json({ ok: true, draft });
  } catch (error) {
    const result = businessEmailError(error);
    return res.status(result.status).json({ error: result.error });
  }
});

router.patch("/drafts/:id", async (req, res) => {
  try {
    const { recipient, subject, body, leadId } = req.body ?? {};

    const draft = await businessDrafts.updateDraft(
      req.params.id,
      { recipient, subject, body, leadId },
      res.locals.adminUserId
    );

    return res.json({ ok: true, draft });
  } catch (error) {
    const result = businessEmailError(error);
    return res.status(result.status).json({ error: result.error });
  }
});

router.patch("/drafts/:id/reply", async (req, res) => {
  try {
    const draft = await businessDrafts.updateReplyDraft(
      req.params.id,
      req.body?.body,
      res.locals.adminUserId
    );

    return res.json({ ok: true, draft });
  } catch (error) {
    const result = businessEmailError(error);
    return res.status(result.status).json({ error: result.error });
  }
});

router.delete("/drafts/:id", async (req, res) => {
  try {
    if (req.body?.confirmed !== true) {
      return res.status(400).json({
        error: "DRAFT_DELETE_CONFIRMATION_REQUIRED",
      });
    }

    const result = await businessDrafts.deleteDraft(
      req.params.id,
      res.locals.adminUserId
    );

    return res.json({ ok: true, ...result });
  } catch (error) {
    const result = businessEmailError(error);
    return res.status(result.status).json({ error: result.error });
  }
});

router.post("/drafts/:id/send", async (req, res) => {
  try {
    const {
      confirmed,
      expectedUpdatedAt,
      approvalNote,
    } = req.body ?? {};

    const draft = await businessSender.sendDraft(
      req.params.id,
      {
        confirmed,
        expectedUpdatedAt,
        approvalNote,
      },
      res.locals.adminUserId
    );

    return res.json({
      ok: true,
      draft,
      smtpAccepted: draft.status === "SENT",
      deliveryConfirmed: false,
      automaticSending: false,
    });
  } catch (error) {
    const result = businessEmailError(error);
    return res.status(result.status).json({ error: result.error });
  }
});

export default router;