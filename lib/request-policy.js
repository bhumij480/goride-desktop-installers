"use strict";

const crypto = require("node:crypto");
const { isIP } = require("node:net");

function publicOrigin(req, env = process.env) {
  const { host } = req.headers;
  if (!host || /[\\/?#@\s]/.test(host)) return null;
  try {
    const production = env.NODE_ENV === "production";
    // Preview builds also receive the production domain. Never use it there.
    const deployment = (env.VERCEL_ENV === "production" && env.VERCEL_PROJECT_PRODUCTION_URL) || env.VERCEL_URL;
    const configured = env.GORIDE_PUBLIC_ORIGIN || (deployment && "https://" + deployment);
    if (production && !configured) return null;
    const expected = new URL(configured || (req.socket.encrypted ? "https://" : "http://") + host);
    if (expected.protocol !== "https:" && (production || expected.protocol !== "http:")) return null;
    if (expected.username || expected.password || expected.pathname !== "/" || expected.search || expected.hash) return null;
    if (new URL(expected.protocol + "//" + host).origin !== expected.origin) return null;
    return expected.origin;
  } catch {
    return null;
  }
}

function isTrustedWrite(req, env = process.env) {
  const { origin, referer } = req.headers;
  const expected = publicOrigin(req, env);
  if (!expected || (!origin && !referer) || req.headers["sec-fetch-site"] === "cross-site") return false;
  if (origin !== undefined) return origin === expected;
  try {
    const source = new URL(referer);
    return source.protocol === new URL(expected).protocol && source.origin === expected;
  } catch {
    return false;
  }
}

function normalizeIp(raw) {
  const address = String(raw || "").trim().toLowerCase();
  if (isIP(address) === 4) return address;
  if (isIP(address) !== 6 || address.includes("%")) return null;
  const canonical = new URL("http://[" + address + "]").hostname.slice(1, -1);
  const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(canonical);
  if (!mapped) return canonical;
  const high = parseInt(mapped[1], 16);
  const low = parseInt(mapped[2], 16);
  return [high >> 8, high & 255, low >> 8, low & 255].join(".");
}

function clientAddress(req, env = process.env) {
  let peer = normalizeIp(req.socket.remoteAddress);
  const trusted = new Set((env.GORIDE_TRUSTED_PROXIES || "").split(",").map(normalizeIp).filter(Boolean));
  const hops = String(req.headers["x-forwarded-for"] || "").split(",").reverse();
  for (const hop of hops) {
    if (!trusted.has(peer)) break;
    const next = normalizeIp(hop);
    if (!next) break;
    peer = next;
  }
  return peer || "unknown";
}

// A single atomic update keeps the count consistent across processes.
async function overLimit(db, key, max, seconds) {
  const digest = crypto.createHash("sha256").update(key).digest("hex");
  const { rows } = await db.query(
    "insert into auth_rate_limits as r (key_hash, attempts, expires_at) " +
    "values ($1, 1, now() + $2 * interval '1 second') " +
    "on conflict (key_hash) do update set " +
    "attempts = case when r.expires_at <= now() then 1 else r.attempts + 1 end, " +
    "expires_at = case when r.expires_at <= now() then excluded.expires_at else r.expires_at end " +
    "returning attempts", [digest, seconds]
  );
  if (crypto.randomInt(100) === 0) {
    await db.query("delete from auth_rate_limits where expires_at <= now()");
  }
  return rows[0].attempts > max;
}

async function retryAfter(db, req, pathname) {
  if (pathname === "/api/trip-status") {
    return await overLimit(db, "trip-status:" + clientAddress(req), 120, 60) ? 60 : 0;
  }
  if (pathname === "/api/admin/login") {
    const ip = clientAddress(req);
    return await overLimit(db, "admin:" + ip, 8, 900) ? 900 : 0;
  }
  if (!pathname.startsWith("/api/auth/") || pathname === "/api/auth/neon/sign-out") return 0;
  return await overLimit(db, "auth:" + clientAddress(req), 20, 60) ? 60 : 0;
}

module.exports = { publicOrigin, isTrustedWrite, clientAddress, overLimit, retryAfter };
