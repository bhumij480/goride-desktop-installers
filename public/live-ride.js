// Follow only the signed-in passenger's active leg. The booking quote and
// editable stops stay separate from the moving driver's road estimate.
(() => {
  "use strict";
  const { api, getSession, state, distanceKm } = window.GoRide;
  const { remainingLife, readRoute, estimate } = window.GoRideProgress;
  const $ = id => document.getElementById(id);
  let leg = null;

  function paint(current, fit = false) {
    if (leg !== current) return;
    const { point, target, route, ride } = current;
    const pickup = ride.status !== "in_progress";
    const direct = distanceKm(point, target);
    const near = pickup && direct !== null && direct <= 0.25;
    const stage = !point ? "Waiting for driver GPS"
      : near ? "Driver near pickup" : pickup ? "To your pickup" : "To your destination";
    const detail = point ? estimate(direct, route) : "The map will update with a fresh location.";
    if ($("trackStage") && $("trackStage").textContent !== stage) $("trackStage").textContent = stage;
    if ($("trackEstimate") && $("trackEstimate").textContent !== detail) $("trackEstimate").textContent = detail;
    if ($("locateDriver")) $("locateDriver").hidden = !point || !window.GoRideMap;
    if (near && ride.status === "accepted" && !current.notified) {
      current.notified = true;
      window.GoRideAlerts?.notify("nearby");
    }
    window.GoRideMap?.showLeg({ point, target, pickup, vehicle: ride.vehicle, line: route?.points, fit });
  }

  function clearFix(current) {
    clearTimeout(current.expiry);
    current.routing?.abort();
    current.point = current.route = null;
    current.nextRoute = 0;
    paint(current);
  }

  function stop() {
    if (!leg) return;
    const old = leg;
    leg = null;
    old.poll?.abort();
    clearTimeout(old.timer);
    clearFix(old);
    window.GoRideMap?.showLeg(null);
  }

  async function road(current) {
    const { point, target } = current;
    const request = new AbortController();
    current.routing = request;
    current.nextRoute = Date.now() + 20000;
    const timer = setTimeout(() => request.abort(), 6500);
    try {
      const url = "https://router.project-osrm.org/route/v1/driving/" +
        point.lng + "," + point.lat + ";" + target.lng + "," + target.lat +
        "?overview=full&geometries=geojson&steps=false";
      const response = await fetch(url, { signal: request.signal, referrerPolicy: "no-referrer" });
      const route = response.ok ? readRoute((await response.json()).routes?.[0]) : null;
      if (leg !== current || !current.point || request.signal.aborted) return;
      current.route = route && distanceKm(point, current.point) < 0.2 ? { ...route, from: point } : null;
    } catch {
      current.route = null;
    } finally {
      clearTimeout(timer);
      current.routing = null;
      if (leg === current && current.point) paint(current);
    }
  }

  async function poll(current) {
    if (leg !== current || current.poll) return;
    clearTimeout(current.timer);
    const request = new AbortController();
    current.poll = request;
    const timer = setTimeout(() => request.abort(), 7000);
    const started = performance.now();
    try {
      const data = await api("/api/rides/" + encodeURIComponent(current.ride.id) + "/tracking", { signal: request.signal });
      if (leg !== current) return;
      const life = remainingLife(data.position, data.serverTime, performance.now() - started);
      if (!life || data.status !== current.ride.status) return clearFix(current);
      clearTimeout(current.expiry);
      current.expires = Date.now() + life;
      current.expiry = setTimeout(() => clearFix(current), life);
      const first = !current.point;
      current.point = data.position;
      // A route from a previous street can be misleading after a sizeable move.
      if (current.route && distanceKm(current.point, current.route.from) >= 0.2) current.route = null;
      paint(current, first);
      if (current.ride.status !== "arrived" && !current.routing && Date.now() >= current.nextRoute) void road(current);
    } catch {
      if (leg === current) clearFix(current);
    } finally {
      clearTimeout(timer);
      current.poll = null;
      if (leg === current) current.timer = setTimeout(() => poll(current), 6000);
    }
  }

  function sync() {
    const phone = getSession()?.phone;
    const ride = phone && state().rides.find(r => r.passengerPhone === phone &&
      ["accepted", "arrived", "in_progress"].includes(r.status));
    if (ride && leg && ride.id === leg.ride.id && ride.status === leg.ride.status) {
      if (leg.point && leg.expires <= Date.now()) clearFix(leg);
      else if ($("locateDriver") !== leg.button) bind(leg);
      return;
    }
    stop();
    if (!ride) return;
    const target = ride.status === "in_progress" ? ride.destinationCoords : ride.pickupCoords;
    if (!window.GoRidePricing.isPin(target)) return;
    leg = { ride, target, nextRoute: 0, notified: false };
    bind(leg);
    void poll(leg);
  }

  function bind(current) {
    current.button = $("locateDriver");
    if (current.button) current.button.onclick = () => paint(current, true);
    paint(current);
  }

  window.addEventListener("goride:state-updated", sync);
  window.addEventListener("goride:signed-out", stop);
  window.addEventListener("pagehide", stop);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && leg) {
      if (leg.expires <= Date.now()) clearFix(leg);
      void poll(leg);
    }
  });
})();
