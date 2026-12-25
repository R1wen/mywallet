import "server-only";
import { timingSafeEqual } from "node:crypto";
import { serverEnv } from "@/lib/env";

/**
 * Vercel Cron calls carry `Authorization: Bearer <CRON_SECRET>`. Returns the response to send
 * when the call must be refused (no secret configured: 503, wrong token: 401), null otherwise.
 */
export function refuseCron(req: Request): Response | null {
  const secret = serverEnv().CRON_SECRET;
  if (!secret) return new Response(null, { status: 503 });
  const expected = Buffer.from(`Bearer ${secret}`);
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return new Response(null, { status: 401 });
  }
  return null;
}
