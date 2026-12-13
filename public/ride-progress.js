// Shared, deterministic rules for ride updates. No account or GPS data is persisted.
(() => {
  "use strict";
  const pricing = typeof module === "object" ? require("./ride-pricing") : window.GoRidePricing;

  function remainingLife(fix, serverTime, elapsed) {
    if (!pricing.isPin(fix) || ![fix.updatedAt, serverTime, elapsed].every(Number.isFinite)) return 0;
    const age = serverTime - fix.updatedAt;
    return age < 0 ? 0 : Math.max(0, 45000 - age - Math.max(0, elapsed));
  }

  function readRoute(route) {
    const points = route?.geometry?.coordinates;
    if (!Number.isFinite(route?.duration) || route.duration < 0 ||
        !Number.isFinite(route.distance) || route.distance < 0 ||
        !Array.isArray(points) || points.length < 2 || points.length > 20000 ||
        !points.every(p => Array.isArray(p) && pricing.isPin({ lng: p[0], lat: p[1] }))) return null;
    return { minutes: Math.max(1, Math.ceil(route.duration / 60)), km: route.distance / 1000, points };
  }

  function distance(km) {
    if (km < 0.05) return "Under 50 m";
    return km < 1 ? Math.round(km * 100) * 10 + " m" : (Math.round(km * 10) / 10).toFixed(1) + " km";
  }

  function estimate(directKm, route) {
    return route ? "About " + route.minutes + " min · " + distance(route.km) + " by road"
      : distance(directKm) + " direct · No road ETA";
  }

  function eventFor(previous, ride, user, now) {
    if (ride.status === "searching" && user.role === "driver" && ride.offerExpiresAt &&
        previous?.offerExpiresAt !== ride.offerExpiresAt && Date.parse(ride.offerExpiresAt) > now) return "offer";
    if (!previous || previous.status === ride.status) return null;
    const passenger = user.phone && ride.passengerPhone === user.phone;
    if (ride.status === "cancelled") {
      const sender = (ride.chat || []).filter(item => item.kind === "cancellation").at(-1)?.sender;
      return (passenger && sender === "Driver") ||
        (ride.driverPhone === user.phone && sender === "Passenger") ? "cancelled" : null;
    }
    return passenger && ["accepted", "arrived", "in_progress", "completed"].includes(ride.status)
      ? ride.status : null;
  }

  const progress = { remainingLife, readRoute, estimate, eventFor };
  if (typeof module === "object" && module.exports) module.exports = progress;
  else window.GoRideProgress = progress;
})();
