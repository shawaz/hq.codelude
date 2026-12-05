import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

const modules = (
  import.meta as ImportMeta & {
    glob: (pattern: string[]) => Record<string, () => Promise<unknown>>;
  }
).glob(["./**/*.ts", "!./**/*.test.ts"]);

function fresh() {
  return convexTest(schema, modules);
}

async function openRole(t: ReturnType<typeof fresh>, status: "open" | "closed" = "open") {
  return await t.run(async (ctx) =>
    ctx.db.insert("positions", {
      title: status === "open" ? "Ops lead" : "Closed role",
      department: "Roborns",
      venture: "Roborns",
      type: "Full-time",
      status,
      priority: "medium",
      keySkills: [],
      description: "Run operations",
      createdAt: Date.now(),
    }),
  );
}

test("public join lists only open positions", async () => {
  const t = fresh();
  await openRole(t, "open");
  await openRole(t, "closed");
  const listed = await t.query(api.join.listOpen, {});
  expect(listed.map((row) => row.title)).toEqual(["Ops lead"]);
});

test("access requests are rate limited per email and do not reveal membership", async () => {
  const t = fresh();
  await t.run(async (ctx) =>
    ctx.db.insert("users", { email: "already@roborns.com", role: "member", status: "active", access: [] }),
  );
  for (let i = 0; i < 5; i++) {
    const result = await t.mutation(api.join.notifyHr, {
      name: "Alokk Deep",
      email: "already@roborns.com",
      role: "Co-Founder (Ops)",
    });
    expect(result.ok).toBe(true);
  }
  const blocked = await t.mutation(api.join.notifyHr, {
    name: "Alokk Deep",
    email: "already@roborns.com",
    role: "Co-Founder (Ops)",
  });
  expect(blocked.ok).toBe(false);
  if (!blocked.ok) expect(blocked.reason).toBe("limited");
  const rows = await t.run(async (ctx) => ctx.db.query("accessRequests").collect());
  expect(rows).toHaveLength(5);
  expect(rows.every((row) => row.email === "already@roborns.com" && row.status === "pending")).toBe(true);
});

test("applications are rate limited and rejected for closed roles", async () => {
  const t = fresh();
  const openId = await openRole(t, "open");
  const closedId = await openRole(t, "closed");
  const closed = await t.mutation(api.join.submitApplication, {
    positionId: closedId,
    name: "Pat",
    email: "pat@gmail.com",
  });
  expect(closed).toEqual({ ok: false, reason: "closed" });

  for (let i = 0; i < 5; i++) {
    const result = await t.mutation(api.join.submitApplication, {
      positionId: openId,
      name: "Pat Example",
      email: "pat@gmail.com",
      link: "https://linkedin.com/in/pat",
      note: "Hello",
    });
    expect(result.ok).toBe(true);
  }
  const blocked = await t.mutation(api.join.submitApplication, {
    positionId: openId,
    name: "Pat Example",
    email: "pat@gmail.com",
  });
  expect(blocked).toEqual({ ok: false, reason: "limited" });
});

test("only admins can review access requests and applications", async () => {
  const t = fresh();
  const admin = await t.run(async (ctx) =>
    ctx.db.insert("users", { email: "admin@codelude.com", role: "admin", status: "active" }),
  );
  const member = await t.run(async (ctx) =>
    ctx.db.insert("users", { email: "m@codelude.com", role: "member", status: "active", access: [] }),
  );
  const positionId = await openRole(t);
  const created = await t.mutation(api.join.notifyHr, {
    name: "New Person",
    email: "new@franchiseen.com",
    role: "Engineering",
  });
  if (!created.ok) throw new Error("request was not stored");

  const asMember = t.withIdentity({ subject: `${member}|session` });
  expect(await asMember.query(api.join.listPending, {})).toEqual([]);
  expect(await asMember.query(api.join.applicationsFor, { positionId })).toEqual([]);
  await expect(
    asMember.mutation(api.join.approveRequest, { requestId: created.requestId, role: "member", notify: false }),
  ).rejects.toThrow(/Admin/);
  await expect(
    asMember.mutation(api.join.dismissRequest, { requestId: created.requestId }),
  ).rejects.toThrow(/Admin/);

  const approved = await t
    .withIdentity({ subject: `${admin}|session` })
    .mutation(api.join.approveRequest, { requestId: created.requestId, role: "member", notify: false });
  expect(approved.email).toBe("new@franchiseen.com");
  const user = await t.run(async (ctx) => ctx.db.get(approved.userId));
  expect(user?.email).toBe("new@franchiseen.com");
  expect(user?.status).toBe("active");
  expect(user?.role).toBe("member");
  expect(await t.withIdentity({ subject: `${admin}|session` }).query(api.join.listPending, {})).toEqual([]);
});
