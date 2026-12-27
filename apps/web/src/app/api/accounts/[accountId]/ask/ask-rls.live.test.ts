import { createHmac, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { config as loadEnv } from "dotenv";
import { refuseProduction } from "../../../../../../e2e/fixtures/production-guard";

// The Ask panel's row-level-security proof (spec "One turn", step 5; plan Task 5 Step 2). The route hands the five
// tools dbForRequest()'s client, a REAL signed-in client: this file builds that client per role exactly as
// lib/ai-acts/actions.live.test.ts does (`userDb` with a token signed by the stack's own JWT secret), and runs every
// tool through the real readers, so the DATABASE decides what each role and each account sees, never a mock. This
// path has never run in production (the owner line reads on the service client), so it is proven here.
//
// Where it runs: CI's verify-db, whose stack's JWT secret .github/scripts/ci-local-supabase.sh hands to this job as
// BIS_REPLICA_JWT_SECRET (read from `supabase status`), or the replica kit on a developer's machine. Under CI a missing
// secret or stack FAILS, naming the variable. Off CI, without it, the file is SKIPPED, and a skip is not a pass.
loadEnv({ path: ".env.local" });
refuseProduction(process.env, "app/api/accounts/[accountId]/ask/ask-rls.live.test.ts");

import {
  serviceDb, userDb, createAccount, createContact, getOrCreateCalendar, createBooking, ensureCallbackTask, deleteAccountCascade,
  withAuthor,
} from "@bis/db";
import { dayKeyInZone } from "@/lib/booking/availability";
import { callbackTaskTitle } from "@/lib/voice/call-card";
import { runAskTool, type AskToolName } from "@/lib/ask/tools";
import type { StaffReadContext } from "@/lib/tools/staff/read";

vi.setConfig({ testTimeout: 30_000 });
const SECRET = process.env.BIS_REPLICA_JWT_SECRET;
const IN_CI = !!process.env.CI;
const SUITE = "the Ask tools on a person's own client: each role sees its own account's rows, and another account's are not there";
const RUN = randomUUID().slice(0, 8);
const ZONE = "America/Chicago";
const SHARED_PHONE = "+19565550177";
const A_SECOND_PHONE = "+19565550178";

/** An HS256 token the stack's PostgREST accepts as this person (actions.live.test.ts's sign(), plus the agency claim). */
function sign(sub: string, claims: { org_id?: string; app_role?: "agency_admin" }): string {
  const b64 = (b: Buffer) => b.toString("base64url");
  const head = b64(Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const body = b64(Buffer.from(JSON.stringify({ role: "authenticated", sub, ...claims, exp: Math.floor(Date.now() / 1000) + 3600 })));
  return `${head}.${body}.${b64(createHmac("sha256", SECRET!).update(`${head}.${body}`).digest())}`;
}

async function must<T>(q: PromiseLike<{ data: unknown; error: { message: string } | null }>, what: string): Promise<T> {
  const r = await q;
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data as T;
}

if (IN_CI && !SECRET) {
  describe(SUITE, () => {
    it("runs under CI", () => {
      throw new Error("BIS_REPLICA_JWT_SECRET is not set under CI. verify-db's stack step (.github/scripts/ci-local-supabase.sh) writes it to GITHUB_ENV from `supabase status`'s JWT_SECRET; without it this proof of the Ask panel's row-level security does not run.");
    });
  });
}

type Who = { id: string; sub: string };
type Acct = { id: string; org: string; phoneId: string; people: Partial<Record<"owner" | "staff" | "tech", Who>>; contacts: string[] };
const made: Acct[] = [];
const subs: string[] = [];

describe.skipIf(!SECRET)(`${SUITE} (skipped off CI without BIS_REPLICA_JWT_SECRET: the replica kit or CI's verify-db stack)`, () => {
  let A: Acct;
  let B: Acct;

  beforeAll(async () => {
    for (const name of ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY"]) {
      if (!process.env[name]) throw new Error(`${name} is missing: this test needs the stack whose JWT secret BIS_REPLICA_JWT_SECRET names (CI's verify-db stack or the replica kit)`);
    }
    const db = serviceDb();
    const account = async (tag: string): Promise<Acct> => {
      const org = `org_ask_${tag}_${RUN}`;
      const { id } = await createAccount(db, { clerkOrgId: org, name: `Fixture Co (ask ${tag})`, actorId: "user_test" });
      await must(db.from("accounts").update({ client_access_enabled: true, timezone: ZONE }).eq("id", id).select("id"), "account");
      const ph = await must<{ id: string }>(db.from("phone_numbers").insert({ account_id: id,
        e164: `+999${String(Math.floor(Math.random() * 1e12)).padStart(12, "0")}`, status: "live" }).select("id").single(), "phone");
      const a: Acct = { id, org, phoneId: ph.id, people: {}, contacts: [] };
      made.push(a);
      return a;
    };
    const person = async (a: Acct, key: "owner" | "staff" | "tech", role: "owner" | "staff" | "technician") => {
      const sub = `user_ask_${key}_${RUN}_${made.indexOf(a)}`;
      const u = await must<{ id: string }>(db.from("users").insert({ clerk_user_id: sub, email: `${sub}@example.invalid`, name: `Person ${key}` }).select("id").single(), "user");
      subs.push(sub);
      await must(db.from("memberships").insert({ user_id: u.id, scope: "account", account_id: a.id, role }).select("id"), "membership");
      a.people[key] = { id: u.id, sub };
    };
    // A customer with a call today, a booking tomorrow and Sofía's callback To do, each by its real writer.
    const customer = async (a: Acct, assignedTo: string | null, hour: number, phone: string, outcome = "lead") => {
      const k = await createContact(db, a.id, { firstName: "Maria", lastName: "López", phone }, "voice", "ai");
      expect(k.existing, `createContact on ${a.org} with ${phone}`).toBe(false);
      if (assignedTo) await must(withAuthor(db.from("contacts").update({ assigned_to: assignedTo }).eq("id", k.id).select("id"),
        { authorKind: "automation", authorId: null }, "seed"), "assign");
      const callId = (await must<{ id: string }>(db.from("calls").insert({ account_id: a.id, phone_number_id: a.phoneId, contact_id: k.id,
        caller_e164: phone, outcome }).select("id").single(), "call")).id;
      const cal = await getOrCreateCalendar(db, a.id, "user_test");
      const starts = new Date(Date.now() + 26 * 3600_000 + hour * 3600_000);
      await createBooking(db, a.id, { calendarId: cal.id, contactId: k.id, startsAt: starts, endsAt: new Date(starts.getTime() + 3600_000) }, "voice", "ai");
      await ensureCallbackTask(db, a.id, { callId, contactId: k.id, title: callbackTaskTitle(phone, null),
        dueAt: new Date(Date.now() + 3600_000).toISOString() }, "voice");
      a.contacts.push(k.id);
    };
    A = await account("a");
    B = await account("b");
    await person(A, "owner", "owner");
    await person(A, "staff", "staff");
    await person(A, "tech", "technician");
    await customer(A, A.people.tech!.id, 0, SHARED_PHONE);
    await customer(A, null, 2, A_SECOND_PHONE);
    // B's customer has A's first customer's name AND phone: nothing but the account tells them apart.
    await customer(B, null, 0, SHARED_PHONE, "message");
  });

  afterAll(async () => {
    for (const a of made) await deleteAccountCascade(serviceDb(), a.id, "app/api/accounts/[accountId]/ask/ask-rls.live.test.ts");
    for (const sub of subs) {
      const { error } = await serviceDb().from("users").delete().eq("clerk_user_id", sub);
      if (error) throw new Error(`users cleanup failed: ${error.message}`);
    }
  });

  type Out = { ok: boolean; count?: number; error?: string; id?: string; matches?: { id: string; phone: string | null }[] };
  const clientOf = (role: "owner" | "staff" | "tech" | "agency") => userDb(role === "agency"
    ? sign(`user_ask_agency_${RUN}`, { app_role: "agency_admin" })
    : sign(A.people[role]!.sub, { org_id: A.org }));
  const ctx = (db: ReturnType<typeof userDb>, a: Acct): StaffReadContext => ({ db, accountId: a.id, timezone: ZONE, locale: "en", now: new Date() });
  const deps = { noteOpened: async () => true };
  const range = () => ({ range: "dates", from: dayKeyInZone(new Date(), ZONE), to: dayKeyInZone(new Date(Date.now() + 30 * 3600_000), ZONE) });
  const run = (c: StaffReadContext, tool: AskToolName, args: Record<string, unknown> = {}) => runAskTool(c, deps, tool, args) as Promise<Out>;
  const COUNTED: [AskToolName, () => Record<string, unknown>][] = [
    ["calls_and_messages", range], ["appointments", range], ["needs_attention", () => ({})], ["lookup_customer", () => ({ term: "Maria López" })],
  ];

  describe.each(["owner", "staff", "agency"] as const)("%s", (role) => {
    it.each(COUNTED)("%s on account A answers A's two rows", async (tool, args) => {
      const out = await run(ctx(clientOf(role), A), tool, args());
      expect(out).toMatchObject({ ok: true, count: 2 });
      if (tool === "lookup_customer") expect(out.matches!.map((x) => x.id).sort()).toEqual([...A.contacts].sort());
    });

    it("customer_details on account A answers A's customer", async () => {
      expect(await run(ctx(clientOf(role), A), "customer_details", { id: A.contacts[1] })).toMatchObject({ ok: true, id: A.contacts[1] });
    });

    it("customer_details for B's customer, asked on account A, is not_found (the account scope, whatever RLS admits)", async () => {
      expect(await run(ctx(clientOf(role), A), "customer_details", { id: B.contacts[0] })).toEqual({ ok: false, error: "not_found" });
    });
  });

  describe.each(["owner", "staff"] as const)("%s of A, the same client asked with account B's id", (role) => {
    it.each(COUNTED)("%s answers 0 and no matches", async (tool, args) => {
      const out = await run(ctx(clientOf(role), B), tool, args());
      expect(out).toMatchObject({ ok: true, count: 0 });
      if (tool === "lookup_customer") expect(out.matches).toEqual([]);
    });
    it("customer_details for B's own customer is not_found", async () => {
      expect(await run(ctx(clientOf(role), B), "customer_details", { id: B.contacts[0] })).toEqual({ ok: false, error: "not_found" });
    });
  });

  // RLS admits the agency to every account (app.is_agency()), so on B the agency sees B: what is proven for it is that
  // each read stays inside the account it was asked about, B's one and never A's two. The route's guard (a live visit)
  // is what keeps the agency to one account, and the unit test pins that.
  describe("the agency, the same client asked with account B's id", () => {
    it.each(COUNTED)("%s answers B's one row, never A's", async (tool, args) => {
      const out = await run(ctx(clientOf("agency"), B), tool, args());
      expect(out).toMatchObject({ ok: true, count: 1 });
      if (tool === "lookup_customer") expect(out.matches!.map((x) => x.id)).toEqual([B.contacts[0]]);
    });
    it("customer_details for A's customer, asked on account B, is not_found", async () => {
      expect(await run(ctx(clientOf("agency"), B), "customer_details", { id: A.contacts[0] })).toEqual({ ok: false, error: "not_found" });
    });
  });

  describe("a Technician's client", () => {
    it("customer_details for a customer NOT assigned to them is not_found", async () => {
      expect(await run(ctx(clientOf("tech"), A), "customer_details", { id: A.contacts[1] })).toEqual({ ok: false, error: "not_found" });
    });
    it("customer_details for their assigned customer answers it (so the refusal above is scope, not a broken client)", async () => {
      expect(await run(ctx(clientOf("tech"), A), "customer_details", { id: A.contacts[0] })).toMatchObject({ ok: true, id: A.contacts[0] });
    });
  });
});
