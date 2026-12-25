"use client";

import { useRouter } from "next/navigation";
import { useCallback } from "react";
import { toast } from "@/components/ui/toast";
import { unsubscribeAction } from "@/lib/actions/notifications";
import { authClient } from "@/lib/auth/client";

/**
 * This browser stops receiving the account's notifications (ADR-048): on a shared device the
 * next person must not see the digest. Never blocks the sign-out.
 */
async function forgetPushSubscription() {
  try {
    if (!("serviceWorker" in navigator)) return;
    const reg = await navigator.serviceWorker.getRegistration("/");
    const sub = await reg?.pushManager.getSubscription();
    if (!sub) return;
    await unsubscribeAction({ endpoint: sub.endpoint });
    await sub.unsubscribe();
  } catch {
    // Best effort: the server also drops devices the push service no longer knows.
  }
}

/** Déconnexion : invalide la session côté serveur puis renvoie vers /connexion. */
export function useSignOut() {
  const router = useRouter();
  return useCallback(async () => {
    await forgetPushSubscription();
    const { error } = await authClient.signOut();
    if (error) {
      toast.error("La déconnexion a échoué. Réessayez.");
      return;
    }
    router.replace("/connexion");
    router.refresh();
  }, [router]);
}
