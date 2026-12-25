/**
 * Web Push subscriptions (ADR-048). The server POSTs to the endpoint the browser gave, so only
 * the official push services are accepted (no request to an arbitrary host from our servers).
 */
const EXACT_HOSTS = new Set([
  "web.push.apple.com",
  "fcm.googleapis.com",
  "android.googleapis.com",
  "updates.push.services.mozilla.com",
]);
/** Windows push uses regional hosts such as wns2-par02p.notify.windows.com. */
const SUFFIX_HOSTS = [".notify.windows.com"];

export function isAllowedPushEndpoint(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.port !== "" || url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  return EXACT_HOSTS.has(host) || SUFFIX_HOSTS.some((s) => host.endsWith(s));
}

/** Short device name shown in the settings list (no version, nothing identifying). */
export function describeDevice(userAgent: string): string {
  if (/iPhone/.test(userAgent)) return "iPhone";
  if (/iPad/.test(userAgent)) return "iPad";
  if (/Android/.test(userAgent)) return "Android";
  if (/Windows/.test(userAgent)) return "Windows";
  if (/Macintosh|Mac OS X/.test(userAgent)) return "Mac";
  if (/Linux|X11/.test(userAgent)) return "Linux";
  return "Appareil";
}
