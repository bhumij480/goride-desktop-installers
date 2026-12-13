/* End-to-end proof that the admin routes write an admin_action_log row.
 *
 * Loopback only. Boots the real server against a disposable database, points
 * Neon Auth at a local stub that reports "no session", then signs a Neon Auth
 * session cookie for a locally created identity with the same HS256 scheme the
 * app validates in production (lib/neon-auth.js -> getNeonAuthSession). The
 * request is therefore authenticated the way production authenticates it, with
 * no production secret and no production database.
 *
 * Exercises MFA, access removal, audit attribution, shared limits and logout
 * across independent app processes. Use a fresh migrated database per run.
 *
 * Usage: DATABASE_URL=postgresql://...@127.0.0.1:PORT/db npm run e2e:admin-audit
 */
const http = require("http");
const crypto = require("crypto");
const { spawn } = require("child_process");
const { Client } = require("pg");

const assert = require("node:assert/strict");
const { Secret, TOTP } = require("otpauth");
const COOKIE_SECRET = crypto.randomBytes(32).toString("hex");
const ADMIN_NAME = "Local E2E Admin";

function fail(message, detail) {
  console.error("admin audit E2E failed:", message);
  if (detail) console.error(detail);
  process.exit(1);
}

function assertLoopback(rawUrl, label) {
  if (!rawUrl) fail(`${label} is not set.`);
  const host = new URL(rawUrl).hostname;
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) {
    fail(`${label} must point at a loopback database, not "${host}".`);
  }
  if (process.env.NODE_ENV === "production") fail("this harness is for local use only.");
  return rawUrl;
}

function listen(server) {
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

async function request(port, path, { method = "GET", body, cookie, origin = "http://127.0.0.1:" + port } = {}) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: {
      ...(origin ? { Origin: origin } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* keep raw text */ }
  return { status: response.status, json, text, setCookie: response.headers.getSetCookie?.() || [] };
}

async function waitForHealth(port, attempts = 60) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      const health = await request(port, "/api/health");
      if (health.status === 200) return health.json;
    } catch { /* not up yet */ }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  fail("the server did not become healthy");
}

/** Sign a session_data cookie with the same HS256 scheme Neon Auth validates. */
async function mintSessionCookie(authUserId, emailVerified = true) {
  const { SignJWT } = await import("jose");
  const { NEON_AUTH_SESSION_DATA_COOKIE_NAME } = await import("@neon/auth/server");
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 60 * 60 * 1000);
  const payload = {
    session: {
      id: crypto.randomUUID(),
      token: "local-e2e-session-token",
      userId: authUserId,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      expiresAt: expiresAt.toISOString()
    },
    user: {
      id: authUserId,
      email: authUserId + "@goride.test",
      emailVerified,
      name: ADMIN_NAME,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString()
    }
  };
  const jwt = await new SignJWT(payload)
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuedAt()
    .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
    .setSubject(authUserId)
    .sign(new TextEncoder().encode(COOKIE_SECRET));
  // trySessionCache requires the session_token cookie name to be present and
  // validates the signed session_data cookie locally.
  return `__Secure-neon-auth.session_token=local-e2e-token; ${NEON_AUTH_SESSION_DATA_COOKIE_NAME}=${jwt}`;
}

async function main() {
  const databaseUrl = assertLoopback(process.env.DATABASE_URL, "DATABASE_URL");
  const authUserId = crypto.randomUUID();
  const otherId = crypto.randomUUID();
  const first = new TOTP({ secret: new Secret({ size: 20 }) });
  const second = new TOTP({ secret: new Secret({ size: 20 }) });

  // Loopback email provider. No customer receives a message.
  const returningId = crypto.randomUUID();
  const returningEmail = returningId + "@goride.test";
  let deliveredTo, activeCode, replyId = returningId;
  const authStub = http.createServer(async (req, res) => {
    if (req.method === "POST" && ["/email-otp/send-verification-otp", "/sign-in/email-otp"].includes(req.url)) {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/email-otp/send-verification-otp" && body.type === "sign-in") {
        deliveredTo = body.email;
        activeCode = String(crypto.randomInt(100000, 1000000));
        return res.end(JSON.stringify({ success: true }));
      }
      if (body.email !== deliveredTo || !activeCode || body.otp !== activeCode) {
        res.writeHead(400);
        return res.end(JSON.stringify({ code: "INVALID_OTP" }));
      }
      activeCode = null;
      return res.end(JSON.stringify({ user: { id: replyId, email: returningEmail, emailVerified: true } }));
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ session: null, user: null }));
  });
  const authPort = await listen(authStub);

  const children = [];
  let serverLog = "";
  async function launch(allowed) {
    const socket = http.createServer();
    const port = await listen(socket);
    await new Promise(resolve => socket.close(resolve));
    const child = spawn(process.execPath, ["server.js"], {
      cwd: __dirname + "/..",
      env: {
        ...process.env,
        NODE_ENV: "test", HOST: "127.0.0.1", APP_PORT: String(port),
        SEED_ADMIN: "false", ALLOW_DEMO_SEED: "false", SMS_PROVIDER: "mock",
        DATABASE_URL: databaseUrl, DATABASE_URL_UNPOOLED: databaseUrl,
        NEON_AUTH_BASE_URL: "http://127.0.0.1:" + authPort,
        NEON_AUTH_COOKIE_SECRET: COOKIE_SECRET,
        GORIDE_PUBLIC_ORIGIN: "http://127.0.0.1:" + port,
        GORIDE_TRUSTED_PROXIES: "",
        GORIDE_ADMIN_AUTH_USER_IDS: allowed.join(","),
        GORIDE_ADMIN_TOTP_SECRETS: JSON.stringify({
          [authUserId]: first.secret.base32, [otherId]: second.secret.base32
        })
      },
      stdio: ["ignore", "pipe", "pipe"]
    });
    children.push(child);
    child.stdout.on("data", chunk => { serverLog += chunk.toString(); });
    child.stderr.on("data", chunk => { serverLog += chunk.toString(); });
    await waitForHealth(port);
    return port;
  }
  const stop = () => {
    for (const child of children) child.kill();
    authStub.close();
  };
  process.on("exit", stop);

  try {
    const [port, peer, removed] = await Promise.all([
      launch([authUserId, otherId]), launch([authUserId, otherId]), launch([otherId])
    ]);
    const post = (server, path, cookie, body = {}, origin) =>
      request(server, path, { method: "POST", cookie, body, origin });
    const session = async (server, cookie) => {
      const response = await request(server, "/api/admin/session", { cookie });
      assert.equal(response.status, 200);
      return response.json.user;
    };
    const grant = (identity, login) => {
      assert.equal(login.status, 200, login.text);
      const value = login.setCookie.find(line => line.startsWith("goride_admin_session="));
      assert.match(value, /HttpOnly; SameSite=Strict/);
      return identity + "; " + value.split(";")[0];
    };

    // 1. No session at all must still be rejected.
    const anonymous = await request(port, "/api/auth/link/admin", { method: "POST", body: {} });
    if (anonymous.status !== 401) {
      fail(`expected 401 without a session, got ${anonymous.status}`, anonymous.text);
    }
    console.log(`anonymous POST /api/auth/link/admin -> ${anonymous.status} ${anonymous.json?.error || ""}`);

    const identityCookie = await mintSessionCookie(authUserId);
    const outsider = await mintSessionCookie(crypto.randomUUID());
    const loginPath = "/api/admin/login";
    assert.equal((await post(port, loginPath, identityCookie, {}, null)).status, 403);
    assert.equal((await post(port, loginPath, identityCookie, {}, "https://other.test")).status, 403);
    assert.equal((await post(port, loginPath, null)).status, 401);
    assert.equal((await post(port, loginPath, outsider)).status, 403);
    assert.equal((await post(port, loginPath, identityCookie)).status, 403);
    assert.equal((await post(port, "/api/auth/link/admin", identityCookie)).status, 401);
    assert.equal((await post(port, "/api/auth/profile", identityCookie, { accountType: "passenger", phone: "9841212345" })).status, 403);
    const payload = { code: first.generate(), phone: "9841212345" };
    const adminCookie = grant(identityCookie, await post(port, loginPath, identityCookie, payload));
    assert.equal((await post(peer, loginPath, identityCookie, payload)).status, 403);
    assert.equal((await session(peer, adminCookie)).role, "admin");
    assert.equal(await session(peer, identityCookie), null);
    assert.equal(await session(removed, adminCookie), null);
    const differentSession = await mintSessionCookie(authUserId);
    const grantOnly = adminCookie.slice(identityCookie.length + 2);
    assert.equal(await session(peer, differentSession + "; " + grantOnly), null);
    assert.equal(await session(peer, grantOnly), null);
    assert.equal((await request(peer, "/api/state", { cookie: identityCookie })).status, 401);
    assert.equal((await request(peer, "/api/admin/overview", { cookie: adminCookie })).status, 200);
    const link = await post(port, "/api/auth/link/admin", adminCookie);
    assert.equal(link.status, 200, link.text);
    console.log("Origin, verified session, MFA replay, allowlist removal and admin overview passed.");

    const applicationId = "E2E-AUDIT-" + Date.now();
    const seedClient = new Client({ connectionString: databaseUrl });
    await seedClient.connect();
    await seedClient.query(
      `insert into driver_applications (id, phone, name, vehicle, subscription_plan, status)
       values ($1, '+15550008888', 'Audit E2E Driver', 'Bike', 'demo_free', 'pending')`,
      [applicationId]
    );
    await seedClient.end();
    const review = await request(port, `/api/applications/${applicationId}`, {
      method: "PATCH",
      body: { status: "approved", note: "Approved by the admin audit E2E." },
      cookie: adminCookie
    });
    if (review.status !== 200) fail(`admin review failed (${review.status})`, review.text);
    console.log(`admin PATCH /api/applications/${applicationId} -> ${review.status}`);

    // 5. Read the audit rows straight from Postgres.
    const client = new Client({ connectionString: databaseUrl });
    await client.connect();
    const reviewRows = await client.query(
      `select id, actor_user_id, actor_label, action, target_id, before_state, after_state
         from admin_action_log where action = 'application.review' and target_id = $1`,
      [applicationId]
    );
    console.log(`admin_action_log rows for the review: ${reviewRows.rowCount}`);
    for (const row of reviewRows.rows) console.log(JSON.stringify(row));
    if (reviewRows.rowCount !== 1) fail(`expected one review audit row, found ${reviewRows.rowCount}`);
    const rows = await client.query(
      `select id, actor_user_id, actor_label, action, target_table, target_id,
              before_state, after_state, created_at
         from admin_action_log where action = 'admin.link' order by id`
    );
    console.log(`admin_action_log rows with action "admin.link": ${rows.rowCount}`);
    for (const row of rows.rows) console.log(JSON.stringify(row));
    const identity = await client.query(
      `select id, name, phone, role, (neon_auth_user_id = $1) as linked_to_e2e_identity
         from users where role = 'admin'`,
      [authUserId]
    );
    console.log("admin profile:", JSON.stringify(identity.rows[0]));
    assert.equal(reviewRows.rows[0].actor_user_id, identity.rows[0]?.id);

    if (rows.rowCount !== 1) fail(`expected exactly one admin.link audit row, found ${rows.rowCount}`);
    if (rows.rows[0].actor_user_id !== identity.rows[0]?.id) {
      fail("audit row actor_user_id does not reference the admin GoRide profile");
    }
    if (rows.rows[0].after_state?.authUserId !== authUserId) {
      fail("audit row does not record the authenticated Neon Auth identity");
    }
    if (!identity.rows[0]?.linked_to_e2e_identity) fail("admin profile was not linked to the identity");

    const otherCookie = await mintSessionCookie(otherId);
    const staff = grant(otherCookie, await post(peer, loginPath, otherCookie, {
      code: second.generate(), phone: "9841212346"
    }));
    assert.equal((await session(port, staff)).phone, "9841212346");
    assert.equal((await post(port, "/api/admin/logout", grantOnly)).status, 200);
    assert.equal(await session(peer, adminCookie), null);
    assert.equal((await request(peer, "/api/state", { cookie: adminCookie })).status, 401);
    assert.equal((await session(port, staff)).role, "admin");
    const logout = await post(peer, "/api/auth/neon/sign-out", staff);
    assert.equal(logout.status, 200, logout.text);
    assert.ok(logout.setCookie.some(value => /^goride_admin_session=;.*Max-Age=0/.test(value)));
    assert.equal(await session(port, staff), null);
    console.log("Independent staff profiles and cross-process revocation on both logout paths passed.");

    // One loopback client has made six login requests across the two processes.
    assert.equal((await post(port, loginPath, null)).status, 401);
    assert.equal((await post(peer, loginPath, null)).status, 401);
    assert.equal((await post(port, loginPath, null)).status, 429);
    await client.query("update auth_rate_limits set expires_at = now() - interval '1 second' where key_hash = $1",
      [crypto.createHash("sha256").update("admin:127.0.0.1").digest("hex")]);
    assert.equal((await post(peer, loginPath, null)).status, 401);
    console.log("Shared rate limit and expiry passed.");

    await client.query(
      "insert into users (name, phone, role, password_hash) values ('Legacy', '9841212347', 'passenger', 'fixture')"
    );
    const otp = await post(port, "/api/auth/link/request", outsider, { phone: "9841212347" });
    assert.equal(otp.status, 200, otp.text);
    assert.deepEqual(Object.keys(otp.json).sort(), ["challengeId", "expiresInSeconds", "message", "ok"]);
    const challenge = await client.query("select status from account_link_requests where id = $1", [otp.json.challengeId]);
    assert.equal(challenge.rows[0]?.status, "pending");
    console.log("Mock SMS challenge response contains no OTP.");
    let passengerCookie;
    let driverCookie;
    let driverPhone;
    for (const [accountType, phone] of [["passenger", "9841212348"], ["driver", "9841212349"]]) {
      const cookie = await mintSessionCookie(crypto.randomUUID());
      if (accountType === "passenger") passengerCookie = cookie;
      const profile = await post(port, "/api/auth/profile", cookie, { name: "Test user", accountType, phone });
      assert.equal(profile.status, 200, profile.text);
      const state = await request(peer, "/api/state", { cookie });
      assert.equal(state.status, 200, state.text);
      assert.equal(state.json.user.role, accountType);
      if (accountType === "driver") {
        driverCookie = cookie;
        driverPhone = state.json.user.phone;
      }
      assert.equal(await session(port, cookie), null);
      assert.equal((await request(peer, "/api/admin/overview", { cookie })).status, 401);
      assert.equal((await request(peer, "/api/applications/" + applicationId, {
        method: "PATCH", cookie, body: { status: "approved" }
      })).status, 401);
    }
    console.log("Passenger and driver state remain available while staff routes stay private.");

    const trip = {
      pickup: "Traffic Chowk", pickupCoords: { lat: 26.4547, lng: 87.2748 },
      destination: "Biratnagar Airport", destinationCoords: { lat: 26.48139, lng: 87.26389 },
      vehicle: "Bike", payment: "Cash", expectedFare: 88, fare: 1
    };
    const book = (server, changes = {}) => post(server, "/api/rides", passengerCookie, { ...trip, ...changes });
    for (const invalid of [{ pickupCoords: null }, { destinationCoords: { lat: null, lng: 0 } },
      { destinationCoords: trip.pickupCoords }, { vehicle: "constructor" }]) {
      assert.equal((await book(port, invalid)).status, 400);
    }
    assert.equal((await book(port, { expectedFare: 1 })).status, 409);
    const attempts = await Promise.all([book(port), book(peer)]);
    assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409]);
    const saved = attempts.find(r => r.status === 200).json;
    assert.equal(saved.fare, 88);
    const live = await request(peer, "/api/state", { cookie: passengerCookie });
    assert.equal(live.json.rides.length, 1);
    assert.equal(live.json.rides[0].id, saved.id);
    assert.equal(live.json.rides[0].hasLiveOffer, false);
    const cancel = await request(port, "/api/rides/" + saved.id, {
      method: "PATCH", cookie: passengerCookie, body: { action: "cancel" }
    });
    assert.equal(cancel.status, 200, cancel.text);
    await client.query(
      `insert into driver_applications (id, phone, name, vehicle, vehicle_number, vehicle_model, vehicle_color, subscription_plan, status)
       values ($1, $2, 'Trip driver', 'Car', 'TEST 123', 'Alto', 'Silver', 'demo_free', 'approved')`,
      ["E2E-TRIP-" + Date.now(), driverPhone]
    );
    assert.equal((await post(port, "/api/driver/availability", driverCookie, { online: true })).status, 200);
    assert.equal((await post(port, "/api/locations", driverCookie, { lat: null, lng: 87 })).status, 400);
    assert.equal((await post(port, "/api/locations", driverCookie, trip.pickupCoords)).status, 200);
    const next = await book(peer, { vehicle: "Car", expectedFare: 208, pickupNote: "Meet by the west gate",
      verifyPickup: true, quietRide: true, chatOnly: true });
    assert.equal(next.status, 200, next.text);
    assert.equal(next.json.fare, 208);
    const offered = await request(port, "/api/state", { cookie: driverCookie });
    const offer = offered.json.rides.find(r => r.id === next.json.id);
    assert.ok(offer?.offerExpiresAt, "nearby approved driver should get a live offer");
    assert.deepEqual(offer.chat, []);
    assert.equal(offer.passengerPhone, "");
    assert.equal(offer.pickupPin, undefined);
    assert.equal(offer.quietRide, undefined);
    assert.equal(offer.chatOnly, undefined);
    const waiting = await request(peer, "/api/state", { cookie: passengerCookie });
    assert.equal(waiting.json.rides.find(r => r.id === next.json.id).hasLiveOffer, true);
    const advance = (action, cookie = driverCookie, extra = {}) =>
      request(port, "/api/rides/" + next.json.id, { method: "PATCH", cookie, body: { action, ...extra } });
    const tracking = cookie => request(peer, "/api/rides/" + next.json.id + "/tracking", { cookie });
    assert.equal((await tracking(passengerCookie)).status, 404);
    const acceptedRide = await advance("accept");
    assert.equal(acceptedRide.status, 200, acceptedRide.text);
    assert.equal((await tracking(driverCookie)).status, 404);
    assert.equal((await tracking(passengerCookie)).json.position, null, "do not reuse a pre-match location");
    assert.equal((await post(port, "/api/locations", driverCookie, trip.pickupCoords)).status, 200);
    const fix = (await tracking(passengerCookie)).json.position;
    assert.deepEqual(fix, { ...trip.pickupCoords, updatedAt: fix.updatedAt });
    assert.ok(Number.isFinite(fix.updatedAt));
    assert.deepEqual((await request(peer, "/api/locations", { cookie: passengerCookie })).json, []);
    assert.equal(acceptedRide.json.chat[0].text, "Meet by the west gate");
    const currentTrip = async cookie => {
      const snapshot = await request(peer, "/api/state", { cookie });
      return snapshot.json.rides.find(ride => ride.id === next.json.id);
    };
    const passengerView = await currentTrip(passengerCookie);
    assert.equal(passengerView.driverVehicle.plate, "TEST 123");
    assert.equal(passengerView.pickupPin, undefined);
    assert.equal((await currentTrip(driverCookie)).quietRide, true);
    assert.equal((await currentTrip(driverCookie)).chatOnly, true);
    assert.equal((await advance("share")).status, 403);
    const share = async () => (await advance("share", passengerCookie)).json.token;
    const follow = token => post(peer, "/api/trip-status", null, { token });
    const original = await share();
    assert.match(original, /^[\w-]{43}$/);
    assert.equal((await follow(original)).json.status, "accepted");
    const replacement = await share();
    assert.equal((await follow(original)).status, 404);
    assert.equal((await advance("stop_share", passengerCookie)).status, 200);
    assert.equal((await follow(replacement)).status, 404);
    const token = await share();
    const reply = await advance("chat", passengerCookie, { message: "Blue bag" });
    assert.equal(reply.status, 200, reply.text);
    const assigned = await request(peer, "/api/state", { cookie: driverCookie });
    const chat = assigned.json.rides.find(r => r.id === next.json.id).chat;
    assert.equal(chat[1].text, "Blue bag");
    assert.ok(chat.every(entry => !("senderPhone" in entry)));
    assert.equal((await advance("arrive")).status, 200);
    const pin = (await currentTrip(passengerCookie)).pickupPin;
    assert.match(pin, /^\d{4}$/);
    assert.equal((await currentTrip(driverCookie)).pickupPin, undefined);
    assert.equal((await advance("start", passengerCookie, { pickupPin: pin })).status, 403);
    // A pre-upgrade server cannot skip verification on an opted-in ride.
    await assert.rejects(
      client.query("update rides set status = 'in_progress', started_at = now() where id = $1", [next.json.id]),
      /Verify the pickup PIN/
    );
    assert.equal((await advance("start")).status, 400);
    const wrong = pin === "1000" ? "2000" : "1000";
    const start = (server, pickupPin) => request(server, "/api/rides/" + next.json.id, {
      method: "PATCH", cookie: driverCookie, body: { action: "start", pickupPin }
    });
    const failed = await Promise.all([port, peer, port, peer, port].map(server => start(server, wrong)));
    assert.ok(failed.every(r => r.status === 409 || r.status === 429));
    assert.equal((await start(peer, pin)).status, 429);
    assert.equal((await advance("reset_pin")).status, 403);
    assert.equal((await advance("reset_pin", passengerCookie)).status, 200);
    const refreshed = (await currentTrip(passengerCookie)).pickupPin;
    assert.notEqual(refreshed, pin);
    assert.equal((await start(port, pin)).status, 409);
    const starts = await Promise.all([start(port, refreshed), start(peer, refreshed)]);
    assert.deepEqual(starts.map(r => r.status).sort(), [200, 409]);
    assert.equal((await currentTrip(passengerCookie)).pickupPin, undefined);
    assert.equal((await follow(token)).json.remainingKm, null);
    assert.equal((await post(peer, "/api/locations", driverCookie, trip.pickupCoords)).status, 200);
    assert.deepEqual((await follow(token)).json, { status: "in_progress", vehicle: "Car", remainingKm: 3 });
    // Migration 006 timestamps every UPDATE. Insert an old fixture instead.
    const stale = await client.query(
      `with sample as (delete from driver_locations where phone = $1 returning *)
       insert into driver_locations (id, name, phone, role, lat, lng, updated_at)
       select id, name, phone, role, lat, lng, now() - interval '3 minutes' from sample
       returning updated_at < now() - interval '2 minutes' as stale`, [driverPhone]
    );
    assert.equal(stale.rows[0].stale, true);
    assert.equal((await tracking(passengerCookie)).json.position, null);
    assert.equal((await follow(token)).json.remainingKm, null);
    assert.equal((await book(peer)).status, 409);
    const completed = await advance("complete");
    assert.equal(completed.status, 200, completed.text);
    assert.equal((await tracking(passengerCookie)).status, 404);
    assert.equal(completed.json.driverEarning, 187);
    assert.equal(completed.json.commission, 21);
    assert.deepEqual((await follow(token)).json, { status: "completed" });
    await client.query("update trip_options set share_expires_at = now() where ride_id = $1", [next.json.id]);
    assert.equal((await follow(token)).status, 404);
    assert.equal((await follow("invalid")).status, 404);
    assert.equal((await advance("share", passengerCookie)).status, 409);
    const otherTrip = async () => {
      await post(port, "/api/driver/availability", driverCookie, { online: true });
      await post(port, "/api/locations", driverCookie, trip.pickupCoords);
      const booked = await book(port, { vehicle: "Car", expectedFare: 208 });
      assert.equal(booked.status, 200, booked.text);
      const act = (action, cookie = driverCookie) => request(peer, "/api/rides/" + booked.json.id, {
        method: "PATCH", cookie, body: { action }
      });
      const accepted = await act("accept");
      assert.equal(accepted.status, 200, accepted.text);
      return act;
    };
    const cancelTrip = await otherTrip();
    const cancelledToken = (await cancelTrip("share", passengerCookie)).json.token;
    assert.equal((await cancelTrip("cancel", passengerCookie)).status, 200);
    assert.deepEqual((await follow(cancelledToken)).json, { status: "cancelled" });
    const noPin = await otherTrip();
    assert.equal((await noPin("arrive")).status, 200);
    assert.equal((await noPin("start")).status, 200);
    assert.equal((await noPin("complete")).status, 200);
    // All four drivers are outside 4 km. No state poll should be needed to
    // get a first offer or to replace a declined offer while two are pending.
    await post(port, "/api/driver/availability", driverCookie, { online: true });
    const outside = { ...trip.pickupCoords, lat: trip.pickupCoords.lat + 0.04 };
    await post(port, "/api/locations", driverCookie, outside);
    for (let i = 1; i <= 3; i++) {
      const phone = "984121237" + i;
      await client.query("insert into users (name, phone, role, password_hash) values ('Other', $1, 'driver', 'fixture')", [phone]);
      await client.query(`insert into driver_applications (id, phone, name, vehicle, vehicle_number, vehicle_model, vehicle_color, subscription_plan, status)
        values ($1, $2, 'Other', 'Car', $3, 'Alto', 'Silver', 'demo_free', 'approved')`, ["EXTRA-" + i, phone, "TEST " + i]);
      await client.query("insert into driver_status (phone, online) values ($1, true)", [phone]);
      await client.query(`insert into driver_locations (id, name, phone, role, lat, lng, updated_at)
        values ($1, 'Other', $2, 'driver', $3, $4, now())`, ["driver:" + phone, phone, outside.lat + 0.009 * i, outside.lng]);
    }
    const wider = await book(port, { vehicle: "Car", expectedFare: 208 });
    assert.equal(wider.status, 200, wider.text);
    const pending = async (id = wider.json.id) => (await client.query(
      "select driver_phone from ride_offers where ride_id = $1 and status = 'offered'", [id]
    )).rows.map(row => row.driver_phone);
    const before = await pending();
    assert.equal(before.length, 3);
    assert.ok(before.includes(driverPhone));
    const decline = await request(peer, "/api/rides/" + wider.json.id, {
      method: "PATCH", cookie: driverCookie, body: { action: "decline" }
    });
    assert.equal(decline.status, 200, decline.text);
    const after = await pending();
    assert.equal(after.length, 3);
    assert.ok(!after.includes(driverPhone));
    assert.equal(after.filter(phone => before.includes(phone)).length, 2);
    const cancelWider = await request(port, "/api/rides/" + wider.json.id, {
      method: "PATCH", cookie: passengerCookie, body: { action: "cancel" }
    });
    assert.equal(cancelWider.status, 200);
    assert.deepEqual(await pending(), [], "cancelling immediately frees every offered driver");
    const retry = await book(peer, { vehicle: "Car", expectedFare: 208 });
    assert.equal(retry.status, 200, retry.text);
    assert.equal((await pending(retry.json.id)).length, 3);
    assert.ok((await pending(retry.json.id)).includes(driverPhone));
    const offline = await post(port, "/api/driver/availability", driverCookie, { online: false });
    assert.equal(offline.status, 200);
    assert.equal((await pending(retry.json.id)).length, 3);
    assert.ok(!(await pending(retry.json.id)).includes(driverPhone));
    console.log("Private live tracking, immediate wider matching and offer refill after decline or offline passed.");
    console.log("PIN database guard, cancelled links and opt-out trip passed.");
    console.log("Private preferences, pickup PIN, locked retries, revocation and link expiry passed.");
    console.log("Dispatch, private pickup notes, chat, ride lifecycle and driver earnings passed.");
    console.log("Fare validation, concurrent booking and rebooking passed across two servers.");
    // Start an independent rate-limit window for the recovery scenario.
    await client.query("delete from auth_rate_limits where key_hash = $1",
      [crypto.createHash("sha256").update("auth:127.0.0.1").digest("hex")]);
    const returning = await mintSessionCookie(returningId);
    const unverified = await mintSessionCookie(returningId, false);
    const old = await client.query(
      "insert into users (name, phone, role, password_hash, email) values ('Returning', '9841212350', 'driver', 'fixture', $1) returning id",
      [returningEmail.toUpperCase()]
    );
    const emailRequest = "/api/auth/link/email/request";
    const emailVerify = "/api/auth/link/email/verify";
    const sessionInfo = await request(port, "/api/auth/session", { cookie: returning });
    assert.equal(sessionInfo.json.emailLinkAvailable, true);
    assert.equal((await post(port, emailRequest, null)).status, 401);
    assert.equal((await post(port, "/api/auth/profile", unverified, {
      name: "Unverified", phone: "9841212351", accountType: "passenger"
    })).status, 403);
    assert.equal((await post(port, emailRequest, unverified)).status, 403);
    assert.equal((await post(port, emailRequest, outsider, { email: returningEmail })).status, 409);
    assert.equal((await post(port, emailRequest, identityCookie)).status, 403);
    assert.equal(deliveredTo, undefined);
    const sent = await post(port, emailRequest, returning, { email: "other@goride.test", phone: "9841212347" });
    assert.equal(sent.status, 200, sent.text);
    assert.equal(deliveredTo, returningEmail);
    assert.deepEqual(sent.json, { ok: true });
    assert.equal((await post(peer, emailRequest, returning)).status, 429);
    assert.equal((await post(peer, emailVerify, returning, { code: "000000" })).status, 400);
    replyId = crypto.randomUUID();
    assert.equal((await post(peer, emailVerify, returning, { code: activeCode })).status, 403);
    assert.equal((await request(port, "/api/auth/session", { cookie: returning })).json.emailLinkAvailable, true);
    await client.query("update auth_rate_limits set expires_at = now() - interval '1 second' where key_hash = $1",
      [crypto.createHash("sha256").update("email-link-send:" + returningId).digest("hex")]);
    replyId = returningId;
    assert.equal((await post(port, emailRequest, returning)).status, 200);
    const usedCode = activeCode;
    const verified = await post(peer, emailVerify, returning, { code: activeCode, role: "admin" });
    assert.equal(verified.status, 200, verified.text);
    assert.deepEqual(verified.json, { ok: true });
    assert.equal((await post(port, emailVerify, returning, { code: usedCode })).status, 409);
    assert.equal((await post(peer, emailRequest, returning)).status, 409);
    const linked = await client.query("select id, role, phone from users where neon_auth_user_id = $1", [returningId]);
    assert.deepEqual(linked.rows, [{ id: old.rows[0].id, role: "driver", phone: "9841212350" }]);
    const audit = await client.query(
      "select target_user_id from account_link_audit where actor_auth_user_id = $1 and action = 'linked'", [returningId]
    );
    assert.deepEqual(audit.rows, [{ target_user_id: old.rows[0].id }]);
    console.log("Email recovery binds only the verified identity and keeps the original profile and role.");
    await client.end();
    console.log("\nAdmin audit E2E passed.");
    process.exit(0);
  } catch (error) {
    fail(error.stack, serverLog);
  }
}

main().catch(error => fail(error.message));
