"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const http = require("node:http");
const { once } = require("node:events");
const { handleAuthRoute } = require("../lib/neon-auth");

async function listen(t, handler) {
  const server = http.createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  return "http://127.0.0.1:" + server.address().port;
}

test("Google uses a fixed callback and the Neon SDK exchanges the browser challenge for session cookies", async t => {
  const now = new Date().toISOString();
  const dates = { createdAt: now, updatedAt: now };
  const session = {
    user: { id: "fixture", emailVerified: true, ...dates },
    session: { id: "fixture-session", userId: "fixture", ...dates, expiresAt: new Date(Date.now() + 3600000).toISOString() }
  };
  const challenge = "__Secure-neon-auth.session_challenge=local-test";
  const token = "__Secure-neon-auth.session_token=local-session";
  let signIn, exchanges = 0;
  let destination = "https://accounts.google.com/o/oauth2/v2/auth";
  const provider = await listen(t, async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/sign-in/social") {
      let data = "";
      for await (const chunk of req) data += chunk;
      signIn = JSON.parse(data);
      res.setHeader("Set-Cookie", challenge + "; Path=/; HttpOnly; Secure");
      return res.end(JSON.stringify({ url: destination }));
    }
    if (req.url === "/get-session?neon_auth_session_verifier=valid" && req.headers.cookie?.includes(challenge)) {
      exchanges++;
      res.setHeader("Set-Cookie", token + "; Path=/; HttpOnly; Secure");
      return res.end(JSON.stringify(session));
    }
    if (req.url === "/get-session" && req.headers.cookie?.includes(token)) return res.end(JSON.stringify(session));
    res.writeHead(401);
    res.end("null");
  });
  const app = await listen(t, async (req, res) => {
    try {
      if (!await handleAuthRoute(req, res, new URL(req.url, "http://localhost").pathname)) {
        res.writeHead(404);
        res.end();
      }
    } catch (error) {
      res.writeHead(500);
      res.end(error.message);
    }
  });
  const original = process.env;
  process.env = {
    ...original, NODE_ENV: "test", GORIDE_PUBLIC_ORIGIN: app, NEON_AUTH_BASE_URL: provider,
    NEON_AUTH_COOKIE_SECRET: randomBytes(32).toString("hex")
  };
  t.after(() => { process.env = original; });
  const begin = () => fetch(app + "/api/auth/neon/sign-in/social", {
    method: "POST", headers: { "Content-Type": "application/json", Origin: app },
    body: JSON.stringify({ provider: "google", callbackURL: "https://other.test" })
  });
  const start = await begin();
  assert.equal(start.status, 200);
  assert.equal((await start.json()).url, destination);
  assert.equal(signIn.callbackURL, app + "/api/auth/google/callback");
  assert.equal(signIn.errorCallbackURL, app + "/auth.html?google=error");
  assert.equal(signIn.provider, "google");
  assert.equal(signIn.disableRedirect, true);
  assert.ok(start.headers.getSetCookie().some(value => value.startsWith(challenge)));
  const callback = (code, cookie) => fetch(signIn.callbackURL + "?neon_auth_session_verifier=" + code, {
    redirect: "manual", headers: cookie ? { cookie } : {}
  });
  for (const bad of [await callback("valid"), await callback("expired", challenge)]) {
    assert.equal(bad.status, 303);
    assert.equal(bad.headers.get("location"), "/auth.html?google=error");
    assert.equal(bad.headers.get("set-cookie"), null);
  }
  const good = await callback("valid", challenge);
  assert.equal(exchanges, 1);
  assert.equal(good.status, 303);
  assert.equal(good.headers.get("location"), "/auth.html");
  assert.equal(good.headers.get("cache-control"), "no-store");
  assert.equal(good.headers.get("referrer-policy"), "no-referrer");
  assert.ok(good.headers.getSetCookie().some(value => value.startsWith(token) && value.includes("HttpOnly")));
  assert.ok(good.headers.getSetCookie().some(value => value.includes(".local.session_data=")));
  destination = "https://other.test/redirect";
  const invalid = await begin();
  assert.equal(invalid.status, 502);
  assert.equal(invalid.headers.get("set-cookie"), null);
});
