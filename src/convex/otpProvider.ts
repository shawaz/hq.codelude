import { Email } from "@convex-dev/auth/providers/Email";
import type { GenericActionCtx } from "convex/server";
import { internal } from "./_generated/api";
import type { DataModel } from "./_generated/dataModel";
import { OTP_MAX_AGE_SECONDS, OTP_PROVIDER_ID, normalizeEmail } from "./otpLogic";
import { sendOtpEmail } from "./otpSend";

/**
 * Convex Auth email OTP. Codes are 6 digits, expire in 10 minutes, and the
 * library stores only a SHA-256 hash (authVerificationCodes) and deletes it
 * on use. Account creation is refused in auth.ts before this send runs.
 *
 * The Auth.js type lists one argument; the Convex runtime passes the action
 * ctx as the second, which is how the send can re-check the team gate.
 */
export const ResendOTP = Email({
  id: OTP_PROVIDER_ID,
  maxAge: OTP_MAX_AGE_SECONDS,
  async generateVerificationToken() {
    const bytes = new Uint32Array(1);
    crypto.getRandomValues(bytes);
    return (bytes[0]! % 1_000_000).toString().padStart(6, "0");
  },
  async sendVerificationRequest(
    params: { identifier: string; token: string },
    ctx?: GenericActionCtx<DataModel>,
  ) {
    const email = normalizeEmail(params.identifier);
    if (!ctx) throw new Error("Could not send email");
    const allowed = await ctx.runQuery(internal.otp.eligible, { email });
    if (!allowed) {
      console.error("otp send blocked");
      return;
    }
    await sendOtpEmail(email, params.token);
  },
});
