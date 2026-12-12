const test = require("node:test");
const assert = require("node:assert/strict");
const { Secret, TOTP } = require("otpauth");
const { allowedIdentity, verifyFactor, authorized, adminCookie } = require("../lib/admin-access");

const secret = new Secret({ size: 20 });
const env = {
  GORIDE_ADMIN_AUTH_USER_IDS: "a,b",
  GORIDE_ADMIN_TOTP_SECRETS: JSON.stringify({ a: secret.base32 })
};
const session = { user: { id: "a", emailVerified: true }, session: {
  id: "session-a", userId: "a", expiresAt: new Date(Date.now() + 60000).toISOString()
} };

test("admin authorization requires an individually verified and allowlisted Neon identity", () => {
  assert.equal(allowedIdentity(session, env), true);
  assert.equal(allowedIdentity(session, { ...env, GORIDE_ADMIN_AUTH_USER_IDS: "b" }), false);
  assert.equal(allowedIdentity({ ...session, user: { id: "a", emailVerified: false } }, env), false);
  assert.equal(allowedIdentity({ ...session, session: { ...session.session, userId: "b" } }, env), false);
  assert.equal(allowedIdentity({ ...session, session: { ...session.session, expiresAt: new Date(0).toISOString() } }, env), false);
  assert.equal(allowedIdentity(null, env), false);
});

test("production cookies require HTTPS, are HttpOnly and expire on logout", () => {
  const env = { NODE_ENV: "production" };
  assert.match(adminCookie("token", env), /HttpOnly; SameSite=Strict; Path=\/; Max-Age=28800; Secure/);
  assert.match(adminCookie(null, env), /^goride_admin_session=;.*Max-Age=0; Secure/);
});

test("MFA accepts the correct time step and fails closed for wrong or absent configuration", () => {
  const timestamp = 1800000000000;
  const code = new TOTP({ secret }).generate({ timestamp });
  assert.equal(verifyFactor("a", code, env, timestamp), timestamp / 30000);
  assert.equal(verifyFactor("a", code, env, timestamp + 120000), null);
  assert.equal(verifyFactor("b", code, env, timestamp), null);
  assert.equal(verifyFactor("a", "wrong", env, timestamp), null);
  assert.equal(verifyFactor("a", code, {}, timestamp), null);
});

test("staff accounts cannot share an authenticator key", () => {
  const shared = { ...env, GORIDE_ADMIN_TOTP_SECRETS: JSON.stringify({ a: secret.base32, b: secret.base32 }) };
  assert.equal(verifyFactor("a", new TOTP({ secret }).generate(), shared), null);
});

test("a role alone or a cookie alone cannot authorize an administrator", async () => {
  const db = { query: () => assert.fail("a missing credential should stop authorization before the database") };
  assert.equal(await authorized(db, { headers: {} }, session, { role: "admin" }), false);
  const req = { headers: { cookie: "goride_admin_session=" + "a".repeat(43) } };
  assert.equal(await authorized(db, req, null, { role: "admin" }), false);
  assert.equal(await authorized(db, req, session, { role: "passenger" }), false);
});
