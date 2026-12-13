// Shared by the booking screen and POST /api/rides. The server always
// recalculates the fare from the submitted pins. Road routing is for ETA only.
(() => {
  "use strict";
  const tariffs = {
    Bike: { base: 50, rate: 12 },
    Auto: { base: 70, rate: 16 },
    Car: { base: 120, rate: 28 }
  };

  function isPin(point) {
    return Boolean(point && Number.isFinite(point.lat) && Math.abs(point.lat) <= 90 &&
      Number.isFinite(point.lng) && Math.abs(point.lng) <= 180);
  }

  function distanceKm(from, to) {
    if (!isPin(from) || !isPin(to)) return null;
    const radians = degrees => degrees * Math.PI / 180;
    const h = Math.sin(radians(to.lat - from.lat) / 2) ** 2 +
      Math.cos(radians(from.lat)) * Math.cos(radians(to.lat)) *
      Math.sin(radians(to.lng - from.lng) / 2) ** 2;
    return 12742 * Math.asin(Math.sqrt(Math.min(1, h)));
  }

  function quote(vehicle, from, to) {
    const key = vehicle === "Auto / E-rickshaw" ? "Auto" : vehicle;
    if (!Object.hasOwn(tariffs, key)) return null;
    const km = distanceKm(from, to);
    if (!km) return null;
    const { base, rate } = tariffs[key];
    return { base, rate, km, fare: Math.round(base + rate * km) };
  }

  function splitFare(fare) {
    const commission = Math.round(fare * 0.1);
    return { commission, earning: fare - commission };
  }

  const pricing = { isPin, distanceKm, quote, splitFare };
  if (typeof module === "object" && module.exports) module.exports = pricing;
  else window.GoRidePricing = pricing;
})();
