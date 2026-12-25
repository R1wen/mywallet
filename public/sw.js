/*
 * Service worker myWallet (ADR-045). Volontairement minimal : aucune donnée financière
 * n'est mise en cache. Il garde seulement une page « hors ligne » affichée quand une
 * navigation échoue faute de réseau.
 */
const CACHE = "mw-offline-v1";
const OFFLINE = "/offline.html";

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.add(OFFLINE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

/*
 * Notifications (ADR-048). Le serveur envoie { title, body, badge, url, tag }, chiffré par
 * Web Push ; aucun montant n'y figure. La pastille de l'icône suit le nombre à valider.
 */
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  // Chemin interne uniquement ("//site" ou "/\site" mèneraient ailleurs).
  const url = typeof data.url === "string" && /^\/(?![/\\])/.test(data.url) ? data.url : "/";
  const badge = Number.isInteger(data.badge) && data.badge >= 0 ? data.badge : null;
  const tasks = [
    self.registration.showNotification(typeof data.title === "string" ? data.title : "myWallet", {
      body: typeof data.body === "string" ? data.body : "",
      tag: typeof data.tag === "string" ? data.tag : "mywallet",
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      lang: "fr",
      data: { url },
    }),
  ];
  if (badge !== null && "setAppBadge" in self.navigator) {
    tasks.push(
      (badge > 0 ? self.navigator.setAppBadge(badge) : self.navigator.clearAppBadge()).catch(
        () => undefined,
      ),
    );
  }
  event.waitUntil(Promise.all(tasks));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  let url = new URL(event.notification.data?.url ?? "/", self.location.origin);
  if (url.origin !== self.location.origin) url = new URL("/", self.location.origin);
  event.waitUntil(
    // Seul un onglet contrôlé par ce service worker peut être redirigé ; sinon, nouvelle fenêtre.
    self.clients
      .matchAll({ type: "window" })
      .then((list) => {
        const open = list.find((c) => new URL(c.url).origin === url.origin);
        if (!open) return self.clients.openWindow(url.href);
        return open
          .focus()
          .then((c) => (c ?? open).navigate(url.href))
          .then((c) => c ?? self.clients.openWindow(url.href));
      })
      .catch(() => self.clients.openWindow(url.href)),
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.mode !== "navigate") return;
  event.respondWith(
    fetch(event.request).catch(() => caches.match(OFFLINE).then((r) => r ?? Response.error())),
  );
});
