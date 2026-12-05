/**
 * Team gate in front of Convex Auth's email OTP.
 *
 * The library creates the user document inside the same mutation that stores
 * the hashed code, and only then calls `sendVerificationRequest`. `redeemTicket`
 * runs in that mutation: if it throws, Convex rolls the transaction back, so
 * an address that is not on the team gets neither an account nor a code.
 *
 * `prepare` is a separate mutation so the rate-limit write commits even when
 * the later sign-in throws. It does not say whether the address is on the team.
 */

import { v } from "convex/values";
import { internalMutation, internalQuery, mutation } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { normalizeAccess } from "./access";
import { liveScopeNames } from "./scopes";
import {
  MAX_SENDS_PER_EMAIL,
  MAX_SENDS_PER_IP,
  SEND_WINDOW_MS,
  SIGN_IN_FAILED,
  TICKET_TTL_MS,
  bootstrapAdminEmails,
  bumpRate,
  isBootstrapAdmin,
  isValidEmail,
  normalizeEmail,
  secretsMatch,
  type RateState,
} from "./otpLogic";

type DbCtx = QueryCtx | MutationCtx;

export async function findUserByEmail(
  ctx: DbCtx,
  email: string,
): Promise<Doc<"users"> | null> {
  const normalized = normalizeEmail(email);
  const exact = await ctx.db
    .query("users")
    .withIndex("email", (q) => q.eq("email", normalized))
    .unique();
  if (exact) return exact;
  // Google sign-in stored whatever case the IdP sent. The team is small.
  const all = await ctx.db.query("users").collect();
  return all.find((u) => normalizeEmail(u.email ?? "") === normalized) ?? null;
}

async function findInvite(
  ctx: DbCtx,
  email: string,
): Promise<Doc<"invites"> | null> {
  return await ctx.db
    .query("invites")
    .withIndex("by_email", (q) => q.eq("email", normalizeEmail(email)))
    .unique();
}

/** Create or promote the bootstrap admin. Idempotent. */
export async function ensureAdminUser(
  ctx: MutationCtx,
  email: string,
): Promise<Id<"users">> {
  const normalized = normalizeEmail(email);
  const existing = await findUserByEmail(ctx, normalized);
  if (existing) {
    await ctx.db.patch(existing._id, {
      email: normalized,
      role: "admin",
      status: "active",
      access: undefined,
    });
    return existing._id;
  }

  const invite = await findInvite(ctx, normalized);
  const userId = await ctx.db.insert("users", {
    email: normalized,
    name: invite?.name,
    title: invite?.title,
    role: "admin",
    status: "active",
    access: undefined,
    ventureRoles: invite?.ventureRoles,
  });
  if (invite) await ctx.db.delete(invite._id);
  return userId;
}

/**
 * Active members, pending invites, and bootstrap admins who are not
 * deactivated may receive a code. A deactivated user is refused even if
 * their address is still listed in HQ_ADMIN_EMAILS.
 */
export async function mayReceiveCode(ctx: DbCtx, email: string): Promise<boolean> {
  const normalized = normalizeEmail(email);
  if (!isValidEmail(normalized)) return false;
  const user = await findUserByEmail(ctx, normalized);
  if (user) return user.status !== "inactive";
  if (isBootstrapAdmin(normalized)) return true;
  return (await findInvite(ctx, normalized)) !== null;
}

export const eligible = internalQuery({
  args: { email: v.string() },
  handler: async (ctx, { email }) => mayReceiveCode(ctx, email),
});

export async function chargeWindow(
  ctx: MutationCtx,
  key: string,
  max: number,
): Promise<boolean> {
  const rows = await ctx.db
    .query("otpRateLimits")
    .withIndex("by_key", (q) => q.eq("key", key))
    .collect();
  const current = rows[0] ?? null;
  for (const extra of rows.slice(1)) await ctx.db.delete(extra._id);

  const state: RateState | null = current
    ? { windowStart: current.windowStart, count: current.count }
    : null;
  const { limited, next } = bumpRate(state, Date.now(), SEND_WINDOW_MS, max);
  if (current) await ctx.db.patch(current._id, next);
  else await ctx.db.insert("otpRateLimits", { key, ...next });
  return limited;
}

/**
 * Count every code request, including ones that are not on the team, then
 * say which outcome it was. A ticket is written only for someone who may
 * receive a code, and only when the email and IP windows still have room.
 * The IP counter applies when `secret` matches OTP_INTERNAL_SECRET.
 */
export const prepare = mutation({
  args: {
    email: v.string(),
    ip: v.optional(v.string()),
    secret: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const email = normalizeEmail(args.email);
    if (!isValidEmail(email)) return { status: "invalid" as const };

    const emailLimited = await chargeWindow(ctx, `email:${email}`, MAX_SENDS_PER_EMAIL);
    let ipLimited = false;
    const configured = process.env.OTP_INTERNAL_SECRET ?? "";
    const ip = args.ip?.trim().slice(0, 64) ?? "";
    if (ip && configured && args.secret && secretsMatch(args.secret, configured)) {
      ipLimited = await chargeWindow(ctx, `ip:${ip}`, MAX_SENDS_PER_IP);
    }

    const existing = await ctx.db
      .query("otpTickets")
      .withIndex("by_email", (q) => q.eq("email", email))
      .collect();
    for (const row of existing) await ctx.db.delete(row._id);

    if (emailLimited || ipLimited) return { status: "limited" as const };
    if (!(await mayReceiveCode(ctx, email))) return { status: "not_member" as const };

    await ctx.db.insert("otpTickets", {
      email,
      expiresAt: Date.now() + TICKET_TTL_MS,
    });
    return { status: "sent" as const };
  },
});

/**
 * Called from Convex Auth while it is creating the verification code.
 * Throws SIGN_IN_FAILED for anyone who is not on the team, which rolls
 * back the user insert and the code. Does not send email.
 */
export async function redeemTicket(
  ctx: MutationCtx,
  rawEmail: string,
): Promise<Id<"users">> {
  const email = normalizeEmail(rawEmail);
  if (!isValidEmail(email)) throw new Error(SIGN_IN_FAILED);

  const tickets = await ctx.db
    .query("otpTickets")
    .withIndex("by_email", (q) => q.eq("email", email))
    .collect();
  const now = Date.now();
  const valid = tickets.some((t) => t.expiresAt > now);
  for (const ticket of tickets) await ctx.db.delete(ticket._id);
  if (!valid) throw new Error(SIGN_IN_FAILED);

  const user = await findUserByEmail(ctx, email);
  if (user) {
    if (user.status === "inactive") throw new Error(SIGN_IN_FAILED);
    if (isBootstrapAdmin(email)) return await ensureAdminUser(ctx, email);
    if (user.email !== email) await ctx.db.patch(user._id, { email });
    return user._id;
  }

  const invite = await findInvite(ctx, email);
  if (invite) {
    if (isBootstrapAdmin(email)) return await ensureAdminUser(ctx, email);
    const live = await liveScopeNames(ctx);
    const userId = await ctx.db.insert("users", {
      email,
      name: invite.name,
      title: invite.title,
      role: invite.role,
      status: "active",
      access:
        invite.role === "admin"
          ? undefined
          : normalizeAccess(invite.access, live),
      ventureRoles: invite.ventureRoles,
    });
    await ctx.db.delete(invite._id);
    return userId;
  }

  if (isBootstrapAdmin(email)) return await ensureAdminUser(ctx, email);
  throw new Error(SIGN_IN_FAILED);
}

/**
 * Second step of the email provider, after the code matches.
 * Re-checks that the member is still active. A code issued just before
 * deactivation must not open a session.
 */
export async function finishVerification(
  ctx: MutationCtx,
  args: { existingUserId: Id<"users"> | null; email: string },
): Promise<Id<"users">> {
  const email = normalizeEmail(args.email);
  if (!args.existingUserId) throw new Error(SIGN_IN_FAILED);

  const existing = await ctx.db.get(args.existingUserId);
  if (!existing || existing.status === "inactive") throw new Error(SIGN_IN_FAILED);

  if (isBootstrapAdmin(email)) {
    const userId = await ensureAdminUser(ctx, email);
    const promoted = await ctx.db.get(userId);
    if (!promoted || promoted.status === "inactive") throw new Error(SIGN_IN_FAILED);
    await ctx.db.patch(userId, { emailVerificationTime: Date.now() });
    return userId;
  }

  await ctx.db.patch(existing._id, {
    emailVerificationTime: Date.now(),
    ...(isValidEmail(email) && existing.email !== email ? { email } : {}),
  });
  return existing._id;
}

/** Idempotent. Reads HQ_ADMIN_EMAILS on the Convex deployment. */
export const seedBootstrapAdmins = internalMutation({
  args: {},
  handler: async (ctx) => {
    const emails = bootstrapAdminEmails();
    for (const email of emails) await ensureAdminUser(ctx, email);
    return { count: emails.length };
  },
});
