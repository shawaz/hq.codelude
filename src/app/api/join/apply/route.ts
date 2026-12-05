import { NextResponse } from "next/server";
import { ConvexHttpClient } from "convex/browser";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { clientIp } from "@/lib/request-ip";
import { OTP_RATE_LIMIT_MESSAGE } from "@/convex/otpLogic";

export const runtime = "nodejs";

export async function POST(req: Request) {
  let body: {
    positionId?: string;
    name?: string;
    email?: string;
    link?: string;
    note?: string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, message: "Check the form and try again." }, { status: 400 });
  }
  const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!convexUrl || !body.positionId) {
    return NextResponse.json({ ok: false, message: "Check the form and try again." }, { status: 400 });
  }
  const client = new ConvexHttpClient(convexUrl);
  try {
    const result = await client.mutation(api.join.submitApplication, {
      positionId: body.positionId as Id<"positions">,
      name: body.name ?? "",
      email: body.email ?? "",
      link: body.link,
      note: body.note,
      ip: clientIp(req),
      secret: process.env.OTP_INTERNAL_SECRET ?? "",
    });
    if (result.ok) {
      return NextResponse.json({ ok: true, message: "Application received. We'll be in touch." });
    }
    if (result.reason === "limited") {
      return NextResponse.json({ ok: false, message: OTP_RATE_LIMIT_MESSAGE });
    }
    if (result.reason === "closed") {
      return NextResponse.json({ ok: false, message: "This role is no longer open." });
    }
    return NextResponse.json({ ok: false, message: "Enter your name and a valid email." }, { status: 400 });
  } catch (error) {
    console.error("join apply failed", error instanceof Error ? error.message : "error");
    return NextResponse.json({ ok: false, message: "Something went wrong. Try again." }, { status: 500 });
  }
}
