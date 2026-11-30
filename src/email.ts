import { isReservedExampleEmail } from "./lib/emailSafety";
import { Resend } from "resend";

console.log("RESEND CONFIGURED:", !!process.env.RESEND_API_KEY);

const resend = new Resend(process.env.RESEND_API_KEY);

export async function sendEmail(input: {
  to: string;
  subject: string;
  html: string;
  text?: string;
}) {
  if (!process.env.RESEND_API_KEY) {
    throw new Error("Missing RESEND_API_KEY");
  }

  if (
    process.env.RENDER !== "true" ||
    process.env.NODE_ENV !== "production" ||
    !(process.env.CLERK_SECRET_KEY || "").startsWith("sk_live_")
  ) {
    throw new Error("EMAIL_GUARD: Email delivery disabled in development.");
  }
  if (isReservedExampleEmail(input.to)) {
    throw new Error(
      "RESERVED_EMAIL_ADDRESS: Email delivery blocked."
    );
  }

  const result = await resend.emails.send({
    from: process.env.EMAIL_FROM || "onboarding@resend.dev",
    to: input.to,
    subject: input.subject,
    html: input.html,
    text: input.text,
  });

  if (result.error) {
    throw new Error(result.error.message);
  }

  if (!result.data?.id) {
    throw new Error(
      "Resend did not return an email id. Email will not be marked as sent."
    );
  }

  return {
    messageId: result.data.id,
  };
}