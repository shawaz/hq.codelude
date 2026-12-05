import { NextResponse } from "next/server";
import { ConvexHttpClient } from "convex/browser";
import { api } from "@/convex/_generated/api";
import { clientIp } from "@/lib/request-ip";
import { OTP_RATE_LIMIT_MESSAGE } from "@/convex/otpLogic";

export const runtime = "nodejs";

const CONFIRMATION =
  "Thanks, HR has been notified. You'll get an email once your access is added.";

export async function POST(req: Request) {
  let body: { name?: string; email?: string; role?: string; note?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, message: "Check the form and try again." }, { status: 400 });
  }
  const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!convexUrl) {
    return NextResponse.json({ ok: true, message: CONFIRMATION });
  }
  const secret = process.env.OTP_INTERNAL_SECRET ?? "";
  const client = new ConvexHttpClient(convexUrl);
  try {
    const result = await client.mutation(api.join.notifyHr, {
      name: body.name ?? "",
      email: body.email ?? "",
      role: body.role ?? "",
      note: body.note,
      ip: clientIp(req),
      secret,
    });
    if (!result.ok && result.reason === "limited") {
      return NextResponse.json({ ok: false, message: OTP_RATE_LIMIT_MESSAGE });
    }
    if (!result.ok) {
      return NextResponse.json({ ok: false, message: "Enter your name, a valid email, and your role." }, { status: 400 });
    }
    await client.action(api.join.sendHrNotice, { requestId: result.requestId, secret }).catch((error) => {
      console.error("HR email failed", error instanceof Error ? error.message : "error");
    });
    return NextResponse.json({ ok: true, message: result.confirmation });
  } catch (error) {
    console.error("join notify failed", error instanceof Error ? error.message : "error");
    return NextResponse.json({ ok: true, message: CONFIRMATION });
  }
}
