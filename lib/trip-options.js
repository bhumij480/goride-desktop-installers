"use strict";

const crypto = require("node:crypto");
const { distanceKm } = require("../public/ride-pricing");
const MAX_FAILURES = 5;
const live = status => ["accepted", "arrived", "in_progress"].includes(status);
const digest = token => crypto.createHash("sha256").update(token).digest("hex");

function newPin(previous) {
  let pin;
  do {
    pin = String(crypto.randomInt(10000)).padStart(4, "0");
  } while (pin === previous);
  return pin;
}

// Nepali keyboards may enter Devanagari digits. Keep leading zeroes intact.
function normalizePin(value) {
  if (typeof value !== "string" || !/^[0-9०-९]{4}$/u.test(value)) return null;
  return value.replace(/[०-९]/gu, digit => String(digit.charCodeAt(0) - 0x0966));
}

async function savePreferences(client, id, body) {
  const pin = body.verifyPickup === true ? newPin() : null;
  const quiet = body.quietRide === true;
  const chat = body.chatOnly === true;
  if (!pin && !quiet && !chat) return;
  await client.query(
    "insert into trip_options (ride_id, pickup_pin, quiet_ride, chat_only) values ($1, $2, $3, $4)",
    [id, pin, quiet, chat]
  );
}

// The state projection never includes the sharing credential or its digest.
const fields = `opt.pickup_pin, opt.pin_failures, opt.quiet_ride, opt.chat_only,
  case when opt.share_expires_at > now() then opt.share_expires_at end as sharing_until,
  car.vehicle_number, car.vehicle_color, car.vehicle_model`;
const joins = `left join trip_options opt on opt.ride_id = r.id
  left join driver_applications car on car.phone = r.driver_phone and car.status = 'approved'`;

function privateDetails(row, passenger, driver) {
  if (!live(row.status) || (!passenger && !driver)) return {};
  const pinRequired = Boolean(row.pickup_pin) && row.status !== "in_progress";
  const pinLocked = pinRequired && row.pin_failures >= MAX_FAILURES;
  const details = { quietRide: Boolean(row.quiet_ride), chatOnly: Boolean(row.chat_only), pinRequired, pinLocked };
  if (passenger) {
    if (pinRequired && !pinLocked && row.status === "arrived") details.pickupPin = row.pickup_pin;
    if (row.sharing_until) details.sharingUntil = row.sharing_until.toISOString();
    if (row.vehicle_number) details.driverVehicle = {
      plate: row.vehicle_number, color: row.vehicle_color, model: row.vehicle_model
    };
  }
  return details;
}

function failure(status, message) {
  return Object.assign(new Error(message), { status });
}

// Lock the ride before its options in every flow, including concurrent start,
// cancellation and link rotation. A rejected PIN must still commit its counter.
async function withRide(db, id, operation) {
  const result = await db.withClient(async client => {
    await client.query("begin");
    try {
      const { rows } = await client.query(
        "select status, passenger_phone, driver_phone from rides where id = $1 for update", [id]
      );
      if (!rows[0]) throw failure(404, "Ride not found.");
      const outcome = await operation(client, rows[0]);
      await client.query("commit");
      return outcome;
    } catch (error) {
      await client.query("rollback");
      throw error;
    }
  });
  if (result instanceof Error) throw result;
  return result;
}

function startRide(db, id, driver, supplied) {
  return withRide(db, id, async (client, ride) => {
    if (ride.driver_phone !== driver || ride.status !== "arrived") {
      throw failure(409, "This ride can no longer be started.");
    }
    const { rows: [options] } = await client.query(
      "select pickup_pin, pin_failures from trip_options where ride_id = $1 for update", [id]
    );
    if (options?.pickup_pin) {
      const locked = () => failure(429, "Ask the passenger to generate a new pickup PIN.");
      if (options.pin_failures >= MAX_FAILURES) throw locked();
      const pin = normalizePin(supplied);
      if (!pin) {
        throw failure(400, "Enter the passenger’s four-digit pickup PIN.");
      }
      if (!crypto.timingSafeEqual(Buffer.from(pin), Buffer.from(options.pickup_pin))) {
        await client.query("update trip_options set pin_failures = pin_failures + 1 where ride_id = $1", [id]);
        return options.pin_failures + 1 >= MAX_FAILURES
          ? locked() : failure(409, "That PIN didn’t match. Check with the passenger at pickup.");
      }
      await client.query("update trip_options set pickup_pin = null, pin_failures = 0 where ride_id = $1", [id]);
    }
    const result = await client.query(
      `update rides set status = 'in_progress', started_at = now()
        where id = $1 and status = 'arrived' and driver_phone = $2 returning *`, [id, driver]
    );
    if (!result.rowCount) throw failure(409, "This ride can no longer be started.");
    return result.rows[0];
  });
}

function passengerAction(db, id, phone, action) {
  return withRide(db, id, async (client, ride) => {
    if (ride.passenger_phone !== phone) throw failure(403, "Only the passenger can change these options.");
    if (action === "stop_share") {
      await client.query("update trip_options set share_hash = null, share_expires_at = null where ride_id = $1", [id]);
      return { ok: true };
    }
    if (!live(ride.status)) throw failure(409, "Wait for an active ride.");
    if (action === "reset_pin") {
      const { rows: [options] } = await client.query(
        "select pickup_pin from trip_options where ride_id = $1 and pin_failures >= $2", [id, MAX_FAILURES]
      );
      if (ride.status !== "arrived" || !options?.pickup_pin) throw failure(409, "No locked PIN to replace.");
      await client.query("update trip_options set pickup_pin = $2, pin_failures = 0 where ride_id = $1",
        [id, newPin(options.pickup_pin)]);
      return { ok: true };
    }
    if (action !== "share") throw failure(400, "Unknown trip option.");
    const token = crypto.randomBytes(32).toString("base64url");
    const { rows } = await client.query(
      `insert into trip_options (ride_id, share_hash, share_expires_at)
       values ($1, $2, now() + interval '2 hours')
       on conflict (ride_id) do update set share_hash = excluded.share_hash,
         share_expires_at = excluded.share_expires_at returning share_expires_at`,
      [id, digest(token)]
    );
    return { token, expiresAt: rows[0].share_expires_at };
  });
}

function sharedStatus(row) {
  if (!live(row.status)) return { status: row.status };
  let remainingKm = null;
  if (row.status === "in_progress" && row.lat != null && row.lng != null &&
      row.destination_lat != null && row.destination_lng != null) {
    const km = distanceKm({ lat: Number(row.lat), lng: Number(row.lng) },
      { lat: Number(row.destination_lat), lng: Number(row.destination_lng) });
    if (km !== null) remainingKm = km < 1 ? 0 : Math.round(km);
  }
  const vehicle = ["Bike", "Auto", "Auto / E-rickshaw", "Car"].includes(row.vehicle) ? row.vehicle : "Ride";
  return { status: row.status, vehicle, remainingKm };
}

async function follow(db, token) {
  const unavailable = () => failure(404, "This link has expired or sharing has stopped.");
  if (typeof token !== "string" || !/^[\w-]{43}$/.test(token)) throw unavailable();
  const { rows } = await db.query(
    `select r.status, r.vehicle, r.destination_lat, r.destination_lng, l.lat, l.lng
       from trip_options opt join rides r on r.id = opt.ride_id
       left join driver_locations l on l.phone = r.driver_phone and l.role = 'driver'
         and r.status = 'in_progress' and l.updated_at >= r.started_at
         and l.updated_at > now() - interval '2 minutes'
      where opt.share_hash = $1 and opt.share_expires_at > now() and r.status <> 'searching'`,
    [digest(token)]
  );
  if (!rows.length) throw unavailable();
  return sharedStatus(rows[0]);
}

module.exports = { newPin, normalizePin, savePreferences, fields, joins, privateDetails, startRide, passengerAction, sharedStatus, follow };
