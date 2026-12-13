const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const pricing = require("../public/ride-pricing");

const chowk = { lat: 26.4547, lng: 87.2748 };
const airport = { lat: 26.48139, lng: 87.26389 };

test("the driver offer shows the same rounded commission as trip completion", () => {
  assert.deepEqual(pricing.splitFare(208), { commission: 21, earning: 187 });
  assert.deepEqual(pricing.splitFare(85), { commission: 9, earning: 76 });
});

test("the existing tariffs round once, using full precision in both directions", () => {
  for (const [vehicle, fare] of [["Bike", 88], ["Auto", 121], ["Auto / E-rickshaw", 121], ["Car", 208]]) {
    const quote = pricing.quote(vehicle, chowk, airport);
    assert.equal(quote.fare, fare);
    assert.ok(Math.abs(quote.km - 3.160244) < 0.00001);
    assert.equal(pricing.quote(vehicle, airport, chowk).fare, fare);
  }
});

test("the browser and server agree even when a longer driving route arrives", () => {
  const window = {};
  vm.runInNewContext(fs.readFileSync(require.resolve("../public/ride-pricing"), "utf8"), { window });
  const before = window.GoRidePricing.quote("Bike", chowk, airport);
  window.gorideRoute = { from: chowk, to: airport, km: 6.5 };
  assert.equal(window.GoRidePricing.quote("Bike", chowk, airport).fare, before.fare);
  assert.deepEqual({ ...before }, pricing.quote("Bike", chowk, airport));
});

test("a quote needs distinct pins, real coordinates and a supported vehicle", () => {
  for (const point of [undefined, null, {}, { ...chowk }, { lat: null, lng: 0 }, { lat: "26", lng: 87 },
    { lat: 91, lng: 0 }, { lat: 0, lng: -181 }, { lat: NaN, lng: 0 }, { lat: 0, lng: Infinity }]) {
    assert.equal(pricing.quote("Bike", chowk, point), null);
    assert.equal(pricing.quote("Bike", point, chowk), null);
  }
  assert.equal(pricing.quote("Bike", { lat: 0, lng: 0 }, { lat: 0, lng: 0.001 }).fare, 51);
  for (const vehicle of ["Bus", "constructor", "__proto__"]) {
    assert.equal(pricing.quote(vehicle, chowk, airport), null);
  }
});
