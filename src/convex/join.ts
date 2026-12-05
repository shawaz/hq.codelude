/**
 * Public /join intake and the admin review of those requests.
 *
 * Positions stay in the existing headcount table. Only status "open" is
 * public. Applications and access requests are written here, rate-limited
 * the same way as OTP codes (per email, and per IP when the Next.js route
 * presents OTP_INTERNAL_SECRET).
 */

import { v } from "convex/values";
import { action, internalQuery, mutation, query } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { chargeWindow } from "./otp";
import {
  MAX_SENDS_PER_EMAIL,
  MAX_SENDS_PER_IP,
  isValidEmail,
  normalizeEmail,
  secretsMatch,
} from "./otpLogic";
import { findUserByEmail } from "./otp";
import { hrRecipients, sendPlainEmail } from "./joinMail";
import { requireAdmin } from "./team";

const CONFIRMATION =
  "Thanks, HR has been notified. You'll get an email once your access is added.";

function trustedIp(ip: string | undefined, secret: string | undefined): string {
  const configured = process.env.OTP_INTERNAL_SECRET ?? "";
  const value = ip?.trim().slice(0, 64) ?? "";
  if (!value || !configured || !secret || !secretsMatch(secret, configured)) return "";
  return value;
}

export const listOpen = query({
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.db
      .query("positions")
      .withIndex("by_status", (q) => q.eq("status", "open"))
      .collect();
    return rows
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((row) => ({
        _id: row._id,
        title: row.title,
        department: row.department,
        location: row.location ?? "",
        type: row.type,
        description: row.description ?? "",
        applyUrl: row.applyUrl ?? "",
        venture: row.venture,
      }));
  },
});

export const submitApplication = mutation({
  args: {
    positionId: v.id("positions"),
    name: v.string(),
    email: v.string(),
    link: v.optional(v.string()),
    note: v.optional(v.string()),
    ip: v.optional(v.string()),
    secret: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const email = normalizeEmail(args.email);
    const name = args.name.trim().slice(0, 120);
    if (!isValidEmail(email) || name.length < 2) return { ok: false as const, reason: "invalid" as const };

    const position = await ctx.db.get(args.positionId);
    if (!position || position.status !== "open" || position.applyUrl) {
      return { ok: false as const, reason: "closed" as const };
    }

    const emailLimited = await chargeWindow(ctx, `join-apply:email:${email}`, MAX_SENDS_PER_EMAIL);
    const ip = trustedIp(args.ip, args.secret);
    const ipLimited = ip ? await chargeWindow(ctx, `join-apply:ip:${ip}`, MAX_SENDS_PER_IP) : false;
    if (emailLimited || ipLimited) return { ok: false as const, reason: "limited" as const };

    const link = args.link?.trim().slice(0, 500) || undefined;
    await ctx.db.insert("applications", {
      name,
      email,
      position: position.title,
      positionId: position._id,
      venture: position.venture,
      source: "join",
      status: "new",
      notes: args.note?.trim().slice(0, 1000) || undefined,
      link,
      createdAt: Date.now(),
    });
    return { ok: true as const };
  },
});

export const applicationsFor = query({
  args: { positionId: v.id("positions") },
  handler: async (ctx, { positionId }) => {
    const admin = await requireAdmin(ctx).catch(() => null);
    if (!admin) return [];
    const rows = await ctx.db
      .query("applications")
      .withIndex("by_positionId", (q) => q.eq("positionId", positionId))
      .collect();
    return rows
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((row) => ({
        _id: row._id,
        name: row.name,
        email: row.email ?? "",
        link: row.link ?? "",
        notes: row.notes ?? "",
        createdAt: row.createdAt,
        status: row.status,
      }));
  },
});

export const notifyHr = mutation({
  args: {
    name: v.string(),
    email: v.string(),
    role: v.string(),
    note: v.optional(v.string()),
    ip: v.optional(v.string()),
    secret: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const email = normalizeEmail(args.email);
    const name = args.name.trim().slice(0, 120);
    const role = args.role.trim().slice(0, 120);
    if (!isValidEmail(email) || name.length < 2 || role.length < 2) {
      return { ok: false as const, reason: "invalid" as const };
    }

    const emailLimited = await chargeWindow(ctx, `join-notify:email:${email}`, MAX_SENDS_PER_EMAIL);
    const ip = trustedIp(args.ip, args.secret);
    const ipLimited = ip ? await chargeWindow(ctx, `join-notify:ip:${ip}`, MAX_SENDS_PER_IP) : false;
    if (emailLimited || ipLimited) return { ok: false as const, reason: "limited" as const };

    const requestId = await ctx.db.insert("accessRequests", {
      name,
      email,
      role,
      note: args.note?.trim().slice(0, 1000) || undefined,
      status: "pending",
      createdAt: Date.now(),
    });
    return { ok: true as const, requestId, confirmation: CONFIRMATION };
  },
});

export const listPending = query({
  args: {},
  handler: async (ctx) => {
    const admin = await requireAdmin(ctx).catch(() => null);
    if (!admin) return [];
    const rows = await ctx.db
      .query("accessRequests")
      .withIndex("by_status", (q) => q.eq("status", "pending"))
      .collect();
    return rows.sort((a, b) => b.createdAt - a.createdAt);
  },
});

const roleArg = v.union(v.literal("admin"), v.literal("member"));

export const approveRequest = mutation({
  args: {
    requestId: v.id("accessRequests"),
    role: roleArg,
    notify: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const actor = await requireAdmin(ctx);
    const request = await ctx.db.get(args.requestId);
    if (!request || request.status !== "pending") throw new Error("That request is no longer pending");

    const email = normalizeEmail(request.email);
    const existing = await findUserByEmail(ctx, email);
    if (existing?.role === "admin" && existing.status !== "inactive" && args.role !== "admin") {
      const admins = (await ctx.db.query("users").collect()).filter(
        (user) => user.role === "admin" && user.status !== "inactive",
      );
      if (admins.length <= 1) {
        throw new Error("You are the only admin — promote someone else first");
      }
    }

    let userId: Id<"users">;
    if (existing) {
      await ctx.db.patch(existing._id, {
        email,
        name: request.name || existing.name,
        title: request.role,
        role: args.role,
        status: "active",
        ...(args.role === "admin" ? { access: undefined } : {}),
      });
      userId = existing._id;
    } else {
      userId = await ctx.db.insert("users", {
        email,
        name: request.name,
        title: request.role,
        role: args.role,
        status: "active",
        access: args.role === "admin" ? undefined : [],
      });
    }

    await ctx.db.patch(request._id, {
      status: "approved",
      resolvedAt: Date.now(),
      resolvedBy: actor._id,
    });
    return { userId, email, notify: args.notify !== false };
  },
});

export const dismissRequest = mutation({
  args: { requestId: v.id("accessRequests") },
  handler: async (ctx, args) => {
    const actor = await requireAdmin(ctx);
    const request = await ctx.db.get(args.requestId);
    if (!request || request.status !== "pending") throw new Error("That request is no longer pending");
    await ctx.db.patch(request._id, {
      status: "dismissed",
      resolvedAt: Date.now(),
      resolvedBy: actor._id,
    });
  },
});

export const viewerIsAdmin = internalQuery({
  args: {},
  handler: async (ctx) => (await requireAdmin(ctx).catch(() => null)) !== null,
});

export const getRequest = internalQuery({
  args: { requestId: v.id("accessRequests") },
  handler: async (ctx, { requestId }) => ctx.db.get(requestId),
});

export const sendHrNotice = action({
  args: { requestId: v.id("accessRequests"), secret: v.string() },
  handler: async (ctx, args) => {
    const configured = process.env.OTP_INTERNAL_SECRET ?? "";
    if (!configured || !secretsMatch(args.secret, configured)) return;
    const row = await ctx.runQuery(internal.join.getRequest, { requestId: args.requestId });
    if (!row) return;
    const lines = [
      `${row.name} asked to be added to Codelude HQ.`,
      `Email: ${row.email}`,
      `Role / team: ${row.role}`,
      row.note ? `Note: ${row.note}` : "",
      "",
      "Review it on the Team page under Pending access requests.",
    ].filter(Boolean);
    await sendPlainEmail(hrRecipients(), "HQ access request", lines.join("\n"));
  },
});

export const sendGrantedNotice = action({
  args: { requestId: v.id("accessRequests") },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Not authenticated");
    const allowed = await ctx.runQuery(internal.join.viewerIsAdmin, {});
    if (!allowed) throw new Error("Admin access required");
    const row = await ctx.runQuery(internal.join.getRequest, { requestId: args.requestId });
    if (!row || row.status !== "approved") return;
    const origin = (process.env.SITE_URL ?? "https://hq.codelude.com").replace(/\/$/, "");
    await sendPlainEmail(
      [row.email],
      "You can sign in to Codelude HQ",
      [
        `Hi ${row.name},`,
        "",
        `Your HQ access is ready. Sign in at ${origin} with ${row.email}.`,
        "We will email you a one-time code. There is no password.",
      ].join("\n"),
    );
  },
});
