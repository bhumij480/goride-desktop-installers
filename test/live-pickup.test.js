const test = require("node:test");
const assert = require("node:assert/strict");
const { dispatchBand } = require("../lib/matching");

test("dispatch skips empty distance bands without losing local ranking or the 12 km limit", () => {
  const ranked = [10, 7, 5, 3, 1].map(distanceKm => ({ distanceKm }));
  assert.deepEqual(dispatchBand(ranked, 4), { radiusKm: 4, candidates: ranked.slice(3) });
  assert.deepEqual(dispatchBand(ranked.slice(0, 3), 4), { radiusKm: 8, candidates: ranked.slice(1, 3) });
  assert.deepEqual(dispatchBand(ranked.slice(0, 1), 4), { radiusKm: 12, candidates: [ranked[0]] });
  assert.deepEqual(dispatchBand([{ distanceKm: 13 }], 8), { radiusKm: 12, candidates: [] });
});

test("only fresh valid GPS readings are usable, including time spent in transit", () => {
  const { remainingLife } = require("../public/ride-progress");
  const fix = { lat: 26.45, lng: 87.28, updatedAt: 100000 };
  assert.equal(remainingLife(fix, 110000, 1000), 34000);
  assert.equal(remainingLife(fix, 145000, 0), 0);
  assert.equal(remainingLife(fix, 143000, 3000), 0);
  assert.equal(remainingLife(fix, 99000, 0), 0);
  assert.equal(remainingLife({ ...fix, lat: null }, 100500, 0), 0);
  assert.equal(remainingLife(null, 100500, 0), 0);
});

test("road estimates require a usable route, and direct distance is labelled separately", () => {
  const { readRoute, estimate } = require("../public/ride-progress");
  const sample = { duration: 121, distance: 1450, geometry: { coordinates: [[87, 26], [87.01, 26]] } };
  assert.equal(readRoute({ ...sample, duration: -10 }), null);
  assert.equal(readRoute({ ...sample, geometry: { coordinates: [[87, null], [87, 26]] } }), null);
  assert.match(estimate(1.2, readRoute(sample)), /3 min.*1.5 km/);
  assert.match(estimate(0.3, null), /300 m direct/);
  assert.doesNotMatch(estimate(0.3, null), /min/);
});

test("ride alerts follow the viewer's trip, including a driver riding as a passenger", () => {
  const { eventFor } = require("../public/ride-progress");
  const me = { role: "driver", phone: "fixture" };
  const ride = { status: "accepted", passengerPhone: me.phone };
  assert.equal(eventFor(undefined, ride, me, 0), null);
  assert.equal(eventFor({ status: "searching" }, ride, me, 0), "accepted");
  assert.equal(eventFor(ride, ride, me, 0), null);
  assert.equal(eventFor(ride, { ...ride, status: "arrived" }, me, 0), "arrived");
  assert.equal(eventFor(ride, { ...ride, passengerPhone: "", status: "arrived" }, me, 0), null);
  const offer = { status: "searching", offerExpiresAt: new Date(2000).toISOString() };
  assert.equal(eventFor(undefined, offer, me, 1000), "offer");
  assert.equal(eventFor(offer, offer, me, 1000), null);
  assert.equal(eventFor(undefined, offer, me, 2500), null);
});
