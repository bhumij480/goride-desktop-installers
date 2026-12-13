(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const steps = [...$("steps").children];
  const phases = {
    accepted: [0, "Driver on the way", "The driver has accepted the request and is heading to pickup."],
    arrived: [1, "Driver at pickup", "The driver marked arrival. The trip hasn’t started yet."],
    in_progress: [2, "On the way", "The trip has started. Waiting for a recent distance update."],
    completed: [3, "Trip complete", "The driver marked the trip complete. Live updates have ended."],
    cancelled: [-1, "Ride cancelled", "This ride was cancelled. Live updates have ended."]
  };
  const interval = 15000;
  let timer;
  let pending;
  let key;

  function paint(state, badge, title, summary, step = -1, vehicle = "") {
    document.body.dataset.state = state;
    $("badge").textContent = badge;
    if ($("stage").textContent !== title) $("stage").textContent = title;
    if ($("summary").textContent !== summary) $("summary").textContent = summary;
    $("vehicle").textContent = vehicle;
    $("steps").hidden = step < 0;
    steps.forEach((element, index) => {
      element.classList.toggle("done", index < step);
      if (index === step) element.setAttribute("aria-current", "step");
      else element.removeAttribute("aria-current");
    });
    $("retry").hidden = state !== "live" && state !== "offline";
    $("checked").textContent = "";
  }

  function unavailable() {
    paint("closed", "Updates ended", "This link is inactive", "The link may have expired or been replaced. Ask the passenger for a new link if the trip is still active.");
    key = null;
  }

  async function refresh() {
    if (pending || !key || document.hidden) return;
    clearTimeout(timer);
    $("retry").disabled = true;
    const controller = new AbortController();
    pending = controller;
    const timeout = setTimeout(() => controller.abort(), 9000);
    let delay = interval;
    try {
      const response = await fetch("/api/trip-status", {
        method: "POST", cache: "no-store", credentials: "omit", redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: key }), signal: controller.signal
      });
      if (pending !== controller) return;
      if (response.status === 404) return unavailable();
      if (response.status === 429) delay = 60000;
      if (!response.ok) throw new Error("Unavailable");
      const trip = await response.json();
      if (pending !== controller || !Object.hasOwn(phases, trip.status)) throw new Error("Invalid status");
      const [step, title, summary] = phases[trip.status];
      let description = summary;
      if (step === 2 && Number.isInteger(trip.remainingKm)) {
        const left = trip.remainingKm === 0 ? "Less than 1 km" : "About " + trip.remainingKm + " km";
        description = left + " to the destination in a straight line. The road distance may be longer.";
      }
      const live = step >= 0 && step < 3;
      paint(live ? "live" : "ended", live ? "Trip updates" : "Updates ended", title, description, step, trip.vehicle);
      if (!live) key = null;
      else $("checked").textContent = "Checked " + new Date().toLocaleTimeString();
    } catch {
      if (pending === controller) {
        paint("offline", "Updates paused", "Can’t check this trip", "Check your connection. We’ll try again automatically.");
      }
    } finally {
      clearTimeout(timeout);
      if (pending === controller) {
        pending = null;
        $("retry").disabled = false;
        if (key) timer = setTimeout(refresh, delay);
      }
    }
  }

  function reset() {
    clearTimeout(timer);
    pending?.abort();
    pending = null;
    key = location.hash.slice(1);
    if (!/^[\w-]{43}$/.test(key)) return unavailable();
    paint("loading", "Connecting", "Checking the trip…", "Getting the latest update from GoRiDE.");
    refresh();
  }

  $("retry").addEventListener("click", refresh);
  window.addEventListener("hashchange", reset);
  window.addEventListener("online", refresh);
  window.addEventListener("pageshow", event => { if (event.persisted) reset(); });
  document.addEventListener("visibilitychange", reset);
  reset();
})();
