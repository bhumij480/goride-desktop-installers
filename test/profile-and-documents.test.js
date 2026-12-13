const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { readProfileUpdate, cleanAvatar, MAX_AVATAR_BYTES } = require("../lib/profile");
const documents = require("../lib/document-checker");

const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
const tinyPng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test("profile updates accept a trimmed name and a small image", () => {
  assert.deepEqual(readProfileUpdate({ name: "  Asha   Rai  " }), { name: "Asha Rai" });
  assert.equal(readProfileUpdate({ avatar: tinyPng }).avatar, tinyPng);
  assert.equal(readProfileUpdate({ avatar: null }).avatar, null);
});

test("profile updates reject bad names, non-images and oversized photos", () => {
  assert.throws(() => readProfileUpdate({}), /Nothing to update/);
  assert.throws(() => readProfileUpdate({ name: "a" }), /at least 2/);
  assert.throws(() => readProfileUpdate({ name: "x".repeat(81) }), /under 80/);
  assert.throws(() => cleanAvatar("data:image/svg+xml;base64,PHN2Zz4="), /PNG, JPEG or WebP/);
  assert.throws(() => cleanAvatar("javascript:alert(1)"), /PNG, JPEG or WebP/);
  const big = "data:image/jpeg;base64," + "A".repeat(Math.ceil(((MAX_AVATAR_BYTES + 1024) * 4) / 3));
  assert.throws(() => cleanAvatar(big), /keep it under/);
});

test("the profile route only edits the signed-in user's own row", () => {
  assert.match(server, /route\("PATCH", "\/api\/profile", async \(\{ user, body \}\) =>/);
  // Each value is a bound $n parameter, never interpolated into the SQL text.
  assert.ok(server.includes("sets.push(`name = $${values.length}`)"));
  assert.ok(server.includes("sets.push(`avatar = $${values.length}`)"));
  assert.match(server, /update users set \$\{sets\.join\(", "\)\} where id = \$1 returning name, phone, role, avatar`, values\)/);
});

test("driver documents are checked and stored in one canonical format", () => {
  assert.equal(documents.normalizeLicence("01 02 03456789"), "01-02-03456789");
  assert.equal(documents.normalizePlate("ko-1-pa  1234"), "KO 1 PA 1234");
  assert.equal(documents.normalizePlate("ko1pa1234"), "KO 1 PA 1234");
  assert.ok(documents.LICENCE_RE.test("01-02-03456789"));
  assert.ok(!documents.LICENCE_RE.test("ABC123"));
  assert.ok(documents.PLATE_RE.test("BA 2 KHA 4567"));
  assert.ok(!documents.PLATE_RE.test("1234"));
  assert.match(server, /if \(!documents\.LICENCE_RE\.test\(fields\.license/);
  assert.match(server, /if \(!documents\.PLATE_RE\.test\(fields\.vehicleNumber/);
});

test("offer expiry is sent only to the driver it was offered to", () => {
  assert.match(server, /left join ride_offers mine on mine\.ride_id = r\.id and mine\.driver_phone = \$1 and mine\.status = 'offered' and mine\.expires_at > now\(\)/);
  assert.match(server, /offerExpiresAt: row\.offer_expires_at \? row\.offer_expires_at\.toISOString\(\) : null/);
  assert.match(server, /serverTime: new Date\(\)\.toISOString\(\)/);
});

test("a passenger can become a driver applicant on the same account, never an admin", () => {
  assert.match(server, /route\("POST", "\/api\/account\/become-driver", async \(\{ user, authUser \}\) =>/);
  assert.match(server, /if \(user\.role !== "passenger"\) throw new HttpError\(403, "Only passenger accounts can apply to drive\."\)/);
  assert.match(server, /if \(authUser\?\.emailVerified !== true\) throw new HttpError\(403/);
  assert.match(server, /update users set role = 'driver' where id = \$1 and role = 'passenger' returning name, phone, role/);
});
