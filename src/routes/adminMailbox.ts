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

export default router;