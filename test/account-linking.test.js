"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { createAccountLinkingService, digestOtp, safeEqualHex, OTP_TTL_SECONDS, MAX_ATTEMPTS } = require("../lib/account-linking");

test("account-link OTP digest is bound to identity, challenge and phone", () => {
  const secret = "test-secret-that-is-long-enough-for-hmac";
  const base = { secret, authUserId: "auth-1", challengeId: crypto.randomUUID(), phone: "9841234567", code: "012345" };
  const digest = digestOtp(base);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal(safeEqualHex(digest, digestOtp(base)), true);
  assert.equal(safeEqualHex(digest, digestOtp({ ...base, code: "999999" })), false);
  assert.equal(safeEqualHex(digest, digestOtp({ ...base, authUserId: "auth-2" })), false);
  assert.equal(safeEqualHex(digest, "not-a-digest"), false);
});

test("account-link OTP policy has a five-minute lifetime and five attempts", () => {
  assert.equal(OTP_TTL_SECONDS, 300);
  assert.equal(MAX_ATTEMPTS, 5);
});

const fs = require("node:fs");
const path = require("node:path");
const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
const migration = fs.readFileSync(path.join(__dirname, "..", "db/migrations/012_account_linking_safety.sql"), "utf8");
const service = fs.readFileSync(path.join(__dirname, "..", "lib/account-linking.js"), "utf8");

test("account linking uses dedicated short-lived challenge and audit tables", () => {
  assert.ok(migration.includes("create table if not exists account_link_requests"));
  assert.ok(migration.includes("create table if not exists account_link_audit"));
  assert.ok(migration.includes("otp_hash text not null"));
  assert.ok(migration.includes("expires_at timestamptz not null"));
  assert.ok(migration.includes("attempts between 0 and 5"));
});

test("account linking routes are wired to the authenticated Neon Auth identity", () => {
  assert.ok(server.includes("/api/auth/link/request"));
  assert.ok(server.includes("/api/auth/link/verify"));
  assert.ok(server.includes("/api/auth/link/admin"));
  assert.ok(server.includes("accountLinking.request({ authUser, phone: body.phone })"));
  assert.ok(server.includes("accountLinking.verify({ authUser, challengeId: body.challengeId, code: body.code })"));
  assert.ok(service.includes("if (!authUser?.id)"));
});

test("OTP codes are HMAC-digested, expire, have attempt limits and are consumed once", () => {
  assert.ok(service.includes('createHmac("sha256"'));
  assert.ok(service.includes("timingSafeEqual"));
  assert.ok(service.includes("OTP_TTL_SECONDS = 5 * 60"));
  assert.ok(service.includes("MAX_ATTEMPTS = 5"));
  assert.ok(service.includes("status = 'consumed', consumed_at = now()"));
});

test("admin linking is allowlist-only and excluded from phone OTP", () => {
  assert.ok(service.includes("allowedAuthUserIds?.has(authUser.id)"));
  assert.ok(service.includes('"admin_linked"'));
  assert.ok(service.includes('matches.rows[0].role !== "admin"'));
  assert.ok(server.includes("allowedAuthUserIds: adminAuthUserIds()"));
});


test("disabled or invalid SMS fails uniformly before looking up whether a phone exists", async () => {
  for (const env of [{}, { SMS_PROVIDER: "kusha" }, { SMS_PROVIDER: "unknown" },
    { NODE_ENV: "production", SMS_PROVIDER: "mock" }]) {
    const linking = createAccountLinkingService({ db: {}, env });
    await assert.rejects(linking.request({ authUser: { id: "test" }, phone: "9841234567" }),
      { status: 503, code: "SMS_UNAVAILABLE" });
  }
});

test("admin-link failures roll back an unfinished database transaction", async () => {
  const statements = [];
  const client = {
    async query(sql) {
      statements.push(sql.trim().toLowerCase());
      if (sql.includes("where role = 'admin'")) {
        return { rowCount: 1, rows: [{ id: "legacy-admin", name: "Admin", phone: "9841234567", neon_auth_user_id: null }] };
      }
      if (sql.includes("where neon_auth_user_id = $1 and id <> $2")) {
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes("update users u")) return { rowCount: 0, rows: [] };
      return { rowCount: 0, rows: [] };
    }
  };
  const db = {
    async withClient(callback) { return callback(client); },
    async query() { return { rowCount: 0, rows: [] }; }
  };
  const service = createAccountLinkingService({
    db,
    env: { GORIDE_OTP_SECRET: "test-secret-that-is-long-enough-for-hmac" }
  });

  await assert.rejects(
    service.linkAdmin({
      authUser: { id: "allowlisted-auth-user" },
      allowedAuthUserIds: new Set(["allowlisted-auth-user"])
    }),
    { code: "ADMIN_LINK_CONFLICT" }
  );
  assert.ok(statements.includes("rollback"), "unfinished transaction must be rolled back");
});
