import { z } from "zod";
import { isAllowedPushEndpoint } from "@/lib/domain/push";

const base64url = (max: number) =>
  z
    .string()
    .min(8)
    .max(max)
    .regex(/^[A-Za-z0-9_-]+=*$/, "Clé invalide.");

/** `PushSubscription.toJSON()` as sent by the browser (ADR-048). */
export const pushSubscriptionSchema = z.object({
  endpoint: z
    .string()
    .max(1024)
    .refine(isAllowedPushEndpoint, "Service de notification non reconnu."),
  keys: z.object({ p256dh: base64url(128), auth: base64url(64) }),
});
export type PushSubscriptionInput = z.infer<typeof pushSubscriptionSchema>;

export const notificationPrefsSchema = z.object({
  upcoming: z.boolean(),
  pending: z.boolean(),
});
export type NotificationPrefsInput = z.infer<typeof notificationPrefsSchema>;
