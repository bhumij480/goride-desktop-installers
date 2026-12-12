"use strict";

const crypto = require("node:crypto");

const KUSHA_SEND_URL = "https://kushasms.com/sms/v4/send-user";
const DEFAULT_TIMEOUT_MS = 10000;

function normalizeNepalPhone(value) {
  const digits = String(value ?? "").replace(/[^0-9]/g, "");
  const local = digits.startsWith("977") && digits.length === 13 ? digits.slice(3) : digits;
  if (!/^9[0-9]{9}$/.test(local)) {
    const error = new Error("Enter a valid 10-digit Nepali mobile number.");
    error.code = "INVALID_PHONE";
    throw error;
  }
  return local;
}

function createOtp() {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
}

function getSmsConfig(env = process.env) {
  const provider = String(env.SMS_PROVIDER || "disabled").toLowerCase();
  if (provider === "mock" && !["test", "development"].includes(env.NODE_ENV)) {
    const error = new Error("Mock SMS requires an explicit test or development environment.");
    error.code = "MOCK_SMS_IN_PRODUCTION";
    throw error;
  }
  if (!["mock", "kusha", "disabled"].includes(provider)) {
    throw new Error("SMS_PROVIDER must be mock, kusha, or disabled.");
  }
  return {
    provider,
    token: env.KUSHA_SMS_API_TOKEN || "",
    timeoutMs: Math.max(1000, Math.min(Number(env.SMS_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS, 30000))
  };
}

async function sendSms({ to, text, idempotencyKey, env = process.env, fetchImpl = globalThis.fetch }) {
  const phone = normalizeNepalPhone(to);
  const message = String(text ?? "").trim();
  if (!message || message.length > 1000) {
    const error = new Error("SMS text must contain between 1 and 1000 characters.");
    error.code = "INVALID_MESSAGE";
    throw error;
  }

  const config = getSmsConfig(env);
  if (config.provider === "disabled") {
    const error = new Error("SMS delivery is disabled.");
    error.code = "SMS_DISABLED";
    throw error;
  }
  if (config.provider === "mock") {
    return { provider: "mock", status: "simulated", to: phone };
  }

  if (!config.token) {
    const error = new Error("Kusha SMS is selected but KUSHA_SMS_API_TOKEN is not configured.");
    error.code = "SMS_NOT_CONFIGURED";
    throw error;
  }
  if (typeof fetchImpl !== "function") throw new Error("This Node.js runtime does not support fetch.");

  const headers = {
    "auth-token": config.token,
    "content-type": "application/json"
  };
  if (idempotencyKey) headers["Idempotency-Key"] = String(idempotencyKey).slice(0, 180);

  let response;
  try {
    response = await fetchImpl(KUSHA_SEND_URL, {
      method: "POST",
      headers,
      body: JSON.stringify({ to: [phone], text: [message] }),
      signal: AbortSignal.timeout(config.timeoutMs)
    });
  } catch (cause) {
    const error = new Error("Kusha SMS request failed before a response was received.");
    error.code = "SMS_PROVIDER_UNAVAILABLE";
    error.cause = cause;
    throw error;
  }

  // A provider may return a syntactically valid success envelope with a
  // failing HTTP status. Never treat a non-2xx response as accepted delivery.
  if (response.ok === false) {
    const error = new Error("Kusha SMS returned an unsuccessful HTTP status.");
    error.code = "SMS_PROVIDER_HTTP_ERROR";
    error.status = Number(response.status) || 0;
    throw error;
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    const error = new Error("Kusha SMS returned an unreadable response.");
    error.code = "SMS_PROVIDER_BAD_RESPONSE";
    throw error;
  }

  // Kusha's API uses HTTP 200 for application errors; inspect its JSON envelope.
  const result = payload?.responses?.[0];
  const valid = result?.data?.valid || [];
  const invalid = result?.data?.invalid || [];
  if (payload?.error === true || payload?.errors?.length || result?.error === true || valid.length !== 1 || invalid.length) {
    const error = new Error("Kusha SMS did not accept the message.");
    error.code = "SMS_PROVIDER_REJECTED";
    throw error;
  }

  return {
    provider: "kusha",
    status: valid[0].status || "queued",
    messageId: String(valid[0].id || ""),
    to: phone,
    credits: Number(valid[0].credit || 0)
  };
}

async function sendOtp({ to, code, purpose = "GoRide verification", idempotencyKey, env = process.env, fetchImpl }) {
  if (!/^\d{6}$/.test(String(code ?? ""))) {
    const error = new Error("OTP must be a six-digit code.");
    error.code = "INVALID_OTP";
    throw error;
  }
  const text = `GoRide ${purpose}: ${code}. It expires in 5 minutes. Do not share this code.`;
  return sendSms({ to, text, idempotencyKey, env, fetchImpl });
}

module.exports = { normalizeNepalPhone, createOtp, getSmsConfig, sendSms, sendOtp };
