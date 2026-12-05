import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { finishVerification, redeemTicket } from "./otp";
import { bumpRate, secretsMatch } from "./otpLogic";

const modules = (
  import.meta as ImportMeta & {
    glob: (pattern: string[]) => Record<string, () => Promise<unknown>>;
  }
).glob(["./**/*.ts", "!./**/*.test.ts"]);

function fresh() {
  return convexTest(schema, modules);
}

describe("rate window", () => {
  test("allows max requests then limits until the window resets", () => {
    let state: { windowStart: number; count: number } | null = null;
    const start = 1_000_000;
    for (let i = 0; i < 5; i++) {
      const step = bumpRate(state, start + i, 15 * 60 * 1000, 5);
      expect(step.limited).toBe(false);
      state = step.next;
    }
    expect(state?.count).toBe(5);
    expect(bumpRate(state, start + 10, 15 * 60 * 1000, 5).limited).toBe(true);
    const reset = bumpRate(state, start + 15 * 60 * 1000, 15 * 60 * 1000, 5);
    expect(reset.limited).toBe(false);
    expect(reset.next.count).toBe(1);
  });

  test("compares secrets without matching different lengths", () => {
    expect(secretsMatch("abc", "abc")).toBe(true);
    expect(secretsMatch("abc", "abd")).toBe(false);
    expect(secretsMatch("abc", "abcd")).toBe(false);
    expect(secretsMatch("", "")).toBe(false);
  });
});

describe("team gate", () => {
  test("an unknown email is not_member and gets no ticket and no email path", async () => {
    const t = fresh();
    const prepared = await t.mutation(api.otp.prepare, { email: "Stranger@Example.com" });
    expect(prepared.status).toBe("not_member");
    const tickets = await t.run(async (ctx) =>
      ctx.db.query("otpTickets").withIndex("by_email", (q) => q.eq("email", "stranger@example.com")).collect(),
    );
    expect(tickets).toHaveLength(0);
    await expect(
      t.run(async (ctx) => {
        await redeemTicket(ctx, "stranger@example.com");
      }),
    ).rejects.toThrow(/Sign-in failed/);
    const users = await t.run(async (ctx) => ctx.db.query("users").collect());
    expect(users).toHaveLength(0);
    expect(await t.query(internal.otp.eligible, { email: "stranger@example.com" })).toBe(false);
  });

  test("a non-codelude address can be invited and then receive a code", async () => {
    const t = fresh();
    const admin = await t.run(async (ctx) =>
      ctx.db.insert("users", { email: "admin@codelude.com", role: "admin", status: "active" }),
    );
    const asAdmin = t.withIdentity({ subject: `${admin}|session` });

    for (const email of ["ops@franchiseen.com", "person@gmail.com"]) {
      const added = await asAdmin.mutation(api.team.inviteMember, {
        email: `  ${email.toUpperCase()} `,
        role: "member",
        access: [],
      });
      expect(added.status).toBe("invited");
      expect(await t.query(internal.otp.eligible, { email })).toBe(true);
    }

    const invited = await asAdmin.mutation(api.team.inviteMember, {
      email: "  Alokk@Roborns.com ",
      name: "Alokk Deep",
      title: "Co-Founder (Ops)",
      role: "member",
      access: [{ venture: "Roborns", pages: ["tasks"] }],
    });
    expect(invited.status).toBe("invited");
    expect(await t.query(internal.otp.eligible, { email: "alokk@roborns.com" })).toBe(true);

    const prepared = await t.mutation(api.otp.prepare, { email: "alokk@roborns.com" });
    expect(prepared.status).toBe("sent");
    const userId = await t.run(async (ctx) => redeemTicket(ctx, "alokk@roborns.com"));
    const user = await t.run(async (ctx) => ctx.db.get(userId));
    expect(user?.email).toBe("alokk@roborns.com");
    expect(user?.name).toBe("Alokk Deep");
    expect(user?.title).toBe("Co-Founder (Ops)");
    expect(user?.role).toBe("member");
    expect(user?.status).toBe("active");
    expect(user?.access).toEqual([{ venture: "Roborns", pages: ["tasks"] }]);
    const invites = await t.run(async (ctx) =>
      ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", "alokk@roborns.com")).collect(),
    );
    expect(invites).toHaveLength(0);
  });

  test("a pending invite becomes a member and the invite is consumed", async () => {
    const t = fresh();
    const inviter = await t.run(async (ctx) =>
      ctx.db.insert("users", { email: "admin@codelude.com", role: "admin", status: "active" }),
    );
    await t.run(async (ctx) =>
      ctx.db.insert("invites", {
        email: "new@codelude.com",
        name: "New Person",
        role: "member",
        access: [{ venture: "Codelude", pages: ["tasks"] }],
        invitedBy: inviter,
        createdAt: Date.now(),
      }),
    );
    await t.mutation(api.otp.prepare, { email: "new@codelude.com" });
    const userId = await t.run(async (ctx) => redeemTicket(ctx, "new@codelude.com"));
    const created = await t.run(async (ctx) => ctx.db.get(userId));
    expect(created?.email).toBe("new@codelude.com");
    expect(created?.name).toBe("New Person");
    expect(created?.role).toBe("member");
    expect(created?.status).toBe("active");
    expect(created?.access).toEqual([{ venture: "Codelude", pages: ["tasks"] }]);
    const invites = await t.run(async (ctx) => ctx.db.query("invites").collect());
    expect(invites).toHaveLength(0);
  });

  test("a deactivated member gets not_member and no ticket", async () => {
    const t = fresh();
    await t.run(async (ctx) =>
      ctx.db.insert("users", { email: "gone@codelude.com", role: "member", status: "inactive" }),
    );
    const prepared = await t.mutation(api.otp.prepare, { email: "gone@codelude.com" });
    expect(prepared.status).toBe("not_member");
    const tickets = await t.run(async (ctx) =>
      ctx.db.query("otpTickets").withIndex("by_email", (q) => q.eq("email", "gone@codelude.com")).collect(),
    );
    expect(tickets).toHaveLength(0);
    await expect(
      t.run(async (ctx) => {
        await redeemTicket(ctx, "gone@codelude.com");
      }),
    ).rejects.toThrow(/Sign-in failed/);
    expect(await t.query(internal.otp.eligible, { email: "gone@codelude.com" })).toBe(false);
  });

  test("verification refuses a member deactivated after the code was issued", async () => {
    const t = fresh();
    const userId = await t.run(async (ctx) =>
      ctx.db.insert("users", { email: "late@codelude.com", role: "member", status: "inactive" }),
    );
    await expect(
      t.run(async (ctx) =>
        finishVerification(ctx, { existingUserId: userId, email: "late@codelude.com" }),
      ),
    ).rejects.toThrow(/Sign-in failed/);
  });

  test("an active member still needs a fresh ticket", async () => {
    const t = fresh();
    await t.run(async (ctx) =>
      ctx.db.insert("users", { email: "a@codelude.com", role: "member", status: "active" }),
    );
    await expect(
      t.run(async (ctx) => {
        await redeemTicket(ctx, "a@codelude.com");
      }),
    ).rejects.toThrow(/Sign-in failed/);
  });

  test("HQ_ADMIN_EMAILS can sign in on an empty team and is an admin", async () => {
    const previous = process.env.HQ_ADMIN_EMAILS;
    process.env.HQ_ADMIN_EMAILS = "Boss@Codelude.com";
    try {
      const t = fresh();
      const seeded = await t.mutation(internal.otp.seedBootstrapAdmins, {});
      expect(seeded.count).toBe(1);
      await t.mutation(api.otp.prepare, { email: "boss@codelude.com" });
      const userId = await t.run(async (ctx) => redeemTicket(ctx, "boss@codelude.com"));
      const user = await t.run(async (ctx) => ctx.db.get(userId));
      expect(user?.role).toBe("admin");
      expect(user?.status).toBe("active");
      expect(user?.email).toBe("boss@codelude.com");
    } finally {
      if (previous === undefined) delete process.env.HQ_ADMIN_EMAILS;
      else process.env.HQ_ADMIN_EMAILS = previous;
    }
  });

  test("email send limit does not depend on membership", async () => {
    const t = fresh();
    for (let i = 0; i < 5; i++) {
      const step = await t.mutation(api.otp.prepare, { email: "nobody@example.com" });
      expect(step.status).toBe("not_member");
    }
    const blocked = await t.mutation(api.otp.prepare, { email: "nobody@example.com" });
    expect(blocked.status).toBe("limited");
    const tickets = await t.run(async (ctx) =>
      ctx.db.query("otpTickets").withIndex("by_email", (q) => q.eq("email", "nobody@example.com")).collect(),
    );
    expect(tickets).toHaveLength(0);
    const users = await t.run(async (ctx) => ctx.db.query("users").collect());
    expect(users).toHaveLength(0);
  });

  test("IP limit applies only when the shared secret matches", async () => {
    const previous = process.env.OTP_INTERNAL_SECRET;
    process.env.OTP_INTERNAL_SECRET = "test-secret";
    try {
      const t = fresh();
      for (let i = 0; i < 20; i++) {
        const step = await t.mutation(api.otp.prepare, {
          email: `person${i}@example.com`,
          ip: "203.0.113.5",
          secret: "test-secret",
        });
        expect(step.status).toBe("not_member");
      }
      const blocked = await t.mutation(api.otp.prepare, {
        email: "person20@example.com",
        ip: "203.0.113.5",
        secret: "test-secret",
      });
      expect(blocked.status).toBe("limited");

      const spoofed = await t.mutation(api.otp.prepare, {
        email: "person21@example.com",
        ip: "203.0.113.5",
        secret: "wrong",
      });
      expect(spoofed.status).toBe("not_member");
    } finally {
      if (previous === undefined) delete process.env.OTP_INTERNAL_SECRET;
      else process.env.OTP_INTERNAL_SECRET = previous;
    }
  });
});

describe("deactivation", () => {
  test("removes sessions and blocks the member", async () => {
    const t = fresh();
    const admin = await t.run(async (ctx) =>
      ctx.db.insert("users", { email: "admin@codelude.com", role: "admin", status: "active" }),
    );
    const member = await t.run(async (ctx) =>
      ctx.db.insert("users", {
        email: "m@codelude.com",
        role: "member",
        status: "active",
        access: [{ venture: "Codelude", pages: ["tasks"] }],
      }),
    );
    const sessionId = await t.run(async (ctx) =>
      ctx.db.insert("authSessions", { userId: member, expirationTime: Date.now() + 60_000 }),
    );
    await t.run(async (ctx) =>
      ctx.db.insert("authRefreshTokens", { sessionId, expirationTime: Date.now() + 60_000 }),
    );

    await t
      .withIdentity({ subject: `${admin}|session` })
      .mutation(api.team.removeMember, { userId: member });

    const after = await t.run(async (ctx) => ({
      user: await ctx.db.get(member),
      sessions: await ctx.db.query("authSessions").collect(),
      tokens: await ctx.db.query("authRefreshTokens").collect(),
    }));
    expect(after.user?.status).toBe("inactive");
    expect(after.user?.role).toBe("member");
    expect(after.user?.access).toEqual([]);
    expect(after.sessions).toHaveLength(0);
    expect(after.tokens).toHaveLength(0);

    const asMember = t.withIdentity({ subject: `${member}|session` });
    expect(await asMember.query(api.team.getCurrentUser, {})).toBeNull();
  });
});
