const test = require("node:test");
const assert = require("node:assert/strict");
const trips = require("../lib/trip-options");

const row = {
  status: "arrived", pickup_pin: "0042", pin_failures: 0, quiet_ride: true, chat_only: true,
  vehicle_number: "TEST 123", vehicle_model: "Dio", vehicle_color: "Blue",
  sharing_until: new Date("2026-12-13T08:00:00Z")
};

test("only the booking passenger gets a PIN and only after arrival", () => {
  const passenger = trips.privateDetails(row, true, false);
  assert.equal(passenger.pickupPin, "0042");
  assert.equal(passenger.driverVehicle.plate, "TEST 123");
  assert.ok(passenger.sharingUntil);
  for (const status of ["accepted", "in_progress", "completed", "cancelled", "searching"]) {
    assert.equal(trips.privateDetails({ ...row, status }, true, false).pickupPin, undefined);
  }
  const driver = trips.privateDetails(row, false, true);
  assert.equal(driver.pinRequired, true);
  assert.equal(driver.quietRide, true);
  assert.equal(driver.chatOnly, true);
  assert.equal(driver.pickupPin, undefined);
  assert.equal(driver.sharingUntil, undefined);
  assert.deepEqual(trips.privateDetails(row, false, false), {});
  assert.deepEqual(trips.privateDetails({ ...row, status: "searching" }, false, true), {});
});

test("drivers can enter the PIN on a Nepali keyboard without dropping zeroes", () => {
  assert.equal(trips.normalizePin("००४२"), "0042");
  assert.equal(trips.normalizePin("०0४2"), "0042");
  for (const invalid of [42, "42", " 0042", {}, "abcd", "००४२३", null]) {
    assert.equal(trips.normalizePin(invalid), null);
  }
});

test("a locked pickup requires the passenger to generate a different PIN", () => {
  const locked = trips.privateDetails({ ...row, pin_failures: 5 }, true, false);
  assert.equal(locked.pinLocked, true);
  assert.equal(locked.pickupPin, undefined);
  for (let i = 0; i < 30; i++) {
    const pin = trips.newPin("0042");
    assert.match(pin, /^\d{4}$/);
    assert.notEqual(pin, "0042");
  }
});

test("a shared trip is an allowlist with rounded distance only during the trip", () => {
  const active = { ...row, status: "in_progress", vehicle: "Car", passenger_phone: "private",
    destination_lat: 26.48139, destination_lng: 87.26389, lat: 26.4547, lng: 87.2748 };
  assert.deepEqual(trips.sharedStatus(active), { status: "in_progress", vehicle: "Car", remainingKm: 3 });
  assert.equal(trips.sharedStatus({ ...active, lat: null }).remainingKm, null);
  assert.equal(trips.sharedStatus({ ...active, vehicle: "Private legacy text" }).vehicle, "Ride");
  assert.equal(trips.sharedStatus({ ...active, status: "accepted" }).remainingKm, null);
  assert.deepEqual(trips.sharedStatus({ ...active, status: "completed" }), { status: "completed" });
  assert.deepEqual(trips.sharedStatus({ ...active, status: "cancelled" }), { status: "cancelled" });
});
