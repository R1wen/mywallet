/** Push notifications (ADR-048): subscribed devices, preferences, one digest a day. */
import { sql } from "drizzle-orm";
import {
  boolean,
  integer,
  check,
  date,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";
import { id, ownerId, timestamps } from "./columns";

/**
 * One row per browser subscription. The endpoint is a capability issued by the browser's
 * push service: it is unique across users (signing in with another account on the same
 * browser moves the device to that account).
 */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: id(),
    userId: ownerId(),
    endpoint: text().notNull(),
    p256dh: text().notNull(),
    auth: text().notNull(),
    /** Short name from the user agent ("iPhone", "Windows"…), shown in the settings. */
    device: text().notNull(),
    lastSuccessAt: timestamp({ withTimezone: true }),
    /** Consecutive failed sends; the device is removed after a few (ADR-048). */
    failureCount: integer().notNull().default(0),
    ...timestamps,
  },
  (t) => [
    unique("push_subscriptions_endpoint_key").on(t.endpoint),
    index("push_subscriptions_user_idx").on(t.userId),
    check("push_subscriptions_endpoint_check", sql`length(${t.endpoint}) <= 1024`),
    check(
      "push_subscriptions_keys_check",
      sql`length(${t.p256dh}) <= 128 and length(${t.auth}) <= 64`,
    ),
  ],
);

/** What the morning digest contains. No row = both enabled. */
export const notificationPrefs = pgTable("notification_prefs", {
  userId: ownerId().primaryKey(),
  upcoming: boolean().notNull().default(true),
  pending: boolean().notNull().default(true),
  ...timestamps,
});

/** At most one digest per user and Paris day, even if the cron runs twice. */
export const digestLog = pgTable(
  "digest_log",
  {
    userId: ownerId(),
    day: date({ mode: "string" }).notNull(),
    sentAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: "digest_log_pkey", columns: [t.userId, t.day] })],
);
