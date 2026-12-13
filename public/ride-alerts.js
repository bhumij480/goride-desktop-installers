// The open app sees ride transitions. No background location access or push subscription.
(() => {
  "use strict";
  const messages = {
    offer: "New ride request. Open GoRide to review it.",
    accepted: "Your driver is on the way.",
    nearby: "Your driver is near the pickup. Check the map.",
    arrived: "Your driver has arrived. Check the vehicle before boarding.",
    in_progress: "Your trip has started.",
    completed: "Trip complete. Your receipt is in ride history.",
    cancelled: "Your ride was cancelled."
  };
  const button = document.getElementById("rideAlerts");
  const label = document.getElementById("rideAlertStatus");
  const shortcuts = document.querySelectorAll("[data-alerts]");
  const key = "goride-ride-alerts";
  const available = window.isSecureContext && typeof window.Notification?.requestPermission === "function";
  let enabled = false;
  let timer;
  const notice = document.createElement("div");
  notice.className = "ride-notice";
  notice.setAttribute("role", "status");
  document.body.appendChild(notice);

  function sync() {
    try { enabled = localStorage.getItem(key) === "on"; } catch {}
    const blocked = available && Notification.permission === "denied";
    enabled = enabled && available && Notification.permission === "granted";
    button.setAttribute("aria-pressed", String(enabled));
    button.disabled = !available || blocked;
    label.textContent = !available ? "In-app alerts only on this browser"
      : blocked ? "In-app only · Blocked in browser settings"
      : enabled ? "On while GoRide is open · Tap to turn off"
      : "Enable while GoRide is open";
    for (const shortcut of shortcuts) {
      shortcut.setAttribute("aria-pressed", String(enabled));
      shortcut.setAttribute("aria-label", "Ride alerts. " + label.textContent);
      shortcut.title = label.textContent;
    }
  }

  for (const shortcut of shortcuts) {
    shortcut.addEventListener("click", () => {
      if (!button.disabled) button.click();
      else {
        clearTimeout(timer);
        notice.textContent = label.textContent;
        timer = setTimeout(() => { notice.textContent = ""; }, 5000);
      }
    });
  }

  async function register() {
    if (!navigator.serviceWorker) return null;
    try {
      const registration = await navigator.serviceWorker.register("/ride-alerts-sw.js");
      return registration.active ? registration : null;
    } catch { return null; }
  }

  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      if (enabled) enabled = false;
      else {
        const permission = Notification.permission === "default"
          ? await Notification.requestPermission() : Notification.permission;
        enabled = permission === "granted";
        if (enabled) void register();
      }
      localStorage.setItem(key, enabled ? "on" : "off");
    } catch { /* The in-app status works even if browser storage is blocked. */ }
    sync();
  });
  sync();
  if (enabled) void register();
  window.addEventListener("storage", event => { if (event.key === key) sync(); });
  window.addEventListener("focus", sync);

  async function notify(event) {
    const body = messages[event];
    if (!body) return;
    clearTimeout(timer);
    notice.textContent = body;
    timer = setTimeout(() => { notice.textContent = ""; }, 5000);
    if (!enabled || Notification.permission !== "granted") return;
    // Only generic updates may appear on a lock screen.
    const options = { body, tag: "goride-trip" };
    try {
      const worker = await navigator.serviceWorker?.getRegistration();
      if (worker?.active && worker.showNotification) await worker.showNotification("GoRide", options);
      else {
        const alert = new Notification("GoRide", options);
        alert.onclick = () => { window.focus(); alert.close(); };
      }
    } catch { /* This browser only supports the in-app status. */ }
  }
  window.GoRideAlerts = { notify };
})();
