/**
 * Morning digest (ADR-048): one notification a day with tomorrow's recurring occurrences and
 * the occurrences still to validate. Lock screens are public: labels only, never an amount.
 */
import { PARIS_TZ } from "./dates";

export const DIGEST_HOUR = 7;
const MAX_LABELS = 3;
const MAX_LABEL_LENGTH = 40;

export type DigestPrefs = { upcoming: boolean; pending: boolean };
export type Digest = { title: string; body: string; badge: number };

const shorten = (label: string) =>
  label.length > MAX_LABEL_LENGTH ? `${label.slice(0, MAX_LABEL_LENGTH - 1)}…` : label;

export function buildDigest(input: {
  /** Labels of tomorrow's planned occurrences, in display order. */
  tomorrow: readonly string[];
  /** Planned occurrences whose date has passed (to validate or skip). */
  pendingCount: number;
  prefs: DigestPrefs;
}): Digest | null {
  const parts: string[] = [];
  if (input.prefs.upcoming && input.tomorrow.length) {
    const shown = input.tomorrow.slice(0, MAX_LABELS).map(shorten).join(", ");
    const rest = input.tomorrow.length - MAX_LABELS;
    parts.push(`Demain : ${shown}${rest > 0 ? ` et ${rest} autre${rest > 1 ? "s" : ""}` : ""}`);
  }
  if (input.prefs.pending && input.pendingCount > 0) {
    const n = input.pendingCount;
    parts.push(`${n} échéance${n > 1 ? "s" : ""} à valider`);
  }
  if (!parts.length) return null;
  return { title: "myWallet", body: parts.join(" · "), badge: input.pendingCount };
}

const hourFormatter = new Intl.DateTimeFormat("fr-FR", {
  timeZone: PARIS_TZ,
  hour: "numeric",
  hourCycle: "h23",
});

export function parisHour(now: Date): number {
  return Number(hourFormatter.format(now).replace(/\D/g, ""));
}

/**
 * Vercel Cron runs in UTC: the route is called at 5 h and 6 h UTC and only sends when it is
 * 7 h in Paris, which picks the right call in summer (UTC+2) and in winter (UTC+1).
 */
export function isDigestTime(now: Date): boolean {
  return parisHour(now) === DIGEST_HOUR;
}
