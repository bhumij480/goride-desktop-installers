#!/usr/bin/env node
/*
 * DEV VERIFICATION ONLY — not production code, never deployed.
 *
 * A local stand-in for the managed Neon Auth provider, so the browser pass in
 * docs/assistive-features-browser-check.md can sign in as fixed test identities
 * without touching the real auth service.
 *
 * It speaks only the calls the app already makes through lib/neon-auth.js:
 *   POST <base>/sign-in/email, /sign-up/email, /sign-out
 *   GET  <base>/get-session
 *
 * The app's own session handling is unchanged: the SDK proxy still mints and
 * verifies the signed `session_data` cookie, and server.js still resolves the
 * profile from users.neon_auth_user_id. This process only plays the upstream.
 *
 * Required env:
 *   DEV_AUTH_PORT   port to listen on (loopback only)
 * Optional env:
 *   DEV_AUTH_EMAILS comma list of test emails (defaults to the fixtures below)
 *
 * Refuses to start in production or without DEV_AUTH_PORT.
 */
const http = require("http");

if (process.env.NODE_ENV === "production") {
  console.error("[dev-auth-stub] refusing to run in production");
  process.exit(1);
}

const PORT = Number(process.env.DEV_AUTH_PORT || 0);
if (!PORT) {
  console.error("[dev-auth-stub] DEV_AUTH_PORT is required, e.g. DEV_AUTH_PORT=5599 node scripts/dev-auth-stub.js");
  process.exit(1);
}

// Test identities. The id is stored in users.neon_auth_user_id by the seed script.
const IDENTITIES = {
  "admin@goride.test": { id: "dev-admin-0001", name: "Local Admin" },
  "passenger@goride.test": { id: "dev-passenger-0001", name: "Asha Passenger" },
  "driver@goride.test": { id: "dev-driver-0001", name: "Bikash Driver" },
  "driver2@goride.test": { id: "dev-driver-0002", name: "Sita Rana" }
};

const allowed = String(process.env.DEV_AUTH_EMAILS || "")
  .split(",")
  .map(value => value.trim().toLowerCase())
  .filter(Boolean);

function identityFor(email) {
  const known = IDENTITIES[email];
  if (known && (!allowed.length || allowed.includes(email))) return known;
  if (allowed.includes(email)) {
    const slug = email.split("@")[0].replace(/[^a-z0-9]+/gi, "-").toLowerCase();
    return { id: `dev-${slug}-0001`, name: email.split("@")[0] };
  }
  return null;
}

function send(res, status, payload, cookies = []) {
  const body = JSON.stringify(payload);
  const headers = { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) };
  if (cookies.length) headers["Set-Cookie"] = cookies;
  res.writeHead(status, headers);
  res.end(body);
}

http
  .createServer((req, res) => {
    let raw = "";
    req.on("data", chunk => (raw += chunk));
    req.on("end", () => {
      const path = String(req.url || "").split("?")[0];
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch {}
      const email = String(body.email || "").toLowerCase();
      const identity = identityFor(email);

      if (path.endsWith("/sign-in/email") || path.endsWith("/sign-up/email")) {
        if (!identity) return send(res, 401, { message: "Unknown dev test account. Try passenger@goride.test." });
        const token = "dev-token-" + identity.id;
        return send(
          res,
          200,
          { token, user: { id: identity.id, email, name: body.name || identity.name, emailVerified: true } },
          [`__Secure-neon-auth.session_token=${token}; Path=/; HttpOnly; SameSite=Lax`]
        );
      }

      if (path.endsWith("/sign-out")) {
        return send(res, 200, { success: true }, ["__Secure-neon-auth.session_token=; Path=/; Max-Age=0"]);
      }

      if (path.endsWith("/get-session")) {
        const bearer = String(req.headers.authorization || "");
        const cookies = String(req.headers.cookie || "");
        const match = /dev-token-(dev-[a-z0-9-]+)/i.exec(`${cookies} ${bearer}`);
        if (!match) return send(res, 200, null);
        const found = Object.values(IDENTITIES).find(item => item.id === match[1]);
        if (!found) return send(res, 200, null);
        return send(res, 200, {
          session: {
            id: "dev-session-" + found.id,
            token: "dev-token-" + found.id,
            userId: found.id,
            expiresAt: new Date(Date.now() + 3600_000).toISOString()
          },
          user: {
            id: found.id,
            email: Object.keys(IDENTITIES).find(key => IDENTITIES[key].id === found.id) || "test@goride.test",
            name: found.name,
            emailVerified: true
          }
        });
      }

      return send(res, 404, { message: "Unknown dev auth route: " + path });
    });
  })
  .listen(PORT, "127.0.0.1", () => {
    console.log(`[dev-auth-stub] listening on http://127.0.0.1:${PORT}`);
    console.log("[dev-auth-stub] test accounts: " + Object.keys(IDENTITIES).join(", ") + " (any password)");
  });
