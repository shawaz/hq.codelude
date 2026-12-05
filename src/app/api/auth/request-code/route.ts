import { NextResponse } from "next/server";
import { ConvexHttpClient } from "convex/browser";
import { api } from "@/convex/_generated/api";
import { clientIp } from "@/lib/request-ip";
import {
  OTP_INVALID_EMAIL_MESSAGE,
  OTP_PROVIDER_ID,
  OTP_RATE_LIMIT_MESSAGE,
  isValidEmail,
  normalizeEmail,
} from "@/convex/otpLogic";

export const runtime = "nodejs";

/**
 * Asks Convex whether this address may receive a code, then sends one only
 * when the answer is `sent`. Rate limits are counted before that answer, so
 * repeated checks of many addresses still hit the same email and IP windows.
 */
export async function POST(req: Request) {
  let email = "";
  try {
    const body = (await req.json()) as { email?: unknown };
    email = typeof body.email === "string" ? normalizeEmail(body.email) : "";
  } catch {
    email = "";
  }

  if (!isValidEmail(email)) {
    return NextResponse.json(
      { status: "invalid", message: OTP_INVALID_EMAIL_MESSAGE },
      { status: 400 },
    );
  }

  const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!convexUrl) {
    console.error("otp request: NEXT_PUBLIC_CONVEX_URL is not set");
    return NextResponse.json(
      { status: "error", message: "Something went wrong. Try again." },
      { status: 500 },
    );
  }

  const secret = process.env.OTP_INTERNAL_SECRET ?? "";
  if (!secret) {
    console.error("otp request: OTP_INTERNAL_SECRET is not set; IP limit is off");
  }

  const client = new ConvexHttpClient(convexUrl);
  let prepared: { status: "invalid" | "limited" | "not_member" | "sent" };
  try {
    prepared = await client.mutation(api.otp.prepare, {
      email,
      ip: clientIp(req),
      secret,
    });
  } catch (error) {
    console.error("otp prepare failed", error instanceof Error ? error.message : "error");
    return NextResponse.json(
      { status: "error", message: "Something went wrong. Try again." },
      { status: 500 },
    );
  }

  if (prepared.status === "invalid") {
    return NextResponse.json(
      { status: "invalid", message: OTP_INVALID_EMAIL_MESSAGE },
      { status: 400 },
    );
  }
  if (prepared.status === "limited") {
    return NextResponse.json({ status: "limited", message: OTP_RATE_LIMIT_MESSAGE });
  }
  if (prepared.status === "not_member") {
    return NextResponse.json({ status: "not_member" });
  }

  try {
    await client.action(api.auth.signIn, {
      provider: OTP_PROVIDER_ID,
      params: { email },
    });
  } catch (error) {
    console.error("otp send failed", error instanceof Error ? error.message : "error");
    return NextResponse.json(
      { status: "error", message: "Something went wrong. Try again." },
      { status: 500 },
    );
  }

  return NextResponse.json({ status: "sent" });
}
