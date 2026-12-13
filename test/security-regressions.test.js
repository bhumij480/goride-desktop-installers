const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = file => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const server = read("server.js");
const migration = read("db/migrations/007_neon_auth_and_ride_integrity.sql");
const rideLifecycleMigration = read("db/migrations/015_ride_lifecycle_arrival_and_start.sql");
const app = read("public/app.js");
const matching = read("lib/matching.js");
const local = read("public/local-features.js");
const authPage = read("public/auth.html");

test("admin access requires a verified Neon session and a server-side MFA grant", () => {
  const access = read("lib/admin-access.js");
  assert.match(server, /where u\.neon_auth_user_id = \$1/);
  assert.match(server, /getNeonAuthSession\(req\)/);
  assert.match(server, /adminAccess\.authorized\(db, req, authSession, profileUser\)/);
  assert.match(access, /auth_session_id = \$4/);
  assert.match(access, /revoked_at is null and expires_at > now\(\)/);
  assert.doesNotMatch(server + access, /GORIDE_ADMIN_PASSWORD|GORIDE_ADMIN_NUMBER|verifyAdminToken/);
});

test("admin sessions can open the public app while non-admins remain at the admin login", () => {
  assert.match(app, /if \(isAdminPage\(\) && auth\.user\.role !== "admin"\) return;/);
  assert.doesNotMatch(app, /location\.replace\("\/"\)/);
  assert.match(app, /const initialView = auth\.user\.role === "admin" && !isAdminPage\(\)/);
  assert.match(app, /auth\.user\.role === "admin"\s*\? tab\.dataset\.view === "admin"/);
  assert.match(app, /current\.role === "admin" && !isAdminPage\(\)/);
});

test("new profiles cannot self-assign admin or claim an existing phone", () => {
  assert.match(server, /\["passenger", "driver"\]\.includes\(role\)/);
  assert.match(read("lib/admin-access.js"), /GORIDE_ADMIN_AUTH_USER_IDS/);
  assert.match(server, /select 1 from users where phone = \$1/);
  assert.match(server, /pg_advisory_xact_lock\(hashtextextended\(\$1, 0\)\)/);
  assert.match(server, /original email|original sign-in email/);
});

test("database prevents more than one active ride per driver across arrival and trip", () => {
  assert.ok(rideLifecycleMigration.includes("status IN ('accepted', 'arrived', 'in_progress')"));
  assert.ok(rideLifecycleMigration.includes("rides_one_active_driver_phone_idx"));
  assert.ok(server.includes("select id from rides where driver_phone = $1 and status in ('accepted', 'arrived', 'in_progress') and id <> $2 limit 1"));
});

test("ride lifecycle requires arrival and trip start before completion", () => {
  assert.ok(rideLifecycleMigration.includes("arrived_at"));
  assert.ok(rideLifecycleMigration.includes("started_at"));
  assert.ok(server.includes('if (action === "arrive")'));
  assert.ok(server.includes('if (action === "start")'));
  assert.ok(server.includes('ride.status !== "in_progress"'));
  assert.ok(app.includes('accepted: { action: "arrive"'));
  assert.ok(app.includes('arrived: { action: "start"'));
  assert.ok(app.includes('in_progress: { action: "complete"'));
  assert.ok(app.includes("Your driver has arrived at the pickup location."));
});

test("driver declines are private to the declining driver", () => {
  assert.match(migration, /create table if not exists ride_declines/);
  assert.match(server, /insert into ride_declines/);
  assert.match(server, /o\.driver_phone = \$1/);
  assert.match(server, /o\.status = 'offered' and o\.expires_at > now\(\)/);
  assert.doesNotMatch(server, /update rides set status = 'declined'/);
});

test("ride responses redact other users' phone numbers", () => {
  assert.match(server, /passengerPhone: isAdmin \|\| isPassenger/);
  assert.match(server, /driverPhone: isAdmin \|\| isAssignedDriver/);
});

test("ride completion and cancellation use conditional ownership checks", () => {
  assert.match(server, /status = 'in_progress' and driver_phone = \$4/);
  assert.match(server, /if \(ride\.passenger_phone !== user\.phone\) throw new HttpError\(403/);
  assert.ok(server.includes("where id = $1 and status = any($4::text[])"));
  assert.ok(server.includes('and ${isPassenger ? "passenger_phone" : "driver_phone"} = $2'));
});

test("location APIs validate coordinates and restrict publishing to drivers", () => {
  assert.match(server, /lat < -90 \|\| lat > 90 \|\| lng < -180 \|\| lng > 180/);
  assert.match(server, /user\.role !== "driver"/);
  assert.match(server, /join driver_applications a on a\.phone = l\.phone and a\.status = 'approved'/);
});

test("browser API uses the HttpOnly same-origin session, not local bearer tokens", () => {
  assert.match(app, /credentials: "same-origin"/);
  assert.doesNotMatch(app, /sessionStorage|Authorization = `Bearer/);
  assert.doesNotMatch(app, /\/api\/auth\/logout/);
  assert.match(app, /\/api\/auth\/neon\/sign-out/);
  assert.doesNotMatch(local, /gorideLoginCover|api\/auth\/login|api\/auth\/logout/);
  assert.doesNotMatch(local, /password|localStorage\.setItem/i);
  assert.match(local, /GoRide\.api\('\/api\/locations', \{ method: 'POST'/);
});

test("only verified Neon Auth emails are stored and duplicate addresses are not claimed", () => {
  assert.match(server, /authUser\.emailVerified === true/);
  assert.match(server, /set email = \$2/);
  assert.match(server, /lower\(other\.email\) = \$2/);
  assert.match(server, /neon_auth_user_id, email/);
});


test("driver insights require an authenticated driver, a private token and aggregate-only input", () => {
  assert.match(server, /route\("POST", "\/api\/driver-insights"/);
  assert.match(server, /user\.role !== "driver"/);
  assert.match(server, /GORIDE_INSIGHTS_ACCESS_TOKEN/);
  assert.match(server, /crypto\.timingSafeEqual\(supplied, expected\)/);
  assert.match(server, /body\.zones\.length > 10/);
  assert.match(server, /Number\.isInteger\(item\.demand\)/);
  assert.match(server, /GEMINI_API_KEY/);
  assert.match(server, /"x-goog-api-key": apiKey/);
  assert.doesNotMatch(server, /generateContent\\?key=/);
  assert.doesNotMatch(server, /JSON\.stringify\(\{[^}]*phone[^}]*\}\)/i);
});


test("returning users can use the same login screen for Google, codes, passwords and recovery", () => {
  assert.ok(authPage.includes('id="tabSignin" aria-selected="true"'));
  assert.ok(authPage.includes('id="googleSignIn"'));
  assert.ok(authPage.includes('id="emailSignInCode"'));
  assert.ok(authPage.includes('id="forgotPassword"'));
  assert.ok(authPage.includes('id="linkVerifyForm"'));
  for (const path of ["sign-in/social", "sign-in/email", "sign-in/email-otp", "email-otp/request-password-reset", "email-otp/reset-password"]) {
    assert.ok(authPage.includes('"' + path + '"'), path);
  }
  assert.doesNotMatch(authPage, /localStorage|debugOtp/);
});

test("customer recovery uses the signed-in email and keeps staff sign-in separate", () => {
  assert.doesNotMatch(authPage, /staff portal|Administrator access|linkPhone|SMS recovery|verify your old phone/i);
  assert.ok(authPage.includes('id="linkEmail"'));
  assert.ok(authPage.includes('"/api/auth/link/email/request"'));
  assert.ok(authPage.includes('"/api/auth/link/email/verify"'));
  assert.ok(authPage.includes("emailLinkAvailable"));
  assert.ok(authPage.includes('id="phone"'));
});

test("Neon Auth signup keeps an actionable email OTP verification flow", () => {
  assert.ok(authPage.includes('id="emailVerifyForm"'));
  assert.ok(authPage.includes('"email-otp/verify-email"'));
  assert.ok(authPage.includes('"email-otp/send-verification-otp"'));
  assert.ok(authPage.includes('id="emailOtp"'));
  assert.ok(authPage.includes('id="emailResend"'));
  assert.ok(authPage.includes("beginResendCooldown"));
  assert.ok(authPage.includes("await sendEmailVerificationOtp();"));
  assert.ok(authPage.includes("A verification code was sent to your email."));
  assert.ok(authPage.includes("Use Resend code to try again."));
  assert.ok(authPage.includes("signed-in session"));
  assert.ok(authPage.includes('replace(/\\D/g, "").slice(0, 6)'));
});


test("role-based API boundaries are enforced on the server, not only in the UI", () => {
  // Any verified account can book; drivers and admins need a verified sign-in email.
  assert.match(server, /route\("POST", "\/api\/rides", async \(\{ user, authUser, body \}\) => \{[\s\S]*?const canBook = user\.role === "passenger" \|\| \(\["driver", "admin"\]\.includes\(user\.role\) && authUser\?\.emailVerified === true\);\s*if \(!canBook\) throw new HttpError\(403/);
  assert.match(server, /route\("POST", "\/api\/applications", async \(\{ user, body \}\) => \{\s*if \(user\.role !== "driver"\)/);
  assert.match(server, /route\("POST", "\/api\/driver\/availability", async \(\{ user, body \}\) => \{\s*if \(user\.role !== "driver"\)/);
  assert.match(server, /route\("POST", "\/api\/locations", async \(\{ user, body \}\) => \{[\s\S]*?if \(user\.role !== "driver"\)/);
  assert.match(server, /route\("GET", "\/api\/admin\/overview", async \(\{ user, req \}\) => \{\s*if \(user\.role !== "admin"\)/);
  assert.match(server, /route\("PATCH", "\/api\/applications\/:id", async \(\{ user, params, body \}\) => \{\s*if \(user\.role !== "admin"\)/);
});

test("ride actions enforce role, ride ownership, and assigned-driver checks", () => {
  // The passenger is whoever booked the ride, whatever their role.
  assert.match(server, /if \(ride\.passenger_phone !== user\.phone\) throw new HttpError\(403, "Only the passenger who booked this ride can rate it\."/);
  assert.match(server, /if \(ride\.passenger_phone === user\.phone\) throw new HttpError\(409, "You can't accept a ride you booked yourself\."/);
  assert.match(server, /and l\.phone <> \$6/);
  assert.match(server, /if \(user\.role !== "driver"\).*Only drivers can accept rides/s);
  assert.match(server, /ride\.driver_phone !== user\.phone/);
  assert.match(server, /const isPassenger = ride\.passenger_phone === user\.phone/);
  assert.match(server, /const isAssignedDriver = user\.role === "driver" && ride\.driver_phone === user\.phone/);
  assert.match(server, /if \(!isPassenger && !isAssignedDriver\) \{\s*throw new HttpError\(403, "Only the passenger or assigned driver can cancel this ride\."\)/);
  assert.match(server, /const allowedStatuses = isPassenger \? \["searching", "accepted", "arrived"\] : \["accepted", "arrived"\]/);
  assert.match(server, /if \(!isPassenger && !isDriver\) throw new HttpError\(403, "You are not a participant in this ride\."/);
});

test("admin APIs use the dedicated admin cookie and never accept a passenger or driver session", () => {
  assert.match(server, /const isAdminRoute = pathname\.startsWith\("\/api\/admin\/"\) \|\| applicationReviewRoute/);
  assert.match(server, /if \(profileUser\?\.role === "admin"\)/);
  assert.match(server, /else if \(isAdminRoute\) \{\s*user = null/);
  assert.ok(server.includes('const applicationReviewRoute = req.method === "PATCH"'));
});

test("general state responses are scoped to the signed-in user's role and phone", () => {
  assert.match(server, /if \(isAdmin\) \{\s*const result = await db\.query\(\s*`select r\.\*, pu\.name as passenger_name, du\.name as driver_name[\s\S]*?order by r\.created_at desc limit 200`\s*\)/);
  // Drivers see their assignments, their own bookings, and live offers for other passengers' rides.
  assert.match(server, /where r\.driver_phone = \$1\s+or r\.passenger_phone = \$1\s+or \(\$2::boolean and r\.passenger_phone <> \$1 and exists \(/);
  assert.match(server, /o\.ride_id = r\.id and o\.driver_phone = \$1/);
  assert.match(server, /where r\.passenger_phone = \$1\s+order by r\.created_at desc limit 100/);
  assert.match(server, /const applications = isAdmin\s+\? await loadApplications\(\)\s+: await loadApplications\("where phone = \$1", \[user\.phone\]\)/);
});
test("automatic dispatch broadcasts each round to a small GIPM-ranked batch and supports opt-in fallback", () => {
  assert.match(server, /async function dispatchNextOffer\(rideId, refill = false\)/);
  assert.match(server, /DRIVER_OFFER_SECONDS = 20/);
  assert.match(server, /DRIVER_OFFER_BATCH_SIZE = 3/);
  assert.match(server, /const batch = band\.candidates\.slice\(0, DRIVER_OFFER_BATCH_SIZE - occupied\)/);
  assert.match(server, /from unnest\(\$2::text\[\]\) as selected\(phone\)[\s\S]*?pending\.driver_phone = selected\.phone[\s\S]*?on conflict \(ride_id, driver_phone\) do nothing/);
  assert.match(server, /matching\.dispatchBand\(ranked, 4 \+ round \* 4\)/);
  assert.match(server, /not exists \(select 1 from ride_offers prior where prior\.ride_id = \$1 and prior\.driver_phone = l\.phone\)/);
  assert.match(server, /pg_advisory_xact_lock\(hashtext\(\$1\)\)/);
  assert.match(server, /update ride_offers set status = 'expired'/);
  assert.match(server, /update ride_offers set status = case when driver_phone = \$2 then 'accepted' else 'cancelled' end/);
  assert.match(server, /update ride_offers set status = 'declined'/);
  assert.match(server, /if \(action === "broaden_search"\)/);
  // The female-driver preference is applied while ranking, and broaden_search clears it.
  assert.match(matching, /if \(ride\.requestedFemaleDriver && driver\.female !== true\) continue;/);
  assert.match(server, /update rides set requested_female_driver = false where id = \$1 and passenger_phone = \$2 and status = 'searching'/);
  assert.match(app, /Search all eligible drivers/);
});
