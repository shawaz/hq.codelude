import { bootstrapAdminEmails, isValidEmail, normalizeEmail } from "./otpLogic";

/** HR inboxes, then the break-glass admins when HR is not configured. */
export function hrRecipients(): string[] {
  const listed = (process.env.HR_NOTIFY_EMAILS ?? "")
    .split(",")
    .map((part) => normalizeEmail(part))
    .filter((email) => isValidEmail(email));
  return listed.length > 0 ? [...new Set(listed)] : bootstrapAdminEmails();
}

export async function sendPlainEmail(to: string[], subject: string, text: string): Promise<void> {
  const recipients = [...new Set(to.map((email) => normalizeEmail(email)).filter(isValidEmail))];
  if (recipients.length === 0) {
    console.error("join mail: no recipients");
    return;
  }
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.AUTH_EMAIL_FROM;
  if (!apiKey || !from) {
    if (process.env.OTP_DEV_LOG === "true") {
      console.info(`join mail dev to ${recipients.join(", ")}: ${subject}`);
      return;
    }
    console.error("join mail: email is not configured");
    return;
  }
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ from, to: recipients, subject, text }),
  });
  if (!response.ok) {
    const body = await response.text();
    console.error("join mail failed", response.status, body.slice(0, 300));
  }
}
