const test = require("node:test");
const assert = require("node:assert/strict");
const { isTrustedWrite, clientAddress } = require("../lib/request-policy");

const production = { NODE_ENV: "production", GORIDE_PUBLIC_ORIGIN: "https://ride.test" };
const request = headers => ({
  headers: { host: "ride.test", ...headers },
  socket: { remoteAddress: "192.0.2.8" }
});

test("writes require the configured HTTPS origin including scheme, host and port", () => {
  assert.equal(isTrustedWrite(request({ origin: "https://ride.test" }), production), true);
  assert.equal(isTrustedWrite(request({ referer: "https://ride.test/admin" }), production), true);
  for (const origin of ["http://ride.test", "https://ride.test:444", "https://other.test", "null", "invalid", "https://ride.test/path"]) {
    assert.equal(isTrustedWrite(request({ origin, referer: "https://ride.test/" }), production), false);
  }
  assert.equal(isTrustedWrite(request({}), production), false);
  assert.equal(isTrustedWrite(request({ referer: "http://ride.test/admin" }), production), false);
  assert.equal(isTrustedWrite(request({ origin: "https://ride.test", "sec-fetch-site": "cross-site" }), production), false);
  assert.equal(isTrustedWrite(request({ origin: "https://ride.test" }), { NODE_ENV: "production" }), false);
  assert.equal(isTrustedWrite(request({ origin: "http://ride.test" }), { ...production, GORIDE_PUBLIC_ORIGIN: "http://ride.test" }), false);
  assert.equal(isTrustedWrite(request({ host: "other.test", origin: "https://ride.test" }), production), false);
});

test("direct development requests must still match the local port", () => {
  const origin = "http://127.0.0.1:3000";
  assert.equal(isTrustedWrite(request({ origin, host: "127.0.0.1:3000" }), { NODE_ENV: "test" }), true);
  assert.equal(isTrustedWrite(request({ origin, host: "127.0.0.1:4000" }), { NODE_ENV: "test" }), false);
});

test("production writes use the Vercel public domain while previews stay isolated", () => {
  const env = {
    NODE_ENV: "production", VERCEL_ENV: "production",
    VERCEL_PROJECT_PRODUCTION_URL: "ride.test", VERCEL_URL: "deploy.test"
  };
  const site = request({ origin: "https://ride.test" });
  const preview = request({ host: "deploy.test", origin: "https://deploy.test" });
  assert.equal(isTrustedWrite(site, env), true);
  assert.equal(isTrustedWrite(preview, env), false);
  assert.equal(isTrustedWrite(site, { ...env, GORIDE_PUBLIC_ORIGIN: "https://custom.test" }), false);
  assert.equal(isTrustedWrite(site, { ...env, VERCEL_ENV: "preview" }), false);
  assert.equal(isTrustedWrite(preview, { ...env, VERCEL_ENV: "preview" }), true);
});

test("only trusted peers can supply the client address, starting with the closest proxy", () => {
  const req = request({ "x-forwarded-for": "192.0.2.40, 192.0.2.60" });
  assert.equal(clientAddress(req, {}), "192.0.2.8");
  const config = { GORIDE_TRUSTED_PROXIES: "192.0.2.8,192.0.2.20" };
  assert.equal(clientAddress(req, config), "192.0.2.60");
  req.headers["x-forwarded-for"] = "192.0.2.40, 192.0.2.20";
  assert.equal(clientAddress(req, config), "192.0.2.40");
  req.headers["x-forwarded-for"] = "invalid";
  assert.equal(clientAddress(req, config), "192.0.2.8");
  req.socket.remoteAddress = "::ffff:c000:208";
  assert.equal(clientAddress(req, {}), "192.0.2.8");
  req.socket.remoteAddress = "::ffff:192.0.2.8";
  assert.equal(clientAddress(req, {}), "192.0.2.8");
});
