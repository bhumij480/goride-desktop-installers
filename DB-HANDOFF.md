# GoRide database integration handoff

This document describes the integration branch `integration/neon-database`. It is based on `feature/goride-smart-upgrade` and incorporates the PostgreSQL/Neon backend from `feat/neon-realtime`.

## Branch safety

- Integration branch: `integration/neon-database`
- UI/feature base: `feature/goride-smart-upgrade`
- Database source: `feat/neon-realtime`
- This branch (including Phase 2 account linking) was merged into `main` through PR #12.
- The existing feature branch has not been overwritten.

## Environment

Required server-side variables:

- `DATABASE_URL`: PostgreSQL pooled connection string.
- `NEON_AUTH_BASE_URL`: Neon Auth base URL for the same Neon project/branch.
- `NEON_AUTH_COOKIE_SECRET`: random secret of at least 32 characters.

Recommended/optional:

- `DATABASE_URL_UNPOOLED`: direct connection for migrations.
- `APP_PORT=3000`.
- `HOST=0.0.0.0` for local-network testing.
- `PG_POOL_MAX=5`.
- `GORIDE_ADMIN_AUTH_USER_IDS`: verified staff IDs. Configure per-person `GORIDE_ADMIN_TOTP_SECRETS` and the public `GORIDE_PUBLIC_ORIGIN` as documented in README.md.
- `SEED_ADMIN=false` by default. Set to true only for a controlled initial admin setup, together with `ADMIN_NAME`, `ADMIN_PHONE` and a strong `ADMIN_PASSWORD` of at least 12 characters.
- `NEON_REALTIME_URL` and `NEON_REALTIME_SECRET` are optional server-side Realtime demo configuration. Never expose the secret in browser code.
- `GORIDE_OTP_SECRET` is required for phone-OTP account linking; keep it server-side and separate from the Neon Auth cookie secret.
- `SMS_PROVIDER=mock` requires explicit test or development mode. Configure a real SMS provider token only in the deployment environment when live delivery is explicitly enabled.

Copy `.env.example` to `.env` locally. Never commit `.env` or paste credentials into chat or source files.

## Database migrations

- `db/schema.sql` creates the baseline tables idempotently.
- `db/migrations/001` through `014` run in filename order and are tracked with checksums.
- Migrations 001–011 come from the database branch.
- Migration 012 adds short-lived phone-OTP account-link challenges and an audit trail.
- Migration 013 adds GoRide feature-branch data: subscription selections, pickup coordinates, optional nighttime driver preference, ride chat and ratings.
- Migration 014 validates the new coordinate and rating constraints.
- `db/check.js` verifies all 14 migrations, account-linking tables/indexes and the required database integrity objects.

Commands:

```bash
npm install
npm run db:check
npm test
npm run db:smoke
npm start
```

`db:check` exits non-zero when a migration is still pending afterwards or a required auth/ride-integrity object is missing, so it doubles as a CI smoke test.

The server runs pending migrations during startup. Use a disposable database or a separate Neon branch for development and testing.

## Migration rule

- `db/schema.sql` is the idempotent baseline and runs on every boot.
- Never change an existing table or index in `schema.sql`: a database already in use keeps
  its old shape, so the change would land only on fresh installs.
- Changes to existing objects go in ordered `db/migrations/NNN_description.sql` files.
- Migrations run once in filename order inside a transaction under a Postgres advisory lock,
  and are recorded with checksums in `schema_migrations`.
- A new table or index nothing depends on may live in either place; a column, constraint,
  enum value, rename or backfill goes in a migration only.
- Destructive migrations stay a manual decision: take a Neon branch or snapshot first.
- The shared database-upgrades work reserves migrations 002–006. This line adds 007 for Neon
  Auth identity linking, per-driver ride declines and the one-active-ride guard, and 008 for
  the Realtime demo table, 009 for the verified email field, and 010 to validate all staged
  integrity constraints after the data audit. 011 synchronizes relational references and ride
  events, 012 adds account linking, 013 adds feature fields and 014 validates their constraints.
- Migration 007 adds a unique partial index allowing only one accepted ride per driver. It
  stops if duplicate accepted rides already exist; resolve those explicitly before rollout.
- Apply migrations strictly in filename order. Do not skip 002–006 before 007.
- `npm run db:check` verifies the complete migration list, checksums, required indexes, auth
  columns, that no staged constraints remain unvalidated, that new rows populate relational user references, and that ride status transitions are recorded. `npm run db:smoke` exercises
  duplicate active rides, negative fares, and duplicate declines inside a rolled-back test.

## Production database status — 5 Dec 2026

- A manual Neon snapshot named `goride-production-before-db-upgrade-2026-12-05` was taken
  before the upgrade.
- Production has migrations 001–011 recorded with SHA-256 checksums.
- All staged integrity constraints are validated; the pre-upgrade data audit found no
  negative fares/settlements or invalid driver coordinates/roles.
- Migration 011 keeps `passenger_id`, `driver_id`, driver `user_id` references and `accepted_at`
  synchronized for new writes. It also records every new ride and status transition in
  `ride_events`. A production smoke test exercised these triggers and rolled back all test rows.
- Existing production data was preserved: 2 users, 0 rides, 0 driver applications, and 5
  existing Realtime demo events. Migration 008 was safely recorded without recreating or
  deleting the pre-existing Realtime table/events.
- Existing admin and passenger profiles remain unlinked to Neon Auth (`email` and
  `neon_auth_user_id` are NULL). Identity linking is a separate controlled operation.
- The API now stores an email only when Neon Auth reports `emailVerified === true`, and it
  avoids claiming an email already associated with another GoRide profile.
- No GitHub branch was merged and no application deployment was performed as part of that upgrade.
- This record covers 001–011 only. It does not confirm that 012–014 have been applied to production.

## Authentication boundary

- Neon Auth email/password is the login provider. The API resolves the signed HttpOnly
  same-origin cookie to a Neon Auth user ID and then maps that ID to a GoRide profile.
- New profiles may be Passenger or Driver applicant only. Admin is never a browser-selectable role.
- Typing a phone number alone does not claim an existing account. Passenger and driver profiles
  are linked only after phone-OTP verification (see Phase 2 below).
- Admin access requires a verified, allowlisted Neon identity and a session-bound MFA grant.
  Migration 029 adds these grants and shared authentication counters.
- The old phone/password API routes return HTTP 410. The legacy `sessions` table is retained
  for historical compatibility but is no longer the API authentication source.

## Ride and location integrity

- Ride acceptance uses a conditional update and maps unique-index conflicts to HTTP 409.
- A driver's decline is stored in `ride_declines`; it does not change the ride's global status.
- Completion and cancellation use conditional updates and explicit role/owner checks.
- Only approved drivers may publish coordinates, and coordinate ranges are validated.
- Passengers see only online, approved drivers or drivers on an accepted ride. API location
  responses do not expose phone numbers.

## What is connected

- Neon Auth email/password sign-in and sign-up through a same-origin server proxy.
- Server-resolved user identity and server-side passenger/driver/admin role checks.
- PostgreSQL-backed driver applications and review history.
- PostgreSQL-backed ride requests, assignment, completion and driver availability.
- Database-backed driver subscription-plan selections.
- Ride chat and passenger ratings persisted with the ride record.
- Driver GPS updates shared through authenticated API endpoints.
- Passenger/driver map UI and automatic pickup-area suggestions using current database demand and available driver locations.
- Optional nighttime female-driver preference stored with the ride request.

## Important limitations

- Subscription plans are stored as selections only. No payment gateway, payment verification or expiry enforcement is implemented.
- Driver suggestions are based on current database requests and locations; they are not Gemini-generated forecasts.
- The app is still a prototype and has not completed a full live Neon deployment test from this branch.
- Real production operations require HTTPS, email verification/SMTP configuration, rate limiting, backups, monitoring, account recovery, privacy review and independent security testing.
- Use fictional test information only until those controls are in place.

## Rollout requirements

Before public launch, verify email ownership, configure custom SMTP and trusted domains,
deploy behind HTTPS, add rate limiting/monitoring/backups, and establish secure admin
recovery procedures. Test email delivery and recovery with an approved test mailbox. Use a disposable local database or Neon
child branch for testing.

## Team workflow

- Each developer uses their own Neon branch (Neon → Branches) so demo data doesn't collide.
- Never commit `.env`; share variable *names* via `.env.example`.
- After pulling: `npm run db:migrate`, then `npm run db:seed` if you need demo rows.

## Phase 2 — legacy account linking

The customer sign-in page uses Neon Auth email codes. Only a verified identity matching one unlinked passenger or driver email can start recovery. A profile with no email requires a separate identity check. Contact numbers are not verified by email.

- `POST /api/auth/link/email/request` sends a code to the signed-in email, limited to one request per minute per identity.
- `POST /api/auth/link/email/verify` checks the code with Neon Auth, validates the returned identity and email, then updates the original profile and records its audit entry atomically. GoRide allows five attempts per identity in five minutes.

Migration 012 adds an audit trail and short-lived challenges for the legacy phone API. The customer page no longer calls the SMS endpoints.

- `POST /api/auth/link/request` — a signed-in, not-yet-linked Neon Auth identity requests a code for a legacy Nepali mobile number.
- `POST /api/auth/link/verify` — verifies the one-time code and transactionally attaches the Auth identity to the existing passenger or driver profile.
- `POST /api/auth/link/admin` — requires an active staff session with completed MFA and confirms the individual profile link. Admin phone numbers are not eligible for OTP self-linking.

Phone codes are HMAC-digested (never stored in plaintext), expire after five minutes, allow at most five attempts, and are throttled to three requests per identity/hour, five requests per phone/hour, and one request per identity/minute. A code is consumed exactly once. Requests for unmatched/ineligible profiles receive the same generic response. No mode returns an OTP to the client. Production must use a real provider or keep SMS disabled.

Never put `GORIDE_OTP_SECRET`, `KUSHA_SMS_API_TOKEN` or other SMS provider tokens, or `NEON_AUTH_COOKIE_SECRET` in source control. Set them as server-side environment secrets. Do not send live SMS during automated tests.

## Integrated migration order

The shared migration history is intentionally linear: 001–011 (database/auth/ride integrity), 012 (Phase 2 account linking), 013 (feature-branch fields), and 014 (validation of feature constraints). Do not reuse a migration number or edit an already-applied migration; add a new numbered migration instead.

## Schema additions 016–019 — 6 Dec 2026

Four migrations were added after the production upgrade record above. **None of them has
been applied to production.**

- `016_ride_status_transitions.sql` — a `rides_status_transition_guard` trigger that
  rejects out-of-order status changes (`completed → in_progress`, `searching → completed`).
  Rewriting the same status stays allowed, so the existing conditional updates are unaffected.
- `017_subscription_periods.sql` — `subscription_started_at`, `subscription_expires_at` and
  `subscription_status` on `driver_applications`, with a backfill from the stored plan. The
  free demo plan has no expiry. `lib/subscriptions.js` reports an expired period as inactive;
  no payment gateway is connected.
- `018_payment_attempts.sql` — payment-attempt ledger with a non-negative amount check, a
  status enum and a unique idempotency key. Schema only; no provider integration.
- `019_admin_action_log.sql` — append-only `admin_action_log` with an `UPDATE`/`DELETE` guard
  trigger. `PATCH /api/applications/:id` and `POST /api/auth/link/admin` write to it.

### What was verified locally (not in production)

Against a disposable Postgres 17 container, with no production credentials:

- `npm run db:rehearse` — a fresh database and an upgraded `001–011 → 012–019` database both
  pass `db:check` and `db:smoke` and end up structurally identical (130 columns, 54 indexes,
  69 constraints, 12 triggers).
- `npm run db:smoke` also proves: rejected out-of-order transitions leave `ride_events`
  untouched, the one-active-ride guard covers `arrived`/`in_progress`, a start without an
  arrival is refused, a negative payment amount and a duplicate idempotency key are refused,
  a subscription period ending before it starts is refused, and the admin audit log rejects
  `UPDATE`/`DELETE`.
- Dropping the transition trigger or the audit trigger makes `db:smoke` fail, so both guards
  are load-bearing rather than decorative.
- `npm run db:drift` exits 0 on a clean database and 1 after a recorded checksum is tampered
  with. `GET /api/health` reports `migrations: {applied: 19, total: 19, pending: [], drift: []}`
  plus pool counters. `npm run db:audit` runs read-only and reports linking readiness.
- `npm test` is 52/52, including `test/subscription-expiry.test.js`.

### Still unverified

- Production remains at `001–011` as far as this record knows. `012–015` and `016–019` are
  unapplied there; the rollout steps are in `docs/db-rollout-012-015.md`.
- The admin-action logging added to the review and admin-link routes has not been exercised
  over HTTP against a real admin session; only the table, the trigger and the route code
  were checked.
- The restore drill in `docs/db-restore-drill.md` was rehearsed on the local container, not
  against a Neon snapshot.
