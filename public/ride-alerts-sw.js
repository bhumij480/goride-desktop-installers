// Handles a user tapping an alert on mobile. No fetch handler, cache or GPS access.
self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const app = windows.find(tab => ["/", "/index.html"].includes(new URL(tab.url).pathname));
    if (app) await app.focus();
    else await self.clients.openWindow("/");
  })());
});
