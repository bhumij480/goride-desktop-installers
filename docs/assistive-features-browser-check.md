# Assistive-features browser check (dev only)

Repeatable browser verification for the ten assistive features. Everything here
is **dev verification tooling**: a local stand-in for the managed auth provider
and a row-shaping seed. Neither is used by the app at runtime, and the app's real
auth path, role gating and tests are untouched.

Assumes: Node 20+, Docker, and a checkout with dependencies installed (`npm install`).

## 1. Start a scratch Postgres

```bash
docker rm -f goride-rehearse 2>/dev/null
docker run -d --name goride-rehearse \
  -e POSTGRES_PASSWORD=rehearse -e POSTGRES_DB=postgres \
  -p 55432:5432 postgres:17-alpine
until docker exec goride-rehearse pg_isready -U postgres >/dev/null 2>&1; do sleep 1; done
```

## 2. Create the database with the dev helper

```bash
export DEV_POSTGRES_ADMIN_URL="postgresql://postgres:rehearse@127.0.0.1:55432/postgres"
export DEV_SCRATCH_DB="goride_dev_assistive"
export DEV_SCRATCH_RECREATE=1
node scripts/dev-scratch-db.js          # prints DATABASE_URL / DEV_SEED_DATABASE_URL
export DATABASE_URL="postgresql://postgres:rehearse@127.0.0.1:55432/$DEV_SCRATCH_DB"
export DATABASE_URL_UNPOOLED="$DATABASE_URL"
export DEV_SEED_DATABASE_URL="$DATABASE_URL"
```

## 3. Migrate with the project's own command, then check

```bash
npm run db:migrate        # applies 001..015 and 020_assistive_features
npm run db:check          # "All 16 migrations, ... are present."
npm test                  # project test suite, unchanged
```

## 4. Shape the rows each panel needs

```bash
DEV_SEED_MODE=full node scripts/dev-seed-assistive.js
```

`DEV_SEED_MODE=users` seeds only sign-in profiles (zero operational rows) — use it
for the empty-state pass:

```bash
DEV_SEED_MODE=users node scripts/dev-seed-assistive.js
```

Seeded shape (full mode): one admin, one passenger, two drivers, a searching ride
from Biratnagar Airport with one eligible nearby driver, four completed trips in
the last week (earnings + demand), an in-progress ride whose driver feed is stale
and off-route (safety), and a cancellation burst plus declines above 60% for the
second driver (fraud).

## 5. Boot the auth stand-in and the app

Use a disposable authenticator key for this check. In the app terminal set `LOCAL_ADMIN_TOTP_JSON` to a JSON object mapping `dev-admin-0001` to that key as described in the README. Start the two servers in separate terminals.

```bash
DEV_AUTH_PORT=5599 node scripts/dev-auth-stub.js
```

```bash
APP_PORT=3311 HOST=127.0.0.1 \
NEON_AUTH_BASE_URL="http://127.0.0.1:5599" \
NEON_AUTH_COOKIE_SECRET="dev-verification-cookie-secret-000000000" \
NODE_ENV=test GORIDE_ADMIN_AUTH_USER_IDS=dev-admin-0001 \
GORIDE_ADMIN_TOTP_SECRETS="$LOCAL_ADMIN_TOTP_JSON" \
DATABASE_URL="$DATABASE_URL" DATABASE_URL_UNPOOLED="$DATABASE_URL" \
node server.js
```

Do **not** set `GORIDE_LOCAL_LLM_URL`: the booking and support assistants must
answer from rules / local retrieval, which is what the disabled-by-default
behaviour verifies. No environment values are written to `.env`.

## 6. Sign in and walk the surfaces

| Role | How to sign in | Surfaces |
| --- | --- | --- |
| Passenger | `http://127.0.0.1:3311/auth.html` → `passenger@goride.test`, any 8+ char password | booking assistant, pickup suggestions, ETA, help widget |
| Driver | same page → `driver@goride.test` | earnings coach panel, document checker in the application dialog |
| Admin | `http://127.0.0.1:3311/admin` → `admin@goride.test`, any local test password and a current authenticator code | driver matching, demand forecast, risk & safety |

Admin matching: ride ID `DEV-RIDE-MATCH`. Safety scan: ride ID `DEV-RIDE-SAFETY`
(then reload the Risk & safety tab to see the stored events).

## 7. Empty-state pass

Create a second database and migrate it, seed users only, and boot on another port:

```bash
DEV_SCRATCH_DB="goride_dev_assistive_empty" DEV_SCRATCH_RECREATE=1 node scripts/dev-scratch-db.js
export EMPTY_URL="postgresql://postgres:rehearse@127.0.0.1:55432/$DEV_SCRATCH_DB"
DATABASE_URL="$EMPTY_URL" DATABASE_URL_UNPOOLED="$EMPTY_URL" npm run db:migrate
DEV_SEED_DATABASE_URL="$EMPTY_URL" DEV_SEED_MODE=users node scripts/dev-seed-assistive.js
```

Start the same app with `APP_PORT=3312` and `DATABASE_URL="$EMPTY_URL"`, then
sign in and confirm: earnings "No completed trips yet", demand "No rides in the
last 7 days", safety "No safety events", fraud "No fraud signals", matching
"No ride selected", and unknown ride IDs answer "Ride not found." instead of 500.

## 8. Tear down

```bash
docker rm -f goride-rehearse
unset DATABASE_URL DATABASE_URL_UNPOOLED DEV_SEED_DATABASE_URL DEV_POSTGRES_ADMIN_URL DEV_SCRATCH_DB
```

The scripts refuse to run with `NODE_ENV=production`, without their required
environment variables, or against a non-loopback database host.
