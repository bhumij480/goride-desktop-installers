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
const { publicOrigin } = require("./request-policy");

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
const GOOGLE_CALLBACK = "/api/auth/google/callback";
const GOOGLE_ERROR = "/auth.html?google=error";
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

// Keep the verifier off the HTML page and out of browser history and referrers.
async function googleCallback(req, res, config) {
  const origin = publicOrigin(req);
  let cookies;
  try {
    if (origin && !config.error) {
      const { processAuthMiddleware, NEON_AUTH_SESSION_COOKIE_NAME } = await import("@neon/auth/server");
      const url = new URL(GOOGLE_CALLBACK, origin);
      const verifier = new URL(req.url, origin).searchParams.get("neon_auth_session_verifier");
      if (verifier) {
        url.searchParams.set("neon_auth_session_verifier", verifier);
        const result = await processAuthMiddleware({
          request: new Request(url, { headers: { cookie: req.headers.cookie || "", origin } }),
          pathname: GOOGLE_CALLBACK, loginUrl: "/auth.html", skipRoutes: [],
          baseUrl: config.baseUrl, cookieSecret: config.cookieSecret, sameSite: "lax"
        });
        if (result.action === "redirect_oauth" &&
            result.cookies.some(value => value.startsWith(NEON_AUTH_SESSION_COOKIE_NAME + "=") &&
              !value.startsWith(NEON_AUTH_SESSION_COOKIE_NAME + "=;"))) {
          cookies = result.cookies;
        }
      }
    }
  } catch {
    console.error("[auth] Google session exchange failed.");
  }
  if (cookies) res.setHeader("Set-Cookie", cookies);
  res.writeHead(303, {
    Location: cookies ? "/auth.html" : GOOGLE_ERROR,
    "Cache-Control": "no-store", "Referrer-Policy": "no-referrer"
  });
  res.end();
}

async function handleAuthRoute(req, res, pathname) {
  if (req.method === "GET" && pathname === GOOGLE_CALLBACK) {
    await googleCallback(req, res, authConfig());
    return true;
  }
  if (pathname !== PREFIX && !pathname.startsWith(PREFIX + "/")) return false;

  const config = authConfig();
  if (config.error) {
    sendJson(res, 501, { error: config.error });
    return true;
  }

  const path = pathname.slice(PREFIX.length + 1);
  let body = ["GET", "HEAD"].includes(req.method) ? undefined : await readBody(req);
  const headersIn = toHeaders(req.headers);
  const googleSignIn = path === "sign-in/social" && req.method === "POST";
  if (googleSignIn) {
    const origin = publicOrigin(req);
    let provider;
    try { provider = JSON.parse(body).provider; } catch { /* reject below */ }
    if (!origin || provider !== "google") {
      sendJson(res, 400, { error: "Google sign-in is unavailable for this site." });
      return true;
    }
    // The client can't supply an arbitrary destination or provider credentials.
    body = JSON.stringify({
      provider, disableRedirect: true, callbackURL: origin + GOOGLE_CALLBACK,
      errorCallbackURL: origin + GOOGLE_ERROR
    });
    headersIn.delete("content-length");
    headersIn.set("content-type", "application/json");
  }

  const request = new Request(new URL(req.url, `http://${req.headers.host || "127.0.0.1"}`), {
    method: req.method,
    headers: headersIn,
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

  // Shared credentials go through the project's Neon host first. A dedicated
  // Google client can send the browser directly to Google's sign-in page.
  if (googleSignIn && upstream.ok) {
    const payload = await upstream.json().catch(() => null);
    const target = payload?.url && URL.canParse(payload.url) ? new URL(payload.url) : null;
    const allowed = [new URL(config.baseUrl).origin, "https://accounts.google.com"];
    if (!target || target.protocol !== "https:" || target.username || target.password || !allowed.includes(target.origin)) {
      sendJson(res, 502, { error: "Google sign-in did not return a valid destination." });
      return true;
    }
    const cookies = upstream.headers.getSetCookie();
    if (cookies.length) res.setHeader("Set-Cookie", cookies);
    sendJson(res, 200, { url: target.href });
    return true;
  }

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

// Keep the email and the OTP purpose server-controlled for profile recovery.
// The normal browser proxy is intentionally not used to prove a successful link.
async function profileEmailOtp(req, authUser, code = null) {
  const origin = publicOrigin(req);
  const config = authConfig();
  const verifying = code !== null;
  const fail = (status, message) => Object.assign(new Error(message), { status });
  if (!origin || config.error) throw fail(503, "Email verification is temporarily unavailable.");
  const email = authUser.email.trim().toLowerCase();
  const path = verifying ? "sign-in/email-otp" : "email-otp/send-verification-otp";
  const request = new Request(origin + PREFIX + "/" + path, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify(verifying ? { email, otp: code } : { email, type: "sign-in" })
  });
  let result;
  try {
    const proxy = await getAuthProxyRequest();
    result = await proxy({ request, path, ...config, sameSite: "lax" });
  } catch {
    throw fail(503, "Email verification is temporarily unavailable. Please try again.");
  }
  const payload = await result.json().catch(() => null);
  if (result.status === 429) throw fail(429, "Please wait before requesting or entering another code.");
  if (!result.ok && verifying && [400, 401, 403].includes(result.status)) {
    throw fail(400, "That code is incorrect or expired. Try again or request a new code.");
  }
  if (!result.ok || !payload || (!verifying && payload.success !== true)) {
    throw fail(503, "Email verification is temporarily unavailable. Please try again.");
  }
  if (!verifying) return;
  const verified = payload.user;
  if (verified?.id !== authUser.id || verified.emailVerified !== true ||
      verified.email?.trim().toLowerCase() !== email) {
    throw fail(403, "This code could not confirm your account. Sign in again.");
  }
  return result.headers.getSetCookie();
}

module.exports = { handleAuthRoute, getNeonAuthSession, profileEmailOtp, PREFIX };
