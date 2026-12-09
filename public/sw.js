/*
 * Service worker of the signal alerts — it only shows notifications and opens the app when one is tapped.
 * It does not cache pages or files (no "fetch" handler), so the app always loads fresh from the network.
 *
 * Push messages come from lib/alerts/notify.ts:
 *   { "web_push": 8030, "notification": { "title", "body", "navigate", "tag" } }
 */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let n = {};
  try {
    n = (event.data ? event.data.json() : {}).notification || {};
  } catch {
    n = { body: event.data ? event.data.text() : "" };
  }
  event.waitUntil(
    self.registration.showNotification(n.title || "indicators", {
      body: n.body || "",
      tag: n.tag,
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      data: { url: n.navigate || "/alerts" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || "/alerts", self.location.origin).href;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const open = windows.find((c) => "focus" in c);
      if (open) {
        await open.focus();
        if (open.url !== url && "navigate" in open) await open.navigate(url).catch(() => undefined);
        return;
      }
      await self.clients.openWindow(url);
    })(),
  );
});
