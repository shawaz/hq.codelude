/**
 * Sends the sign-in code through Resend's HTTP API.
 *
 * Runs inside the Convex Auth email provider, so this uses fetch rather than
 * the Resend SDK (the Convex runtime has no Node built-ins the SDK may touch).
 * The same RESEND_API_KEY the Next app uses for NDA mail must be set on the
 * Convex deployment as well.
 */

export async function sendOtpEmail(email: string, code: string): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.AUTH_EMAIL_FROM;

  if (!apiKey || !from) {
    // Local only. Never set this on the droplet or on Vercel — it prints the code.
    if (process.env.OTP_DEV_LOG === "true") {
      console.info(`HQ OTP dev code for ${email}: ${code}`);
      return;
    }
    throw new Error("Email is not configured");
  }

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [email],
      subject: "Your Codelude HQ sign-in code",
      text: [
        `Your sign-in code is ${code}.`,
        "It expires in 10 minutes and can only be used once.",
        "If you did not request this, you can ignore this email.",
      ].join("\n"),
    }),
  });

  if (!response.ok) {
    const body = await response.text();
    console.error("Resend OTP send failed", response.status, body.slice(0, 300));
    throw new Error("Could not send email");
  }
}
