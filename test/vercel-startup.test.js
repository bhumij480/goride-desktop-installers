"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");

// Exercise the exported handler, the same entry point Vercel loads on cold start.
async function productionServer(t, settings) {
  const before = process.env;
  process.env = {
    ...before, NODE_ENV: "production", VERCEL: "1",
    DATABASE_URL: "", DATABASE_URL_UNPOOLED: "", SMS_PROVIDER: "disabled", ...settings
  };
  t.after(() => {
    process.env = before;
    delete require.cache[require.resolve("../server")];
    delete require.cache[require.resolve("../db")];
  });
  const server = http.createServer(require("../server"));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  return path => fetch("http://127.0.0.1:" + server.address().port + path);
}

test("production loads the sign-in page with legacy mock SMS settings", async t => {
  const get = await productionServer(t, {
    DATABASE_URL: "postgresql://127.0.0.1:1/unused", SMS_PROVIDER: "mock"
  });
  const init = t.mock.method(require("../db"), "init", async () => { throw new Error("DB unavailable"); });
  const page = await get("/auth.html");
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type"), /text\/html/);
  assert.match(await page.text(), /id="authPanel"/);
  assert.equal(page.headers.get("x-content-type-options"), "nosniff");
  assert.equal(init.mock.callCount(), 0);
});

test("a missing database leaves static assets available and API requests fail closed", async t => {
  const get = await productionServer(t, {});
  const session = await get("/api/auth/session");
  assert.equal(session.status, 503);
  assert.deepEqual(await session.json(), { error: "Service temporarily unavailable." });
  for (const path of ["/auth.html", "/ui.css", "/brand/goride-reveal.svg"]) {
    const response = await get(path);
    assert.equal(response.status, 200, path);
    await response.arrayBuffer();
  }
});

test("Google's public app information and policy work without an account or database", async t => {
  const get = await productionServer(t, {});
  for (const path of ["/about.html", "/privacy.html", "/public-info.css"]) {
    const response = await get(path);
    assert.equal(response.status, 200, path);
    assert.equal(response.redirected, false);
    assert.equal(response.headers.has("set-cookie"), false);
    const page = await response.text();
    if (path.endsWith(".css")) {
      assert.match(response.headers.get("content-type"), /text\/css/);
      continue;
    }
    assert.match(response.headers.get("content-type"), /text\/html/);
    assert.doesNotMatch(page, /<script|http-equiv="refresh"/i);
    assert.match(page, /href="\/auth.html"/);
    assert.match(page, /<h1[^>]*>/);
    if (path === "/privacy.html") {
      assert.match(page, /Google sign-in/i);
      assert.match(page, /deletion/i);
      assert.match(page, /href="mailto:/);
    }
  }
  for (const path of ["/about.html", "/auth.html", "/"]) {
    const page = await (await get(path)).text();
    assert.ok(page.includes('href="/privacy.html"'), path);
  }
});
