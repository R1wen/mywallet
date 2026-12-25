"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import {
  deviceStatusAction,
  removeDeviceAction,
  sendTestNotificationAction,
  setNotificationPrefsAction,
  subscribeAction,
  unsubscribeAction,
} from "@/lib/actions/notifications";
import { formatDateFr } from "@/lib/domain/dates";

type Device = { id: string; device: string; createdAt: string; lastSuccessAt: string | null };
type Prefs = { upcoming: boolean; pending: boolean };

/** What this browser can do, found once mounted (APIs only exist in the browser). */
type Support =
  | { state: "checking" }
  | { state: "install-ios" }
  | { state: "unsupported" }
  | { state: "denied" }
  | { state: "ready"; endpoint: string | null };

function isIos() {
  return /iPhone|iPad|iPod/.test(navigator.userAgent);
}

function isStandalone() {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

/** Same VAPID key as the subscription's? A key rotation needs a new subscription. */
function sameKey(sub: PushSubscription, publicKey: string): boolean {
  const current = sub.options.applicationServerKey;
  if (!current) return false;
  const a = new Uint8Array(current);
  const b = keyToBytes(publicKey);
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function keyToBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = (base64url + "=".repeat((4 - (base64url.length % 4)) % 4))
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  const raw = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

async function registration(): Promise<ServiceWorkerRegistration> {
  return (
    (await navigator.serviceWorker.getRegistration("/")) ??
    (await navigator.serviceWorker.register("/sw.js", { scope: "/" }))
  );
}

/** Settings > Notifications (ADR-048): morning digest at 7 h, labels only, per device. */
export function NotificationsSettings({
  publicKey,
  prefs: savedPrefs,
  devices,
}: {
  publicKey: string | null;
  prefs: Prefs;
  devices: Device[];
}) {
  const [support, setSupport] = useState<Support>({ state: "checking" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Local copy: two quick toggles must not undo each other while the page refreshes.
  const [prefs, setPrefs] = useState<Prefs>(savedPrefs);

  useEffect(() => {
    let cancelled = false;
    async function check(): Promise<Support> {
      const capable = "serviceWorker" in navigator && "PushManager" in window;
      if (!capable)
        return isIos() && !isStandalone() ? { state: "install-ios" } : { state: "unsupported" };
      if (Notification.permission === "denied") return { state: "denied" };
      const reg = await navigator.serviceWorker.getRegistration("/");
      const current = await reg?.pushManager.getSubscription();
      if (!current) return { state: "ready", endpoint: null };
      // A subscription left by another account (expired session on a shared browser) is not
      // "on" for this user: enabling moves it to this account.
      const status = await deviceStatusAction({ endpoint: current.endpoint });
      return { state: "ready", endpoint: status.ok && status.data.mine ? current.endpoint : null };
    }
    void check().then((s) => {
      if (!cancelled) setSupport(s);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  async function enable() {
    if (!publicKey) return;
    setBusy(true);
    setError(null);
    try {
      // The permission prompt must come straight from the tap (iOS).
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setSupport(permission === "denied" ? { state: "denied" } : support);
        return;
      }
      const reg = await registration();
      await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (sub && !sameKey(sub, publicKey)) {
        await sub.unsubscribe();
        sub = null;
      }
      sub ??= await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: keyToBytes(publicKey),
      });
      const r = await subscribeAction(sub.toJSON());
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setSupport({ state: "ready", endpoint: sub.endpoint });
      toast("Notifications activées sur cet appareil.");
    } catch {
      setError("Activation impossible sur cet appareil. Réessayez.");
    } finally {
      setBusy(false);
    }
  }

  async function disable() {
    setBusy(true);
    setError(null);
    try {
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        await unsubscribeAction({ endpoint: sub.endpoint });
        await sub.unsubscribe();
      }
      setSupport({ state: "ready", endpoint: null });
      toast("Notifications désactivées sur cet appareil.");
    } catch {
      setError("Désactivation impossible. Réessayez.");
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    setBusy(true);
    setError(null);
    const r = await sendTestNotificationAction();
    setBusy(false);
    if (!r.ok) setError(r.error);
    else toast(`Notification envoyée à ${r.data.sent} appareil${r.data.sent > 1 ? "s" : ""}.`);
  }

  async function savePrefs(patch: Partial<Prefs>) {
    setError(null);
    const next = { ...prefs, ...patch };
    setPrefs(next);
    const r = await setNotificationPrefsAction(next);
    if (!r.ok) {
      setPrefs(prefs);
      setError(r.error);
    }
  }

  async function remove(id: string) {
    setError(null);
    const r = await removeDeviceAction({ id });
    if (!r.ok) setError(r.error);
    else toast("Appareil retiré.");
  }

  const here = support.state === "ready" ? support.endpoint : null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Notifications</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm text-muted">
          Un résumé chaque matin vers 7 h : les échéances du lendemain et celles à valider. Les
          montants ne sont jamais affichés ; les libellés des échéances apparaissent sur
          l&apos;écran verrouillé.
        </p>

        {!publicKey ? (
          <p className="text-sm text-muted">
            Les notifications ne sont pas encore configurées sur ce serveur.
          </p>
        ) : support.state === "checking" ? (
          <Skeleton className="h-9 w-48" />
        ) : support.state === "install-ios" ? (
          <p className="rounded-sm border border-border px-3 py-2 text-sm">
            Sur iPhone, ajoutez d&apos;abord myWallet à l&apos;écran d&apos;accueil (Partager, puis
            « Sur l&apos;écran d&apos;accueil »), puis ouvrez l&apos;application depuis son icône
            pour activer les notifications.
          </p>
        ) : support.state === "unsupported" ? (
          <p className="text-sm text-muted">Ce navigateur ne gère pas les notifications.</p>
        ) : support.state === "denied" ? (
          <p className="rounded-sm border border-warning/40 px-3 py-2 text-sm text-text">
            Les notifications sont bloquées pour myWallet. Autorisez-les dans les réglages de
            l&apos;appareil (iPhone : Réglages, Notifications, myWallet) ou du navigateur.
          </p>
        ) : here ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm">Activées sur cet appareil.</span>
            <Button variant="secondary" size="sm" onClick={test} disabled={busy}>
              Envoyer un test
            </Button>
            <Button variant="ghost" size="sm" onClick={disable} disabled={busy}>
              Désactiver ici
            </Button>
          </div>
        ) : (
          <div>
            <Button variant="primary" onClick={enable} disabled={busy}>
              Activer sur cet appareil
            </Button>
          </div>
        )}

        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}

        {publicKey && (support.state === "ready" || devices.length > 0) && (
          <fieldset className="flex flex-col gap-1">
            <legend className="mb-1 text-sm font-medium text-muted">Contenu du résumé</legend>
            <PrefToggle
              label="Échéances du lendemain"
              checked={prefs.upcoming}
              onChange={(upcoming) => savePrefs({ upcoming })}
            />
            <PrefToggle
              label="Échéances à valider"
              checked={prefs.pending}
              onChange={(pending) => savePrefs({ pending })}
            />
          </fieldset>
        )}

        {devices.length > 0 && (
          <div className="flex flex-col gap-1">
            <h3 id="mw-push-devices" className="text-sm font-medium text-muted">
              Appareils abonnés
            </h3>
            <ul
              aria-labelledby="mw-push-devices"
              className="flex flex-col divide-y divide-border rounded-sm border border-border"
            >
              {devices.map((d) => (
                <li key={d.id} className="flex min-h-11 items-center gap-3 px-3 py-1">
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="text-base">{d.device}</span>
                    <span className="text-xs text-muted">
                      Depuis le {formatDateFr(d.createdAt)}
                      {d.lastSuccessAt ? `, dernier envoi le ${formatDateFr(d.lastSuccessAt)}` : ""}
                    </span>
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => remove(d.id)}
                    aria-label={`Retirer l'appareil ${d.device}`}
                  >
                    Retirer
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function PrefToggle({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="flex min-h-8 items-center gap-2 text-base pointer-coarse:min-h-11">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="size-4 accent-[var(--accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      />
      {label}
    </label>
  );
}
