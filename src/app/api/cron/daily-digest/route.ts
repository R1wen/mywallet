import { refuseCron } from "@/lib/server/cron-auth";
import { pushPublicKey, runDailyDigest } from "@/lib/server/notifications";

/**
 * Morning digest (ADR-048). Vercel Cron calls it at 5 h and 6 h UTC; only the call that
 * falls at 7 h in Paris sends (summer and winter time). Logs counts only.
 */
export const maxDuration = 60;

export async function GET(req: Request) {
  const refused = refuseCron(req);
  if (refused) return refused;
  if (!pushPublicKey()) return new Response(null, { status: 503 });
  const result = await runDailyDigest(new Date());
  if (!result.skipped) {
    console.warn(
      `[daily-digest] ${result.users} utilisateur(s), ${result.sent} envoi(s), ${result.removed} appareil(s) retiré(s), ${result.failed} échec(s)`,
    );
  }
  return Response.json(result, { headers: { "cache-control": "no-store" } });
}
