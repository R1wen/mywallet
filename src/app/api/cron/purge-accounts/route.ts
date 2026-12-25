import { purgeDueAccounts } from "@/lib/server/account";
import { refuseCron } from "@/lib/server/cron-auth";

/**
 * Daily purge of the accounts whose deletion delay is over (ADR-043). Called by Vercel
 * Cron with `Authorization: Bearer <CRON_SECRET>`; disabled when no secret is set.
 */
export async function GET(req: Request) {
  const refused = refuseCron(req);
  if (refused) return refused;
  const erased = await purgeDueAccounts();
  // Only a count is logged: no identifier of the erased accounts.
  console.warn(`[purge-accounts] ${erased} compte(s) effacé(s)`);
  return Response.json({ erased }, { headers: { "cache-control": "no-store" } });
}
