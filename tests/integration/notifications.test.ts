/**
 * Sprint 9 on a real PostgreSQL: devices and preferences isolated per user, the endpoint
 * moving to the account that subscribes it again, dead devices removed, and the morning
 * digest (7 h in Paris only, once a day, labels without amounts, accounts being deleted skipped).
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { accountDeletions, digestLog, pushSubscriptions } from "@/lib/db/schema";
import { listAccountsWithBalance } from "@/lib/server/accounts";
import {
  getNotificationPrefs,
  isMyDevice,
  listDevices,
  MAX_DEVICES,
  pendingCount,
  removeDevice,
  runDailyDigest,
  sendTestNotification,
  sendToUser,
  setNotificationPrefs,
  subscribe,
  type PushSender,
} from "@/lib/server/notifications";
import { provisionUser } from "@/lib/server/provisioning";
import { createRule } from "@/lib/server/recurring";
import type { RecurringRuleInput } from "@/lib/validation/recurring";
import { createUsers, deleteUsers } from "./helpers";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) Safari/604.1";
const sub = () => ({
  endpoint: `https://web.push.apple.com/${randomUUID()}`,
  keys: { p256dh: "B".repeat(87), auth: "a".repeat(22) },
});

/** Records what would be sent; answers with the status chosen per endpoint. */
function fakeSender(status: (endpoint: string) => number = () => 201) {
  const sent: { endpoint: string; payload: Record<string, unknown> }[] = [];
  const send: PushSender = async (s, payload) => {
    sent.push({ endpoint: s.endpoint, payload: JSON.parse(payload) as Record<string, unknown> });
    return { statusCode: status(s.endpoint) };
  };
  return { sent, send };
}

let A = "";
let B = "";
let C = "";

beforeAll(async () => {
  [A = "", B = "", C = ""] = await createUsers(3);
  for (const u of [A, B, C]) await provisionUser(u);
});

afterAll(async () => {
  await deleteUsers([A, B, C]);
});

describe("devices and preferences", () => {
  it("keeps each user's devices to themselves (A/B)", async () => {
    const r = await subscribe(A, sub(), IPHONE);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect((await listDevices(A)).map((d) => d.device)).toEqual(["iPhone"]);
    expect(await listDevices(B)).toEqual([]);
    expect(await removeDevice(B, { id: r.data.id })).toEqual({
      ok: false,
      error: "Appareil introuvable.",
    });
    expect(await listDevices(A)).toHaveLength(1);
    expect((await removeDevice(A, { id: r.data.id })).ok).toBe(true);
    expect(await listDevices(A)).toEqual([]);
  });

  it("moves a browser to the account that subscribes it again", async () => {
    const s = sub();
    await subscribe(A, s, IPHONE);
    await subscribe(B, s, "Mozilla/5.0 (Windows NT 10.0)");
    expect(await listDevices(A)).toEqual([]);
    expect((await listDevices(B)).map((d) => d.device)).toEqual(["Windows"]);
    expect(await isMyDevice(A, s.endpoint)).toBe(false);
    expect(await isMyDevice(B, s.endpoint)).toBe(true);
    await removeDevice(B, { endpoint: s.endpoint });
  });

  it("stores preferences per user, both enabled by default", async () => {
    expect(await getNotificationPrefs(A)).toEqual({ upcoming: true, pending: true });
    await setNotificationPrefs(A, { upcoming: false, pending: true });
    expect(await getNotificationPrefs(A)).toEqual({ upcoming: false, pending: true });
    expect(await getNotificationPrefs(B)).toEqual({ upcoming: true, pending: true });
    await setNotificationPrefs(A, { upcoming: true, pending: true });
  });
});

describe("sending", () => {
  it("removes the devices the push service no longer knows, keeps the others", async () => {
    const alive = sub();
    const gone = sub();
    await subscribe(A, alive, IPHONE);
    await subscribe(A, gone, IPHONE);
    const { sent, send } = fakeSender((e) => (e === gone.endpoint ? 410 : 201));
    const report = await sendToUser(
      A,
      { title: "myWallet", body: "Test", badge: 0, url: "/", tag: "test" },
      db,
      send,
    );
    expect(report).toEqual({ sent: 1, removed: 1, failed: 0 });
    expect(sent).toHaveLength(2);
    const devices = await listDevices(A);
    expect(devices).toHaveLength(1);
    expect(devices[0]?.lastSuccessAt).toBeInstanceOf(Date);
    await removeDevice(A, { endpoint: alive.endpoint });
  });
});

describe("limits", () => {
  it("keeps the 10 most recent devices of a user", async () => {
    for (let i = 0; i < MAX_DEVICES + 2; i += 1) await subscribe(B, sub(), IPHONE);
    expect(await listDevices(B)).toHaveLength(MAX_DEVICES);
    expect(await listDevices(A)).toEqual([]);
    await db.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, B));
  });

  it("drops a device after 5 failed sends in a row, a success resets the count", async () => {
    const s = sub();
    await subscribe(A, s, IPHONE);
    const payload = { title: "myWallet", body: "Test", badge: 0, url: "/", tag: "test" };
    const failing = fakeSender(() => 500);
    for (let i = 0; i < 3; i += 1) await sendToUser(A, payload, db, failing.send);
    await sendToUser(A, payload, db, fakeSender(() => 201).send);
    for (let i = 0; i < 4; i += 1) await sendToUser(A, payload, db, failing.send);
    expect(await listDevices(A)).toHaveLength(1);
    expect(await sendToUser(A, payload, db, failing.send)).toEqual({
      sent: 0,
      removed: 1,
      failed: 0,
    });
    expect(await listDevices(A)).toEqual([]);
  });

  it("allows one test notification every 30 seconds", async () => {
    await subscribe(A, sub(), IPHONE);
    const { send } = fakeSender();
    const t0 = new Date("2026-12-26T10:00:00Z");
    expect((await sendTestNotification(A, db, send, t0)).ok).toBe(true);
    expect(await sendTestNotification(A, db, send, new Date(t0.getTime() + 10_000))).toEqual({
      ok: false,
      error: "Patientez quelques secondes avant un nouvel essai.",
    });
    expect((await sendTestNotification(A, db, send, new Date(t0.getTime() + 31_000))).ok).toBe(
      true,
    );
    await db.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, A));
  });
});

describe("morning digest", () => {
  // Winter: 6 h 10 UTC = 7 h 10 in Paris. Today 26 Dec, tomorrow 27 Dec.
  const SEVEN_IN_PARIS = new Date("2026-12-26T06:10:00Z");
  const checkingOf = async (u: string) =>
    (await listAccountsWithBalance(u)).find((a) => a.type === "checking")!.id;
  const rule = async (
    u: string,
    patch: Partial<RecurringRuleInput>,
    today: string,
  ): Promise<void> => {
    const r = await createRule(
      u,
      {
        kind: "expense",
        label: "Loyer",
        amountCents: -89_000,
        merchantName: "",
        accountId: await checkingOf(u),
        toAccountId: null,
        categoryId: null,
        frequency: "monthly",
        interval: 1,
        dayOfMonth: 27,
        startOn: "2026-01-27",
        endOn: null,
        ...patch,
      },
      today,
    );
    if (!r.ok) throw new Error(r.error);
  };

  beforeAll(async () => {
    // A : loyer et salaire demain, Netflix du 10 décembre jamais validé.
    await rule(A, { label: "Loyer" }, "2026-12-26");
    await rule(
      A,
      { kind: "income", label: "Salaire", amountCents: 245_000, merchantName: "" },
      "2026-12-26",
    );
    await rule(A, { label: "Netflix", dayOfMonth: 10, startOn: "2026-01-10" }, "2026-12-01");
    await subscribe(A, sub(), IPHONE);
    // B : abonné, rien à dire. C : abonné, compte en cours de suppression.
    await subscribe(B, sub(), IPHONE);
    await rule(C, { label: "Assurance" }, "2026-12-26");
    await subscribe(C, sub(), IPHONE);
    await db.insert(accountDeletions).values({
      userId: C,
      requestedAt: new Date("2026-12-20T10:00:00Z"),
      purgeAfter: new Date("2026-12-27T10:00:00Z"),
    });
  });

  it("does nothing outside 7 h in Paris", async () => {
    const { sent, send } = fakeSender();
    expect(await runDailyDigest(new Date("2026-12-26T05:10:00Z"), db, send)).toEqual({
      skipped: true,
    });
    expect(sent).toEqual([]);
  });

  it("sends tomorrow's labels and the count to validate, without any amount, once a day", async () => {
    const { sent, send } = fakeSender();
    const result = await runDailyDigest(SEVEN_IN_PARIS, db, send);
    const mine = sent.filter((s) => s.payload.tag === "digest");
    expect(mine).toHaveLength(1);
    expect(mine[0]?.payload).toEqual({
      title: "myWallet",
      body: "Demain : Loyer, Salaire · 1 échéance à valider",
      badge: 1,
      url: "/recurrent",
      tag: "digest",
    });
    expect(JSON.stringify(mine[0]?.payload)).not.toMatch(/€|\d{3}/);
    expect(result).toMatchObject({ skipped: false, users: 1, sent: 1 });
    expect(await pendingCount(A, "2026-12-26")).toBe(1);

    // B n'avait rien à dire ; C (suppression demandée) n'a rien reçu.
    const logged = await db.select().from(digestLog).where(eq(digestLog.day, "2026-12-26"));
    expect(logged.map((l) => l.userId).sort()).toEqual([A, B].sort());

    // Second call the same day (cron twice): nothing more.
    const again = fakeSender();
    await runDailyDigest(new Date("2026-12-26T06:40:00Z"), db, again.send);
    expect(again.sent).toEqual([]);
  });

  it("follows the preferences", async () => {
    await setNotificationPrefs(A, { upcoming: false, pending: true });
    const { sent, send } = fakeSender();
    // Next day, 27 Dec: nothing due on the 28th, Netflix still to validate (plus today's).
    await runDailyDigest(new Date("2026-12-27T06:05:00Z"), db, send);
    const mine = sent.filter((s) => s.payload.tag === "digest");
    expect(mine.map((s) => s.payload.body)).toEqual(["1 échéance à valider"]);
    await setNotificationPrefs(A, { upcoming: true, pending: true });
  });

  afterAll(async () => {
    await db.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, B));
  });
});
