import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { QueryCtx, MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import {
  can,
  normalizeAccess,
  venturesForPage,
  venturesForUser,
  type Grant,
  type LiveScopes,
} from "./access";
import { liveScopeNames } from "./scopes";
import { findUserByEmail } from "./otp";
import { isValidEmail, normalizeEmail } from "./otpLogic";

// ─── SHARED GUARDS ────────────────────────────────────────────────────────────
// Imported by pipeline.ts. These are the checks that make the matrix real —
// the sidebar and venture strips only hide things.

type AnyCtx = QueryCtx | MutationCtx;

/**
 * The signed-in user, or null when the JWT is missing, the user doc is gone,
 * or the member has been deactivated. Deactivation must win over a still-valid
 * access token — Convex Auth JWTs keep verifying until they expire.
 */
export async function loadActiveUser(ctx: AnyCtx): Promise<Doc<"users"> | null> {
  const userId = await getAuthUserId(ctx);
  if (userId === null) return null;
  const user = await ctx.db.get(userId);
  if (!user || user.status === "inactive") return null;
  return user;
}

/** Same check as loadActiveUser, for queries that only need the id. */
export async function activeUserId(ctx: AnyCtx): Promise<Id<"users"> | null> {
  const user = await loadActiveUser(ctx);
  return user?._id ?? null;
}

export async function requireUser(ctx: AnyCtx): Promise<Doc<"users">> {
  const user = await loadActiveUser(ctx);
  if (!user) throw new Error("Not authenticated");
  return user;
}

export async function requireAdmin(ctx: AnyCtx): Promise<Doc<"users">> {
  const user = await requireUser(ctx);
  if (user.role !== "admin") throw new Error("Admin access required");
  return user;
}

/**
 * Throw unless the caller holds a grant on (venture, page). Call this in every
 * Convex function that reads or writes venture-scoped data.
 */
export async function assertAccess(
  ctx: AnyCtx,
  venture: string,
  pageSlug: string,
): Promise<Doc<"users">> {
  const user = await requireUser(ctx);
  // Reads the live registry rather than the compiled-in one, which is what
  // lets a database-created organization pass at all. This function and
  // scopesForPage below are the only paths pipeline.ts, planDocs.ts and
  // contacts.ts take to reach can()/venturesForPage — fixing the two here
  // covers every one of their call sites without touching those files.
  if (!can(user, venture, pageSlug, await liveScopeNames(ctx))) {
    throw new Error(`No access to ${venture} · ${pageSlug}`);
  }
  return user;
}

/** Ventures the caller may see on a page — for functions that filter instead of assert. */
export async function scopesForPage(
  ctx: AnyCtx,
  pageSlug: string,
): Promise<string[]> {
  const user = await requireUser(ctx);
  return venturesForPage(user, pageSlug, await liveScopeNames(ctx));
}

// ─── VALIDATORS ───────────────────────────────────────────────────────────────

const accessValidator = v.array(
  v.object({ venture: v.string(), pages: v.array(v.string()) }),
);

const ventureRolesValidator = v.array(
  v.object({ venture: v.string(), role: v.string() }),
);

/** Drop venture roles naming a scope that does not exist. */
function cleanVentureRoles(
  roles: { venture: string; role: string }[] | undefined,
  live: LiveScopes,
): { venture: string; role: string }[] | undefined {
  if (!roles) return undefined;
  const cleaned = roles.filter(
    (r) => live.includes(r.venture) && r.role.trim().length > 0,
  );
  return cleaned.length > 0 ? cleaned : undefined;
}

async function activeAdminCount(ctx: AnyCtx): Promise<number> {
  const users = await ctx.db.query("users").collect();
  return users.filter((u) => u.role === "admin" && u.status !== "inactive").length;
}

/** Drop sessions, refresh tokens, and unused codes so a deactivated member cannot refresh. */
async function revokeSessions(ctx: MutationCtx, userId: Id<"users">, email?: string) {
  const sessions = await ctx.db
    .query("authSessions")
    .withIndex("userId", (q) => q.eq("userId", userId))
    .collect();
  for (const session of sessions) {
    const tokens = await ctx.db
      .query("authRefreshTokens")
      .withIndex("sessionId", (q) => q.eq("sessionId", session._id))
      .collect();
    for (const token of tokens) await ctx.db.delete(token._id);
    await ctx.db.delete(session._id);
  }

  const accounts = await ctx.db
    .query("authAccounts")
    .withIndex("userIdAndProvider", (q) => q.eq("userId", userId))
    .collect();
  for (const account of accounts) {
    const codes = await ctx.db
      .query("authVerificationCodes")
      .withIndex("accountId", (q) => q.eq("accountId", account._id))
      .collect();
    for (const code of codes) await ctx.db.delete(code._id);
  }

  if (email) {
    const tickets = await ctx.db
      .query("otpTickets")
      .withIndex("by_email", (q) => q.eq("email", normalizeEmail(email)))
      .collect();
    for (const ticket of tickets) await ctx.db.delete(ticket._id);
  }
}

/**
 * Admins are unrestricted by definition, so we store `undefined` rather than a
 * full matrix — otherwise their access would silently narrow the next time a
 * page is added to the registry.
 */
function accessForRole(role: "admin" | "member", access: Grant[], live: LiveScopes) {
  return role === "admin" ? undefined : normalizeAccess(access, live);
}

// ─── QUERIES ──────────────────────────────────────────────────────────────────

export const getCurrentUser = query({
  args: {},
  handler: async (ctx) => {
    const user = await loadActiveUser(ctx);
    if (!user) return null;
    return {
      name: user.name ?? "",
      email: user.email ?? "",
      image: user.image ?? undefined,
      role: user.role ?? "member",
      title: user.title ?? undefined,
      // undefined here means unrestricted — do not coerce it to [], that would
      // lock every admin out of everything.
      access: user.access,
      ventureRoles: user.ventureRoles ?? [],
      // Which organization the switcher is pointed at. Rides along on a query
      // the layout and usePageScopes already subscribe to, so the selection
      // costs no extra round trip on any page.
      activeVenture: user.activeVenture,
    };
  },
});

/**
 * Point the sidebar switcher at an organization.
 *
 * Validated, but this is not a permission: venturesForPage still decides what
 * is reachable and assertAccess still decides what the data layer hands over.
 * This only records which of the reachable organizations is on screen.
 */
export const setActiveVenture = mutation({
  args: { venture: v.string() },
  handler: async (ctx, { venture }) => {
    const user = await requireUser(ctx);
    const live = await liveScopeNames(ctx);
    if (!venturesForUser(user, live).includes(venture)) {
      throw new Error(`No access to ${venture}`);
    }
    await ctx.db.patch(user._id, { activeVenture: venture });
  },
});

/**
 * Everyone on the team, plus not-yet-signed-in invites tagged `pending` so the
 * Team page can show someone the moment they are added.
 */
export const getTeam = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await loadActiveUser(ctx);
    if (!viewer) return [];
    const userId = viewer._id;

    const isAdmin = viewer.role === "admin";
    const myVentures = new Set(venturesForUser(viewer, await liveScopeNames(ctx)));

    /** Does this person share a venture with the viewer? */
    const shares = (access: Grant[] | undefined, role?: string) => {
      if (isAdmin) return true;
      if (role === "admin" || access === undefined) return true; // admins are visible to all
      return access.some(
        (g) => g.pages.length > 0 && myVentures.has(g.venture),
      );
    };

    const users = await ctx.db.query("users").collect();
    const members = users
      .filter((u) => u._id === userId || shares(u.access, u.role))
      .map((u) => ({
        _id: u._id as string,
        pending: false,
        name: u.name ?? "",
        email: u.email ?? "",
        image: u.image ?? undefined,
        role: u.role ?? "member",
        title: u.title ?? undefined,
        // Only admins (who can edit it) see anyone's full grant matrix. A
        // member gets just enough to render the roster for their own ventures.
        access: isAdmin || u._id === userId ? u.access : visibleGrants(u.access, myVentures),
        ventureRoles: u.ventureRoles ?? [],
        status: u.status === "inactive" ? ("inactive" as const) : ("active" as const),
      }));

    // Pending invites are an admin concern — they expose an address for an
    // account that does not exist yet.
    if (!isAdmin) return members;

    const invites = await ctx.db.query("invites").collect();
    const pending = invites.map((i) => ({
      _id: i._id as string,
      pending: true,
      name: i.name ?? "",
      email: i.email,
      image: undefined,
      role: i.role,
      title: i.title ?? undefined,
      access: i.access as Grant[] | undefined,
      ventureRoles: i.ventureRoles ?? [],
      status: "active" as const,
    }));

    return [...members, ...pending];
  },
});

/** Trim someone else's matrix to the ventures the viewer already knows about. */
function visibleGrants(
  access: Grant[] | undefined,
  myVentures: Set<string>,
): Grant[] | undefined {
  if (access === undefined) return undefined;
  return access.filter((g) => myVentures.has(g.venture));
}

// ─── MUTATIONS ────────────────────────────────────────────────────────────────

/**
 * Add a team member. Handles both paths in one call: if someone with that email
 * has already signed in, patch their user doc directly; otherwise stash an
 * invite for auth.ts to apply on their first sign-in.
 */
export const inviteMember = mutation({
  args: {
    email: v.string(),
    name: v.optional(v.string()),
    title: v.optional(v.string()),
    role: v.union(v.literal("admin"), v.literal("member")),
    access: accessValidator,
    ventureRoles: v.optional(ventureRolesValidator),
  },
  handler: async (ctx, args) => {
    const actor = await requireAdmin(ctx);

    const email = normalizeEmail(args.email);
    if (!isValidEmail(email)) throw new Error("Enter a valid email address.");

    const live = await liveScopeNames(ctx);
    const access = accessForRole(args.role, args.access, live);
    const ventureRoles = cleanVentureRoles(args.ventureRoles, live);

    const existingUser = await findUserByEmail(ctx, email);

    if (existingUser) {
      if (
        existingUser.role === "admin" &&
        existingUser.status !== "inactive" &&
        args.role !== "admin" &&
        (await activeAdminCount(ctx)) <= 1
      ) {
        throw new Error("You are the only admin — promote someone else first");
      }
      await ctx.db.patch(existingUser._id, {
        email,
        role: args.role,
        title: args.title,
        access,
        ventureRoles,
        status: "active",
        ...(args.name ? { name: args.name } : {}),
      });
      return { status: "updated" as const, userId: existingUser._id };
    }

    const existingInvite = await ctx.db
      .query("invites")
      .withIndex("by_email", (q) => q.eq("email", email))
      .unique();

    const record = {
      email,
      name: args.name,
      title: args.title,
      role: args.role,
      access: normalizeAccess(args.access, live),
      ventureRoles,
      invitedBy: actor._id,
      createdAt: Date.now(),
    };

    if (existingInvite) {
      await ctx.db.patch(existingInvite._id, record);
      return { status: "invite-updated" as const, inviteId: existingInvite._id };
    }

    const inviteId = await ctx.db.insert("invites", record);
    return { status: "invited" as const, inviteId };
  },
});

/** Edit an existing member's title, role, access matrix or venture roles. */
export const updateMember = mutation({
  args: {
    userId: v.id("users"),
    title: v.optional(v.string()),
    role: v.optional(v.union(v.literal("admin"), v.literal("member"))),
    access: v.optional(accessValidator),
    ventureRoles: v.optional(ventureRolesValidator),
  },
  handler: async (ctx, args) => {
    const actor = await requireAdmin(ctx);

    const target = await ctx.db.get(args.userId);
    if (!target) throw new Error("No such member");

    const nextRole = args.role ?? target.role ?? "member";

    // Guard against an admin demoting themselves out of the last admin seat and
    // leaving nobody able to grant access to anyone.
    if (
      actor._id === args.userId &&
      target.role === "admin" &&
      nextRole !== "admin"
    ) {
      if ((await activeAdminCount(ctx)) <= 1) {
        throw new Error("You are the only admin — promote someone else first");
      }
    }

    const live = await liveScopeNames(ctx);
    await ctx.db.patch(args.userId, {
      status: "active",
      ...(args.title !== undefined ? { title: args.title } : {}),
      ...(args.role !== undefined ? { role: args.role } : {}),
      ...(args.access !== undefined
        ? { access: accessForRole(nextRole, args.access, live) }
        : {}),
      ...(args.ventureRoles !== undefined
        ? { ventureRoles: cleanVentureRoles(args.ventureRoles, live) }
        : {}),
    });
  },
});

/** Revoke a pending invite that has not been redeemed yet. */
export const revokeInvite = mutation({
  args: { inviteId: v.id("invites") },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    await ctx.db.delete(args.inviteId);
  },
});

/**
 * Deactivate a member. The user document stays so the record of who had access
 * survives, but their sessions, refresh tokens and unused codes are deleted
 * and every server check treats them as signed out.
 */
export const removeMember = mutation({
  args: { userId: v.id("users") },
  handler: async (ctx, args) => {
    const actor = await requireAdmin(ctx);
    if (actor._id === args.userId) {
      throw new Error("You cannot deactivate your own access");
    }
    const target = await ctx.db.get(args.userId);
    if (!target) throw new Error("No such member");
    if (target.role === "admin" && target.status !== "inactive" && (await activeAdminCount(ctx)) <= 1) {
      throw new Error("You cannot deactivate the only admin");
    }
    await revokeSessions(ctx, args.userId, target.email);
    await ctx.db.patch(args.userId, {
      role: "member",
      status: "inactive",
      access: [],
      ventureRoles: undefined,
    });
  },
});

/** Let a deactivated member sign in again. Page access stays as it was left. */
export const reactivateMember = mutation({
  args: { userId: v.id("users") },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const target = await ctx.db.get(args.userId);
    if (!target) throw new Error("No such member");
    await ctx.db.patch(args.userId, { status: "active" });
  },
});

/** Self-service display title. Unchanged — grants nothing. */
export const setTitle = mutation({
  args: { title: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    await ctx.db.patch(user._id, { title: args.title });
  },
});

export const setRole = mutation({
  args: {
    userId: v.id("users"),
    role: v.union(v.literal("admin"), v.literal("member")),
  },
  handler: async (ctx, args) => {
    const actor = await requireAdmin(ctx);
    const target = await ctx.db.get(args.userId);
    if (!target) throw new Error("No such member");
    if (
      actor._id === args.userId &&
      target.role === "admin" &&
      args.role !== "admin" &&
      (await activeAdminCount(ctx)) <= 1
    ) {
      throw new Error("You are the only admin — promote someone else first");
    }
    await ctx.db.patch(args.userId, {
      role: args.role,
      // Promoting to admin must clear the matrix, or `access: []` would keep
      // them locked out despite the role.
      ...(args.role === "admin" ? { access: undefined } : {}),
    });
  },
});
