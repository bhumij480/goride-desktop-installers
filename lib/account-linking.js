"use strict";

const crypto = require("node:crypto");
const { normalizeNepalPhone, createOtp, sendOtp, getSmsConfig } = require("./sms");

const OTP_TTL_SECONDS = 5 * 60;
const MAX_ATTEMPTS = 5;

class AccountLinkError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function digestOtp({ secret, authUserId, challengeId, phone, code }) {
  return crypto.createHmac("sha256", secret)
    .update([authUserId, challengeId, phone, code].join(":"))
    .digest("hex");
}

function safeEqualHex(left, right) {
  if (typeof left !== "string" || typeof right !== "string" ||
      !/^[a-f0-9]{64}$/.test(left) || !/^[a-f0-9]{64}$/.test(right)) return false;
  return crypto.timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));
}

function createAccountLinkingService({ db, env = process.env, smsSender = sendOtp, clock = () => Date.now() }) {
  function otpSecret() {
    const secret = env.GORIDE_OTP_SECRET || env.NEON_AUTH_COOKIE_SECRET || "";
    if (secret.length < 32) {
      throw new AccountLinkError(503, "Account linking is not configured on this server.", "OTP_SECRET_MISSING");
    }
    return secret;
  }

  async function audit(client, authUserId, targetUserId, challengeId, action, detail = "") {
    await client.query(
      `insert into account_link_audit
         (actor_auth_user_id, target_user_id, challenge_id, action, detail)
       values ($1, $2, $3, $4, $5)`,
      [authUserId, targetUserId || null, challengeId || null, action, String(detail).slice(0, 120)]
    );
  }

  async function request({ authUser, phone }) {
    if (!authUser?.id) throw new AccountLinkError(401, "Sign in before linking an existing account.", "AUTH_REQUIRED");
    if (smsSender === sendOtp) {
      let config;
      try {
        config = getSmsConfig(env);
      } catch {
        console.error("[sms] SMS_PROVIDER is invalid for this environment. Phone linking is unavailable.");
      }
      if (!config || config.provider === "disabled" || (config.provider === "kusha" && !config.token)) {
        throw new AccountLinkError(503, "SMS verification is currently unavailable.", "SMS_UNAVAILABLE");
      }
    }
    const normalizedPhone = normalizeNepalPhone(phone);
    const secret = otpSecret();
    const challengeId = crypto.randomUUID();
    const code = createOtp();
    const codeHash = digestOtp({
      secret, authUserId: authUser.id, challengeId, phone: normalizedPhone, code
    });

    const result = await db.withClient(async client => {
      await client.query("begin");
      try {
        await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", ["account-link-identity:" + authUser.id]);
        await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", ["account-link-phone:" + normalizedPhone]);
        const identity = await client.query("select id from users where neon_auth_user_id = $1 limit 1", [authUser.id]);
        const limits = await client.query(
          `select
             count(*) filter (where auth_user_id = $1)::int as actor_count,
             count(*) filter (where phone = $2)::int as phone_count,
             max(created_at) filter (where auth_user_id = $1) as last_actor_request
           from account_link_requests
           where created_at > now() - interval '1 hour'`,
          [authUser.id, normalizedPhone]
        );
        const limit = limits.rows[0];
        const rateLimited =
          identity.rowCount > 0 ||
          Number(limit.actor_count) >= 3 ||
          Number(limit.phone_count) >= 5 ||
          (limit.last_actor_request && new Date(limit.last_actor_request).getTime() > clock() - 60_000);

        let target = null;
        if (!rateLimited && !identity.rowCount) {
          const matches = await client.query(
            `select id, role, neon_auth_user_id
               from users
              where case
                when length(regexp_replace(phone, '[^0-9]', '', 'g')) = 13
                  and left(regexp_replace(phone, '[^0-9]', '', 'g'), 3) = '977'
                then right(regexp_replace(phone, '[^0-9]', '', 'g'), 10)
                else regexp_replace(phone, '[^0-9]', '', 'g')
              end = $1
              order by created_at asc
              limit 2`,
            [normalizedPhone]
          );
          if (matches.rowCount === 1 &&
              matches.rows[0].role !== "admin" &&
              !matches.rows[0].neon_auth_user_id) {
            target = matches.rows[0];
          }
        }

        if (target) {
          await client.query("update account_link_requests set status = 'revoked' where status = 'pending' and (auth_user_id = $1 or target_user_id = $2)", [authUser.id, target.id]);
        }
        const status = rateLimited ? "rate_limited" : target ? "pending" : "unmatched";
        await client.query(
          `insert into account_link_requests
             (id, auth_user_id, target_user_id, phone, otp_hash, status, expires_at)
           values ($1, $2, $3, $4, $5, $6, now() + interval '5 minutes')`,
          [challengeId, authUser.id, target?.id || null, normalizedPhone, codeHash, status]
        );
        await audit(
          client, authUser.id, target?.id, challengeId,
          rateLimited ? "rate_limited" : target ? "requested" : "request_unmatched",
          rateLimited ? "Request throttled" : target ? "OTP challenge created" : "No eligible legacy profile"
        );
        await client.query("commit");
        return { target, rateLimited };
      } catch (error) {
        await client.query("rollback");
        throw error;
      }
    });

    if (result.target) {
      try {
        await smsSender({
          to: normalizedPhone,
          code,
          purpose: "existing account linking",
          idempotencyKey: challengeId,
          env
        });
      } catch (error) {
        await db.withClient(async client => {
          await client.query("begin");
          try {
            await client.query(
              "update account_link_requests set status = 'revoked' where id = $1 and status = 'pending'",
              [challengeId]
            );
            await audit(client, authUser.id, result.target.id, challengeId, "delivery_failed", error.code || "SMS delivery failed");
            await client.query("commit");
          } catch (auditError) {
            await client.query("rollback");
            throw auditError;
          }
        });
        throw error;
      }
    }

    return {
      ok: true,
      challengeId,
      expiresInSeconds: OTP_TTL_SECONDS,
      message: "If this number matches an eligible existing GoRide account, a verification code has been sent."
    };
  }

  async function verify({ authUser, challengeId, code }) {
    if (!authUser?.id) throw new AccountLinkError(401, "Sign in before linking an existing account.", "AUTH_REQUIRED");
    if (!/^[0-9a-f-]{36}$/i.test(String(challengeId || "")) || !/^\d{6}$/.test(String(code || ""))) {
      throw new AccountLinkError(400, "The code is invalid or has expired. Request a new code.", "INVALID_CHALLENGE");
    }
    const secret = otpSecret();
    const result = await db.withClient(async client => {
      await client.query("begin");
      try {
        const found = await client.query(
          "select * from account_link_requests where id = $1 and auth_user_id = $2 for update",
          [challengeId, authUser.id]
        );
        if (!found.rowCount) {
          await audit(client, authUser.id, null, null, "verification_rejected", "Challenge not found");
          await client.query("commit");
          return { error: true };
        }
        const challenge = found.rows[0];
        if (challenge.status !== "pending" || !challenge.target_user_id) {
          await audit(client, authUser.id, challenge.target_user_id, challenge.id, "verification_rejected", "Challenge not eligible");
          await client.query("commit");
          return { error: true };
        }
        if (new Date(challenge.expires_at).getTime() <= clock()) {
          await client.query("update account_link_requests set status = 'expired' where id = $1", [challenge.id]);
          await audit(client, authUser.id, challenge.target_user_id, challenge.id, "expired", "OTP expired");
          await client.query("commit");
          return { error: true };
        }
        if (challenge.attempts >= MAX_ATTEMPTS) {
          await client.query("update account_link_requests set status = 'revoked' where id = $1", [challenge.id]);
          await audit(client, authUser.id, challenge.target_user_id, challenge.id, "verification_rejected", "Attempt limit reached");
          await client.query("commit");
          return { error: true };
        }

        const expected = digestOtp({
          secret, authUserId: authUser.id, challengeId: challenge.id, phone: challenge.phone, code
        });
        if (!safeEqualHex(challenge.otp_hash, expected)) {
          await client.query(
            `update account_link_requests
                set attempts = attempts + 1,
                    status = case when attempts + 1 >= $2 then 'revoked' else status end
              where id = $1`,
            [challenge.id, MAX_ATTEMPTS]
          );
          await audit(client, authUser.id, challenge.target_user_id, challenge.id, "invalid_code", "Incorrect OTP");
          await client.query("commit");
          return { error: true };
        }

        const target = await client.query(
          "select id, name, phone, role, neon_auth_user_id from users where id = $1 for update",
          [challenge.target_user_id]
        );
        if (!target.rowCount || target.rows[0].role === "admin" || target.rows[0].neon_auth_user_id) {
          await client.query("update account_link_requests set status = 'revoked' where id = $1", [challenge.id]);
          await audit(client, authUser.id, challenge.target_user_id, challenge.id, "verification_rejected", "Profile is no longer eligible");
          await client.query("commit");
          return { error: true };
        }

        const alreadyLinked = await client.query(
          "select id from users where neon_auth_user_id = $1 and id <> $2 limit 1",
          [authUser.id, challenge.target_user_id]
        );
        if (alreadyLinked.rowCount) {
          await client.query("update account_link_requests set status = 'revoked' where id = $1", [challenge.id]);
          await audit(client, authUser.id, challenge.target_user_id, challenge.id, "verification_rejected", "Auth identity already linked");
          await client.query("commit");
          return { error: true };
        }

        const email = String(authUser.email || "").trim().toLowerCase();
        const linked = await client.query(
          `update users u
              set neon_auth_user_id = $2,
                  email = case
                    when $3::boolean and nullif($4, '') is not null
                      and not exists (
                        select 1 from users other
                         where other.id <> u.id and lower(other.email) = $4
                      )
                    then $4 else u.email end
            where u.id = $1 and u.neon_auth_user_id is null
            returning u.name, u.phone, u.role`,
          [challenge.target_user_id, authUser.id, authUser.emailVerified === true, email]
        );
        if (!linked.rowCount) {
          await client.query("update account_link_requests set status = 'revoked' where id = $1", [challenge.id]);
          await audit(client, authUser.id, challenge.target_user_id, challenge.id, "verification_rejected", "Profile link conflict");
          await client.query("commit");
          return { error: true };
        }

        await client.query(
          "update account_link_requests set status = 'consumed', consumed_at = now() where id = $1",
          [challenge.id]
        );
        await audit(client, authUser.id, challenge.target_user_id, challenge.id, "linked", "Phone ownership verified and profile linked");
        await client.query("commit");
        return { user: linked.rows[0] };
      } catch (error) {
        await client.query("rollback");
        throw error;
      }
    });

    if (result.error) {
      throw new AccountLinkError(400, "The code is invalid or has expired, or this profile can no longer be linked. Request a new code.", "LINK_VERIFICATION_FAILED");
    }
    return { ok: true, user: result.user };
  }

  async function emailTarget(authUser) {
    if (!authUser?.id || authUser.emailVerified !== true || !authUser.email?.trim()) return null;
    const email = authUser.email.trim().toLowerCase();
    const match = await db.query(
      `select id from users
        where lower(email) = $1 and role in ('passenger', 'driver') and neon_auth_user_id is null
          and not exists (select 1 from users where neon_auth_user_id = $2)
        limit 2`,
      [email, authUser.id]
    );
    return match.rowCount === 1 ? match.rows[0].id : null;
  }

  async function attachVerifiedEmail(authUser, targetId) {
    // Recheck ownership after the provider call. The update and audit are atomic.
    if (!targetId || !authUser?.id || authUser.emailVerified !== true || !authUser.email?.trim()) {
      throw new AccountLinkError(403, "Verify your sign-in email first.", "EMAIL_REQUIRED");
    }
    try {
      const linked = await db.query(
        `with linked as (
           update users set neon_auth_user_id = $1
            where id = $2 and lower(email) = $3 and role in ('passenger', 'driver')
              and neon_auth_user_id is null
              and not exists (select 1 from users where neon_auth_user_id = $1)
            returning id
         )
         insert into account_link_audit (actor_auth_user_id, target_user_id, action, detail)
           select $1, id, 'linked', 'Confirmed original email with a one-time code' from linked`,
        [authUser.id, targetId, authUser.email.trim().toLowerCase()]
      );
      if (linked.rowCount === 1) return;
    } catch (error) {
      if (error.code !== "23505") throw error;
    }
    throw new AccountLinkError(409, "This profile changed. Sign in again.", "EMAIL_LINK_CONFLICT");
  }

  async function linkAdmin({ authUser, allowedAuthUserIds, phone, onLinked }) {
    if (!authUser?.id) throw new AccountLinkError(401, "Sign in before linking the admin account.", "AUTH_REQUIRED");
    if (!allowedAuthUserIds?.has(authUser.id)) {
      await db.query(
        `insert into account_link_audit (actor_auth_user_id, action, detail)
         values ($1, 'admin_link_rejected', 'Auth identity is not allowlisted')`,
        [authUser.id]
      );
      throw new AccountLinkError(403, "This identity is not authorized for administrator linking.", "ADMIN_LINK_NOT_ALLOWED");
    }
    return db.withClient(async client => {
      await client.query("begin");
      let transactionFinished = false;
      try {
        await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", ["goride-admin-bootstrap"]);
        const admins = await client.query(
          "select id, name, phone, neon_auth_user_id from users where role = 'admin' for update"
        );
        let admin = admins.rows.find(row => row.neon_auth_user_id === authUser.id);
        if (!admin && admins.rowCount === 1 && !admins.rows[0].neon_auth_user_id && allowedAuthUserIds.size === 1) {
          admin = admins.rows[0];
        }
        if (!admin) {
          if (admins.rows.some(row => !row.neon_auth_user_id)) {
            throw new AccountLinkError(409, "A legacy admin needs individual operator mapping.", "ADMIN_PROFILE_AMBIGUOUS");
          }
          const contact = String(phone || "").trim();
          const name = String(authUser.name || authUser.email || "").trim().slice(0, 80);
          if (!onLinked || !name || !/^[0-9+() .-]{7,30}$/.test(contact)) {
            throw new AccountLinkError(400, "Enter a valid contact phone for first sign-in.", "ADMIN_CONTACT_REQUIRED");
          }
          await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [contact]);
          const used = await client.query("select 1 from users where phone = $1 or neon_auth_user_id = $2", [contact, authUser.id]);
          if (used.rowCount) throw new AccountLinkError(409, "The contact or identity already has a profile.", "ADMIN_LINK_CONFLICT");
          const inserted = await client.query(
            `insert into users (name, phone, role, password_hash, neon_auth_user_id)
             values ($1, $2, 'admin', $3, $4) returning id, neon_auth_user_id`,
            [name, contact, "neon-auth-only:" + crypto.randomBytes(24).toString("hex"), authUser.id]
          );
          admin = inserted.rows[0];
        }
        const other = await client.query(
          "select id from users where neon_auth_user_id = $1 and id <> $2 limit 1",
          [authUser.id, admin.id]
        );
        if (other.rowCount || (admin.neon_auth_user_id && admin.neon_auth_user_id !== authUser.id)) {
          await audit(client, authUser.id, admin.id, null, "admin_link_rejected", "Identity or admin profile already linked");
          await client.query("commit");
          transactionFinished = true;
          throw new AccountLinkError(409, "This admin profile or sign-in identity is already linked elsewhere.", "ADMIN_LINK_CONFLICT");
        }
        const email = String(authUser.email || "").trim().toLowerCase();
        const updated = await client.query(
          `update users u
              set neon_auth_user_id = $2,
                  email = case
                    when $3::boolean and nullif($4, '') is not null
                      and not exists (
                        select 1 from users other
                         where other.id <> u.id and lower(other.email) = $4
                      )
                    then $4 else u.email end
            where u.id = $1 and (u.neon_auth_user_id is null or u.neon_auth_user_id = $2)
            returning u.id, u.name, u.phone, u.role`,
          [admin.id, authUser.id, authUser.emailVerified === true, email]
        );
        if (!updated.rowCount) throw new AccountLinkError(409, "Admin profile could not be linked.", "ADMIN_LINK_CONFLICT");
        if (onLinked) await onLinked(client, updated.rows[0]);
        await audit(client, authUser.id, admin.id, null, "admin_linked", "Server-allowlisted admin identity linked");
        await client.query("commit");
        transactionFinished = true;
        return { ok: true, user: updated.rows[0] };
      } catch (error) {
        if (!transactionFinished) await client.query("rollback");
        throw error;
      }
    });
  }

  return { request, verify, emailTarget, attachVerifiedEmail, linkAdmin };
}

module.exports = {
  createAccountLinkingService,
  digestOtp,
  safeEqualHex,
  OTP_TTL_SECONDS,
  MAX_ATTEMPTS,
  AccountLinkError
};
