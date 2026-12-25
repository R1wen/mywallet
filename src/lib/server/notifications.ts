import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, lt, notExists, notInArray, sql } from "drizzle-orm";
import webpush from "web-push";
import { db as defaultDb, type Db } from "@/lib/db/client";
import {
  accountDeletions,
  digestLog,
  notificationPrefs,
  pushSubscriptions,
  rateLimit,
  recurringOccurrences,
  recurringRules,
} from "@/lib/db/schema";
import { toParisDateString } from "@/lib/domain/dates";
import { buildDigest, isDigestTime, type DigestPrefs } from "@/lib/domain/digest";
import { describeDevice } from "@/lib/domain/push";
import { addDaysIso } from "@/lib/domain/recurrence";
import { serverEnv } from "@/lib/env";
import type { NotificationPrefsInput, PushSubscriptionInput } from "@/lib/validation/notifications";
import { generateOccurrences } from "./recurring";
import { fail, ok, type Result } from "./result";

/**
 * Push notifications (ADR-048): subscribed devices, preferences and the morning digest.
 * Payloads are encrypted by Web Push; they never contain an amount.
 */

/** Devices kept per user; consecutive failures before a device is dropped. */
export const MAX_DEVICES = 10;
const MAX_FAILURES = 5;
/** One test notification per user per window. */
const TEST_WINDOW_MS = 30_000;

export type PushPayload = { title: string; body: string; badge: number; url: string; tag: string };

/** Sends one payload; resolves with the push service status, rejects on network errors. */
export type PushSender = (
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
) => Promise<{ statusCode: number }>;

/** Public key for the browser, or null when push is not fully configured (all three VAPID vars). */
export function pushPublicKey(): string | null {
  const env = serverEnv();
  return env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY && env.VAPID_SUBJECT
    ? env.VAPID_PUBLIC_KEY
    : null;
}

const webPushSender: PushSender = async (subscription, payload) => {
  const env = serverEnv();
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY || !env.VAPID_SUBJECT) {
    throw new Error("VAPID non configuré");
  }
  try {
    const res = await webpush.sendNotification(subscription, payload, {
      vapidDetails: {
        subject: env.VAPID_SUBJECT,
        publicKey: env.VAPID_PUBLIC_KEY,
        privateKey: env.VAPID_PRIVATE_KEY,
      },
      TTL: 12 * 60 * 60,
      urgency: "normal",
      timeout: 5_000,
    });
    return { statusCode: res.statusCode };
  } catch (e) {
    if (e instanceof webpush.WebPushError) return { statusCode: e.statusCode };
    throw e;
  }
};

// ---------------------------------------------------------------------------------------
// Devices

export type Device = { id: string; device: string; createdAt: Date; lastSuccessAt: Date | null };

export async function listDevices(userId: string, db: Db = defaultDb): Promise<Device[]> {
  return db
    .select({
      id: pushSubscriptions.id,
      device: pushSubscriptions.device,
      createdAt: pushSubscriptions.createdAt,
      lastSuccessAt: pushSubscriptions.lastSuccessAt,
    })
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.userId, userId))
    .orderBy(asc(pushSubscriptions.createdAt));
}

/**
 * Saves the browser's subscription. The endpoint is unique: the same browser signed in with
 * another account becomes that account's device (whoever holds the endpoint owns the browser).
 */
export async function subscribe(
  userId: string,
  input: PushSubscriptionInput,
  userAgent: string,
  db: Db = defaultDb,
): Promise<Result<{ id: string }>> {
  const values = {
    userId,
    endpoint: input.endpoint,
    p256dh: input.keys.p256dh,
    auth: input.keys.auth,
    device: describeDevice(userAgent),
  };
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(pushSubscriptions)
      .values(values)
      .onConflictDoUpdate({
        target: pushSubscriptions.endpoint,
        set: { ...values, lastSuccessAt: null, failureCount: 0 },
      })
      .returning({ id: pushSubscriptions.id });
    if (!row) return fail("Appareil non enregistré.");
    // At most MAX_DEVICES per user: the oldest ones make room for the new one.
    const keep = tx
      .select({ id: pushSubscriptions.id })
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.userId, userId))
      .orderBy(desc(pushSubscriptions.updatedAt), desc(pushSubscriptions.id))
      .limit(MAX_DEVICES);
    await tx
      .delete(pushSubscriptions)
      .where(and(eq(pushSubscriptions.userId, userId), notInArray(pushSubscriptions.id, keep)));
    return ok({ id: row.id });
  });
}

/** True when this browser's endpoint is one of this user's devices (not another account's). */
export async function isMyDevice(
  userId: string,
  endpoint: string,
  db: Db = defaultDb,
): Promise<boolean> {
  const [row] = await db
    .select({ id: pushSubscriptions.id })
    .from(pushSubscriptions)
    .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)));
  return Boolean(row);
}

/** Removes a device of this user, by id (settings list) or by endpoint (this browser). */
export async function removeDevice(
  userId: string,
  by: { id: string } | { endpoint: string },
  db: Db = defaultDb,
): Promise<Result> {
  const rows = await db
    .delete(pushSubscriptions)
    .where(
      and(
        eq(pushSubscriptions.userId, userId),
        "id" in by ? eq(pushSubscriptions.id, by.id) : eq(pushSubscriptions.endpoint, by.endpoint),
      ),
    )
    .returning({ id: pushSubscriptions.id });
  return rows.length ? ok(undefined) : fail("Appareil introuvable.");
}

// ---------------------------------------------------------------------------------------
// Preferences

export async function getNotificationPrefs(
  userId: string,
  db: Db = defaultDb,
): Promise<DigestPrefs> {
  const [row] = await db
    .select({ upcoming: notificationPrefs.upcoming, pending: notificationPrefs.pending })
    .from(notificationPrefs)
    .where(eq(notificationPrefs.userId, userId));
  return row ?? { upcoming: true, pending: true };
}

export async function setNotificationPrefs(
  userId: string,
  prefs: NotificationPrefsInput,
  db: Db = defaultDb,
): Promise<DigestPrefs> {
  await db
    .insert(notificationPrefs)
    .values({ userId, ...prefs })
    .onConflictDoUpdate({ target: notificationPrefs.userId, set: prefs });
  return prefs;
}

// ---------------------------------------------------------------------------------------
// Sending

/** Planned occurrences whose date has passed: still to validate or skip. */
export async function pendingCount(
  userId: string,
  today: string,
  db: Db = defaultDb,
): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(recurringOccurrences)
    .where(
      and(
        eq(recurringOccurrences.userId, userId),
        eq(recurringOccurrences.status, "planned"),
        lt(recurringOccurrences.dueOn, today),
      ),
    );
  return row?.n ?? 0;
}

async function tomorrowLabels(userId: string, tomorrow: string, db: Db): Promise<string[]> {
  const rows = await db
    .select({ label: recurringRules.label })
    .from(recurringOccurrences)
    .innerJoin(
      recurringRules,
      and(
        eq(recurringRules.userId, recurringOccurrences.userId),
        eq(recurringRules.id, recurringOccurrences.ruleId),
      ),
    )
    .where(
      and(
        eq(recurringOccurrences.userId, userId),
        eq(recurringOccurrences.status, "planned"),
        eq(recurringOccurrences.dueOn, tomorrow),
      ),
    )
    .orderBy(asc(sql`lower(${recurringRules.label})`));
  return rows.map((r) => r.label);
}

export type SendReport = { sent: number; removed: number; failed: number };

/** Sends to every device of the user; devices the push service no longer knows are removed. */
export async function sendToUser(
  userId: string,
  payload: PushPayload,
  db: Db = defaultDb,
  send: PushSender = webPushSender,
): Promise<SendReport> {
  const devices = await db
    .select()
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.userId, userId));
  const report: SendReport = { sent: 0, removed: 0, failed: 0 };
  const body = JSON.stringify(payload);
  // At most MAX_DEVICES per user: sent in parallel, each bounded by the sender's timeout.
  await Promise.all(
    devices.map(async (d) => {
      const where = and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.id, d.id));
      let statusCode = 0;
      try {
        ({ statusCode } = await send(
          { endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth } },
          body,
        ));
      } catch {
        statusCode = 0;
      }
      if (statusCode >= 200 && statusCode < 300) {
        report.sent += 1;
        await db
          .update(pushSubscriptions)
          .set({ lastSuccessAt: new Date(), failureCount: 0 })
          .where(where);
      } else if (statusCode === 404 || statusCode === 410 || d.failureCount + 1 >= MAX_FAILURES) {
        // Unknown to the push service, or failing every time: the device is dropped.
        report.removed += 1;
        await db.delete(pushSubscriptions).where(where);
      } else {
        report.failed += 1;
        await db
          .update(pushSubscriptions)
          .set({ failureCount: sql`${pushSubscriptions.failureCount} + 1` })
          .where(where);
      }
    }),
  );
  return report;
}

/** True when this user already asked for a test in the last TEST_WINDOW_MS. */
async function testThrottled(userId: string, now: Date, db: Db): Promise<boolean> {
  const key = `push-test:${userId}`;
  const [row] = await db.select().from(rateLimit).where(eq(rateLimit.key, key));
  if (row && now.getTime() - row.lastRequest < TEST_WINDOW_MS) return true;
  await db
    .insert(rateLimit)
    .values({ id: randomUUID(), key, count: 1, lastRequest: now.getTime() })
    .onConflictDoUpdate({ target: rateLimit.key, set: { count: 1, lastRequest: now.getTime() } });
  return false;
}

export async function sendTestNotification(
  userId: string,
  db: Db = defaultDb,
  send: PushSender = webPushSender,
  now: Date = new Date(),
): Promise<Result<SendReport>> {
  if (await testThrottled(userId, now, db)) {
    return fail("Patientez quelques secondes avant un nouvel essai.");
  }
  const report = await sendToUser(
    userId,
    {
      title: "myWallet",
      body: "Notifications activées. Le résumé arrive chaque matin vers 7 h.",
      badge: await pendingCount(userId, toParisDateString(now), db),
      url: "/reglages",
      tag: "test",
    },
    db,
    send,
  );
  if (report.sent === 0) {
    return fail(
      report.removed
        ? "Cet appareil n'est plus abonné : réactivez les notifications."
        : "Envoi impossible pour le moment. Réessayez plus tard.",
    );
  }
  return ok(report);
}

/**
 * Morning digest for every user with a device (ADR-048). Runs only at 7 h in Paris; the
 * digest_log row is claimed before sending, so two runs on the same day never send twice.
 */
export async function runDailyDigest(
  now: Date,
  db: Db = defaultDb,
  send: PushSender = webPushSender,
): Promise<{ skipped: true } | ({ skipped: false; users: number } & SendReport)> {
  if (!isDigestTime(now)) return { skipped: true };
  const today = toParisDateString(now);
  const tomorrow = addDaysIso(today, 1);
  // The log only has to cover the cron's double call: a week is plenty.
  await db.delete(digestLog).where(lt(digestLog.day, addDaysIso(today, -7)));
  const users = await db
    .selectDistinct({ userId: pushSubscriptions.userId })
    .from(pushSubscriptions)
    .where(
      notExists(
        db
          .select({ one: sql`1` })
          .from(accountDeletions)
          .where(eq(accountDeletions.userId, pushSubscriptions.userId)),
      ),
    );
  const total = { skipped: false as const, users: 0, sent: 0, removed: 0, failed: 0 };
  for (const { userId } of users) {
    const claimed = await db
      .insert(digestLog)
      .values({ userId, day: today })
      .onConflictDoNothing()
      .returning({ userId: digestLog.userId });
    if (!claimed.length) continue;
    // One user's failure must not stop the others; their claim is released (manual rerun).
    try {
      // Occurrences are generated lazily: make sure tomorrow's exist even if the app was closed.
      await generateOccurrences(userId, tomorrow, db);
      const [prefs, labels, pending] = await Promise.all([
        getNotificationPrefs(userId, db),
        tomorrowLabels(userId, tomorrow, db),
        pendingCount(userId, today, db),
      ]);
      const digest = buildDigest({ tomorrow: labels, pendingCount: pending, prefs });
      if (!digest) continue;
      total.users += 1;
      const report = await sendToUser(
        userId,
        { ...digest, url: "/recurrent", tag: "digest" },
        db,
        send,
      );
      total.sent += report.sent;
      total.removed += report.removed;
      total.failed += report.failed;
    } catch {
      total.failed += 1;
      await db
        .delete(digestLog)
        .where(and(eq(digestLog.userId, userId), eq(digestLog.day, today)))
        .catch(() => undefined);
    }
  }
  return total;
}
