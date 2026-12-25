"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { requireUser } from "@/lib/auth/session";
import {
  isMyDevice,
  pushPublicKey,
  removeDevice,
  sendTestNotification,
  setNotificationPrefs,
  subscribe,
  type SendReport,
} from "@/lib/server/notifications";
import { fail, ok, type Result } from "@/lib/server/result";
import { notificationPrefsSchema, pushSubscriptionSchema } from "@/lib/validation/notifications";

/** Notification settings (ADR-048). Every action acts on the signed-in user's devices only. */

const UNAVAILABLE = "Les notifications ne sont pas configurées sur ce serveur.";

export async function subscribeAction(input: unknown): Promise<Result<{ id: string }>> {
  const user = await requireUser();
  if (!pushPublicKey()) return fail(UNAVAILABLE);
  const parsed = pushSubscriptionSchema.safeParse(input);
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Abonnement invalide.");
  const userAgent = ((await headers()).get("user-agent") ?? "").slice(0, 512);
  const result = await subscribe(user.id, parsed.data, userAgent);
  if (result.ok) refresh();
  return result;
}

/** Whether this browser receives the signed-in user's notifications (and not a previous account's). */
export async function deviceStatusAction(input: unknown): Promise<Result<{ mine: boolean }>> {
  const user = await requireUser();
  const parsed = z.object({ endpoint: z.string().max(1024) }).safeParse(input);
  if (!parsed.success) return fail("Données invalides.");
  return ok({ mine: await isMyDevice(user.id, parsed.data.endpoint) });
}

/** This browser stops receiving notifications (its endpoint is removed). */
export async function unsubscribeAction(input: unknown): Promise<Result> {
  const user = await requireUser();
  const parsed = z.object({ endpoint: z.string().max(1024) }).safeParse(input);
  if (!parsed.success) return fail("Données invalides.");
  const result = await removeDevice(user.id, { endpoint: parsed.data.endpoint });
  refresh();
  // Already gone is fine: the goal (no notification on this browser) is reached.
  return result.ok ? result : ok(undefined);
}

export async function removeDeviceAction(input: unknown): Promise<Result> {
  const user = await requireUser();
  const parsed = z.object({ id: z.uuid() }).safeParse(input);
  if (!parsed.success) return fail("Données invalides.");
  const result = await removeDevice(user.id, { id: parsed.data.id });
  if (result.ok) refresh();
  return result;
}

export async function setNotificationPrefsAction(input: unknown): Promise<Result> {
  const user = await requireUser();
  const parsed = notificationPrefsSchema.safeParse(input);
  if (!parsed.success) return fail("Données invalides.");
  await setNotificationPrefs(user.id, parsed.data);
  refresh();
  return ok(undefined);
}

export async function sendTestNotificationAction(): Promise<Result<SendReport>> {
  const user = await requireUser();
  if (!pushPublicKey()) return fail(UNAVAILABLE);
  const result = await sendTestNotification(user.id);
  refresh();
  return result;
}
