/* Neon Auth (managed Better Auth) for the plain Node http server.
 *
 * The SDK's handleAuthProxyRequest() speaks the Web Request/Response API and
 * does the important local work we cannot do in the browser: it strips the
 * upstream cookie's Domain/Secure flags and mints a signed session_data
 * cookie, so the session works on http://127.0.0.1 instead of only on the
 * neonauth.tech host, and no CORS request leaves the page.
 *
 * Routes: /api/auth/neon/<better-auth-path>
 *   POST /api/auth/neon/sign-up/email   { email, password, name }
 *   POST /api/auth/neon/sign-in/email   { email, password }
 *   GET  /api/auth/neon/get-session     current user, or null
 *   POST /api/auth/neon/sign-out
 */
const { loadEnv } = require("./env");

// @neon/auth/server is ESM-only. Keep this CommonJS adapter compatible with
// Vercel's Node runtime by loading the SDK with native dynamic import().
let authProxyPromise;
async function getAuthProxyRequest() {
  if (!authProxyPromise) {
    authProxyPromise = import("@neon/auth/server")
      .then(namespace => {
        const handler =
          typeof namespace.handleAuthProxyRequest === "function"
            ? namespace.handleAuthProxyRequest
            : namespace.default?.handleAuthProxyRequest;
        if (typeof handler !== "function") {
          throw new TypeError("Neon Auth proxy handler is not exported.");
        }
        return handler;
      })
      .catch(error => {
        authProxyPromise = null;
        throw error;
      });
  }
  return authProxyPromise;
}

loadEnv();

const PREFIX = "/api/auth/neon";
const MIN_SECRET_LENGTH = 32;

function authConfig() {
  const baseUrl = process.env.NEON_AUTH_BASE_URL;
  const cookieSecret = process.env.NEON_AUTH_COOKIE_SECRET;
  if (!baseUrl || !cookieSecret) {
    return { error: "Neon Auth is not configured: set NEON_AUTH_BASE_URL and NEON_AUTH_COOKIE_SECRET." };
  }
  if (cookieSecret.length < MIN_SECRET_LENGTH) {
    return { error: `NEON_AUTH_COOKIE_SECRET must be at least ${MIN_SECRET_LENGTH} characters.` };
  }
  return { baseUrl, cookieSecret };
}

function toHeaders(raw) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) value.forEach(part => headers.append(name, part));
    else headers.set(name, value);
  }
  return headers;
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function sendJson(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(payload));
}

/**
 * Proxies one auth call. Returns true when the request belonged to us, so the
 * caller can stop routing.
 */
async function handleAuthRoute(req, res, pathname) {
  if (pathname !== PREFIX && !pathname.startsWith(PREFIX + "/")) return false;

  const config = authConfig();
  if (config.error) {
    sendJson(res, 501, { error: config.error });
    return true;
  }

  const path = pathname.slice(PREFIX.length + 1);
  const body = ["GET", "HEAD"].includes(req.method) ? undefined : await readBody(req);

  const request = new Request(new URL(req.url, `http://${req.headers.host || "127.0.0.1"}`), {
    method: req.method,
    headers: toHeaders(req.headers),
    body
  });

  const handleAuthProxyRequest = await getAuthProxyRequest();
  const upstream = await handleAuthProxyRequest({
    request,
    path,
    baseUrl: config.baseUrl,
    cookieSecret: config.cookieSecret,
    sameSite: "lax"
  });

  // Set-Cookie must be written as separate header values, so keep them apart.
  const headers = {};
  for (const [name, value] of upstream.headers) {
    if (name.toLowerCase() !== "set-cookie") headers[name] = value;
  }
  const cookies = typeof upstream.headers.getSetCookie === "function" ? upstream.headers.getSetCookie() : [];
  const pendingCookie = res.getHeader("Set-Cookie");
  if (pendingCookie) cookies.push(pendingCookie);
  if (cookies.length) headers["set-cookie"] = cookies;

  res.writeHead(upstream.status, headers);
  res.end(Buffer.from(await upstream.arrayBuffer()));
  return true;
}

/**
 * Read the Better Auth session from the same signed, same-origin cookie used
 * by the browser proxy. Do not trust user IDs or roles supplied by the client.
 */
async function getNeonAuthSession(req) {
  const config = authConfig();
  if (config.error) throw new Error(config.error);

  const headers = new Headers();
  if (req.headers.cookie) headers.set("cookie", req.headers.cookie);
  if (req.headers["user-agent"]) headers.set("user-agent", req.headers["user-agent"]);

  const request = new Request(new URL(PREFIX + "/get-session", "http://localhost"), {
    method: "GET",
    headers
  });
  const handleAuthProxyRequest = await getAuthProxyRequest();
  const response = await handleAuthProxyRequest({
    request,
    path: "get-session",
    baseUrl: config.baseUrl,
    cookieSecret: config.cookieSecret,
    sameSite: "lax"
  });
  if (!response.ok) return null;
  const payload = await response.json().catch(() => null);
  return payload && payload.user && payload.user.id ? payload : null;
}

module.exports = { handleAuthRoute, getNeonAuthSession, PREFIX };
