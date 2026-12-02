import { NextResponse } from "next/server";
import { ConvexHttpClient } from "convex/browser";
import { api } from "@/convex/_generated/api";
import {
  OTP_INVALID_EMAIL_MESSAGE,
  OTP_NEUTRAL_MESSAGE,
  OTP_PROVIDER_ID,
  OTP_RATE_LIMIT_MESSAGE,
  isValidEmail,
  normalizeEmail,
} from "@/convex/otpLogic";

export const runtime = "nodejs";

/**
 * The browser talks to this route, not to `auth:signIn`, when asking for a code.
 * Every accepted address gets the same JSON so the response does not reveal
 * who is on the team. IP rate limits are applied here, where the address is
 * the one nginx or the platform set, and the shared secret never reaches the client.
 */
export async function POST(req: Request) {
  const started = Date.now();
  let email = "";
  try {
    const body = (await req.json()) as { email?: unknown };
    email = typeof body.email === "string" ? normalizeEmail(body.email) : "";
  } catch {
    email = "";
  }

  if (!isValidEmail(email)) {
    return NextResponse.json(
      { proceed: false, message: OTP_INVALID_EMAIL_MESSAGE },
      { status: 400 },
    );
  }

  const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!convexUrl) {
    console.error("otp request: NEXT_PUBLIC_CONVEX_URL is not set");
    return NextResponse.json({ proceed: true, message: OTP_NEUTRAL_MESSAGE });
  }

  const secret = process.env.OTP_INTERNAL_SECRET ?? "";
  if (!secret) {
    console.error("otp request: OTP_INTERNAL_SECRET is not set; IP limit is off");
  }

  const client = new ConvexHttpClient(convexUrl);
  try {
    const prepared = await client.mutation(api.otp.prepare, {
      email,
      ip: clientIp(req),
      secret,
    });
    if (prepared.limited) {
      return NextResponse.json({ proceed: false, message: OTP_RATE_LIMIT_MESSAGE });
    }
    await client.action(api.auth.signIn, {
      provider: OTP_PROVIDER_ID,
      params: { email },
    });
  } catch (error) {
    // Unknown addresses throw inside the sign-in mutation. That is the gate,
    // not a different outcome for the person at the keyboard.
    console.error(
      "otp request did not send",
      error instanceof Error ? error.message : "error",
    );
  }

  // Failures return in a few milliseconds and successes wait on Resend.
  // Pad the fast path so timing is a poor membership oracle.
  const wait = 700 - (Date.now() - started);
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));

  return NextResponse.json({ proceed: true, message: OTP_NEUTRAL_MESSAGE });
}

function clientIp(req: Request): string {
  const real = req.headers.get("x-real-ip")?.trim();
  if (real) return real;
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]!.trim();
  return "";
}
