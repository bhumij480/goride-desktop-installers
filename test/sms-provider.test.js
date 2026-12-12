"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeNepalPhone, createOtp, getSmsConfig, sendSms, sendOtp } = require("../lib/sms");

test("normalizes supported Nepali mobile formats", () => {
  assert.equal(normalizeNepalPhone("9841234567"), "9841234567");
  assert.equal(normalizeNepalPhone("+977 984-123-4567"), "9841234567");
  assert.throws(() => normalizeNepalPhone("12345"), { code: "INVALID_PHONE" });
});

test("generates six-digit cryptographically random OTP values", () => {
  for (let i = 0; i < 50; i += 1) assert.match(createOtp(), /^\d{6}$/);
});

test("SMS defaults to disabled and mock is an explicit development or test opt-in", () => {
  for (const NODE_ENV of ["production", "staging", "development", "test", undefined]) {
    assert.equal(getSmsConfig({ NODE_ENV }).provider, "disabled");
  }
  for (const NODE_ENV of ["staging", "production", undefined]) {
    assert.throws(() => getSmsConfig({ NODE_ENV, SMS_PROVIDER: "mock" }), { code: "MOCK_SMS_IN_PRODUCTION" });
  }
  assert.equal(getSmsConfig({ NODE_ENV: "development", SMS_PROVIDER: "mock" }).provider, "mock");
});

test("mock provider never makes a network request", async () => {
  let called = false;
  const result = await sendSms({
    to: "9841234567",
    text: "Test",
    env: { NODE_ENV: "test", SMS_PROVIDER: "mock" },
    fetchImpl: async () => { called = true; }
  });
  assert.equal(result.status, "simulated");
  assert.equal(called, false);
});

test("Kusha provider sends token only in server-side auth header and checks JSON response", async () => {
  let request;
  const result = await sendSms({
    to: "+977 9841234567",
    text: "GoRide test",
    idempotencyKey: "otp-test-1",
    env: { NODE_ENV: "test", SMS_PROVIDER: "kusha", KUSHA_SMS_API_TOKEN: "secret-test-token" },
    fetchImpl: async (url, options) => {
      request = { url, options };
      return {
        json: async () => ({
          responses: [{
            error: false,
            data: { valid: [{ id: "tenant_1", status: "queued", credit: 1 }], invalid: [] }
          }],
          errors: []
        })
      };
    }
  });
  assert.equal(request.url, "https://kushasms.com/sms/v4/send-user");
  assert.equal(request.options.headers["auth-token"], "secret-test-token");
  assert.equal(request.options.headers["Idempotency-Key"], "otp-test-1");
  assert.deepEqual(JSON.parse(request.options.body), { to: ["9841234567"], text: ["GoRide test"] });
  assert.equal(result.status, "queued");
  assert.equal(result.provider, "kusha");
});

test("Kusha non-success HTTP responses are rejected even with a success-shaped body", async () => {
  await assert.rejects(
    sendSms({
      to: "9841234567",
      text: "Test",
      env: { NODE_ENV: "test", SMS_PROVIDER: "kusha", KUSHA_SMS_API_TOKEN: "secret" },
      fetchImpl: async () => ({
        ok: false,
        status: 503,
        json: async () => ({
          responses: [{ error: false, data: { valid: [{ id: "unexpected", status: "queued" }], invalid: [] } }],
          errors: []
        })
      })
    }),
    { code: "SMS_PROVIDER_HTTP_ERROR", status: 503 }
  );
});

test("Kusha application-level errors are rejected even with HTTP 200", async () => {
  await assert.rejects(
    sendSms({
      to: "9841234567",
      text: "Test",
      env: { NODE_ENV: "test", SMS_PROVIDER: "kusha", KUSHA_SMS_API_TOKEN: "secret" },
      fetchImpl: async () => ({ json: async () => ({ error: true, message: "Not enough balance." }) })
    }),
    { code: "SMS_PROVIDER_REJECTED" }
  );
});

test("production cannot use mock SMS", async () => {
  await assert.rejects(
    sendSms({ to: "9841234567", text: "Test", env: { NODE_ENV: "production", SMS_PROVIDER: "mock" } }),
    { code: "MOCK_SMS_IN_PRODUCTION" }
  );
});

test("OTP sender accepts only six-digit codes", async () => {
  await assert.rejects(
    sendOtp({ to: "9841234567", code: "123", env: { NODE_ENV: "test", SMS_PROVIDER: "mock" } }),
    { code: "INVALID_OTP" }
  );
});
