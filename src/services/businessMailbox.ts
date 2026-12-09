import { simpleParser } from "mailparser";
import { ImapFlow } from "imapflow";

let mailboxBusy = false;

export async function listBusinessInbox() {
  const password = process.env.BUSINESS_MAIL_PASSWORD;

  if (
    process.env.BUSINESS_MAIL_ENABLED !== "true" ||
    !password
  ) {
    throw new Error("BUSINESS_MAIL_NOT_CONFIGURED");
  }

  if (mailboxBusy) {
    throw new Error("BUSINESS_MAIL_BUSY");
  }

  const client = new ImapFlow({
    host: "imap.porkbun.com",
    port: 993,
    secure: true,
    auth: {
      user: "dimitri@tunereach.app",
      pass: password,
    },
    logger: false,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
    tls: {
      rejectUnauthorized: true,
    },
  });

  mailboxBusy = true;

  client.on("error", () => {});

  const deadline = setTimeout(() => {
    client.close();
  }, 30000);

  try {
    await client.connect();

    const lock = await client.getMailboxLock(
      "INBOX",
      { readOnly: true }
    );

    try {
      const mailbox = client.mailbox;

      if (!mailbox) {
        throw new Error("BUSINESS_MAILBOX_UNAVAILABLE");
      }

      const total = mailbox.exists;
      const uidValidity = mailbox.uidValidity.toString();
      const messages = [];

      if (total > 0) {
        const start = Math.max(1, total - 24);

        for await (const message of client.fetch(
          `${start}:${total}`,
          {
            uid: true,
            envelope: true,
            flags: true,
            internalDate: true,
          }
        )) {
          messages.push({
            uid: message.uid,
            subject: message.envelope?.subject || "(No subject)",
            receivedAt: message.internalDate || null,
            from: (message.envelope?.from || []).map(
              sender => ({
                name: sender.name || "",
                address: sender.address || "",
              })
            ),
            date:
              message.envelope?.date ||
              message.internalDate ||
              null,
            unread: !message.flags?.has("\\Seen"),
          });
        }
      }

      return {
        mailbox: "dimitri@tunereach.app",
        folder: "INBOX",
        total,
        messages: messages.reverse(),
        uidValidity,
        readOnly: true,
        automaticSending: false,
      };
    } finally {
      lock.release();
    }
  } finally {
    try {
      if (client.usable) {
        await client.logout();
      }
    } catch {
      // Connection cleanup only.
    } finally {
      clearTimeout(deadline);
      mailboxBusy = false;
      client.close();
    }
  }
}

export async function readBusinessMessage(uid: number, expectedUidValidity?: string) {
  const password = process.env.BUSINESS_MAIL_PASSWORD;

  if (
    process.env.BUSINESS_MAIL_ENABLED !== "true" ||
    !password
  ) {
    throw new Error("BUSINESS_MAIL_NOT_CONFIGURED");
  }

  if (!Number.isSafeInteger(uid) || uid < 1 || uid > 4294967295) {
    throw new Error("INVALID_MESSAGE_UID");
  }

  if (mailboxBusy) {
    throw new Error("BUSINESS_MAIL_BUSY");
  }

  const client = new ImapFlow({
    host: "imap.porkbun.com",
    port: 993,
    secure: true,
    auth: {
      user: "dimitri@tunereach.app",
      pass: password,
    },
    logger: false,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
    tls: {
      rejectUnauthorized: true,
    },
  });

  mailboxBusy = true;

  client.on("error", () => {});

  const deadline = setTimeout(() => {
    client.close();
  }, 30000);

  try {
    await client.connect();

    const lock = await client.getMailboxLock(
      "INBOX",
      { readOnly: true }
    );

    try {
      const uidValidity = client.mailbox
        ? client.mailbox.uidValidity.toString()
        : "";

      if (
        !uidValidity ||
        (expectedUidValidity !== undefined &&
          expectedUidValidity !== uidValidity)
      ) {
        throw new Error("MAILBOX_UID_VALIDITY_CHANGED");
      }

      const metadata = await client.fetchOne(
        String(uid),
        { uid: true, size: true },
        { uid: true }
      );

      if (!metadata) {
        throw new Error("MESSAGE_NOT_FOUND");
      }

      const maxBytes = 5 * 1024 * 1024;

      if (
        typeof metadata.size !== "number" ||
        metadata.size > maxBytes
      ) {
        throw new Error("MESSAGE_TOO_LARGE");
      }

      const message = await client.fetchOne(
        String(uid),
        {
          uid: true,
          source: true,
          flags: true,
          internalDate: true,
        },
        { uid: true }
      );

      if (!message || !message.source) {
        throw new Error("MESSAGE_NOT_FOUND");
      }

      if (message.source.length > maxBytes) {
        throw new Error("MESSAGE_TOO_LARGE");
      }

      const parsed = await simpleParser(message.source, {
        skipHtmlToText: false,
        skipTextToHtml: true,
        skipImageLinks: true,
      });

      return {
        uid: message.uid,
        subject: parsed.subject || "(No subject)",
        uidValidity,
        messageId: parsed.messageId || null,
        replyToAddresses: (parsed.replyTo?.value || []).map(sender => ({
          name: sender.name || "",
          address: sender.address || "",
        })),
        from: parsed.from?.text || "",
        fromAddresses: (parsed.from?.value || []).map(sender => ({
          name: sender.name || "",
          address: sender.address || "",
        })),
        to: Array.isArray(parsed.to)
          ? parsed.to.map(item => item.text).join(", ")
          : parsed.to?.text || "",
        date: parsed.date || message.internalDate || null,
        text: (parsed.text || "No readable text available.")
          .slice(0, 200000),
        unread: !message.flags?.has("\\Seen"),
        attachmentCount: parsed.attachments.length,
        readOnly: true,
        automaticSending: false,
      };
    } finally {
      lock.release();
    }
  } finally {
    try {
      if (client.usable) {
        await client.logout();
      }
    } catch {
      // Connection cleanup only.
    } finally {
      clearTimeout(deadline);
      mailboxBusy = false;
      client.close();
    }
  }
}