import "server-only";
import { and, asc, count, eq, lt, notExists, sql } from "drizzle-orm";
import webpush from "web-push";
import { db as defaultDb, type Db } from "@/lib/db/client";
import {
  accountDeletions,
  digestLog,
  notificationPrefs,
  pushSubscriptions,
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

export type PushPayload = { title: string; body: string; badge: number; url: string; tag: string };

/** Sends one payload; resolves with the push service status, rejects on network errors. */
export type PushSender = (
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
) => Promise<{ statusCode: number }>;

export function pushPublicKey(): string | null {
  return serverEnv().VAPID_PUBLIC_KEY ?? null;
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
      timeout: 10_000,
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
  const [row] = await db
    .insert(pushSubscriptions)
    .values(values)
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: { ...values, lastSuccessAt: null },
    })
    .returning({ id: pushSubscriptions.id });
  return row ? ok({ id: row.id }) : fail("Appareil non enregistré.");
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
  for (const d of devices) {
    const where = and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.id, d.id));
    try {
      const { statusCode } = await send(
        { endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth } },
        body,
      );
      if (statusCode >= 200 && statusCode < 300) {
        report.sent += 1;
        await db.update(pushSubscriptions).set({ lastSuccessAt: new Date() }).where(where);
      } else if (statusCode === 404 || statusCode === 410) {
        report.removed += 1;
        await db.delete(pushSubscriptions).where(where);
      } else {
        report.failed += 1;
      }
    } catch {
      report.failed += 1;
    }
  }
  return report;
}

export async function sendTestNotification(
  userId: string,
  db: Db = defaultDb,
  send: PushSender = webPushSender,
): Promise<Result<SendReport>> {
  const report = await sendToUser(
    userId,
    {
      title: "myWallet",
      body: "Notifications activées. Le résumé arrive chaque matin vers 7 h.",
      badge: await pendingCount(userId, toParisDateString(new Date()), db),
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
  }
  return total;
}
