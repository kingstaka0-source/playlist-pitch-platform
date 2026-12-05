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
    res.json(inbox);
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

    return res.json(message);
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

export default router;