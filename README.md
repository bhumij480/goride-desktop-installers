# GoRide

GoRide is a ride-booking web application prototype for passengers, drivers and administrators. This branch connects the application to PostgreSQL and Neon Auth while retaining the existing GoRide interface and feature work.

## Current application features

- Passenger, driver and admin views with role checks enforced by the server.
- Google, email/password and one-time email code sign-in through Neon Auth.
- Shared PostgreSQL records for users, driver applications, ride requests, ride status and driver availability.
- Driver application review and status history.
- Vehicle-based subscription selections:
  - Bike and Auto / E-rickshaw: NPR 40 daily, NPR 250 weekly, NPR 900 monthly.
  - Car: NPR 100 daily, NPR 2,000 monthly, NPR 20,000 yearly.
  - Free demo option.
- Live driver GPS sharing through the authenticated API and Leaflet map.
- Ride chat stored with the ride record and available to its assigned passenger and driver.
- Passenger ride ratings stored in PostgreSQL.
- Automatic driver-area suggestions based on open ride requests and available driver locations.
- Optional nighttime female-driver preference stored with the ride request. It is a preference only; matching must still use verified and available drivers.

## Run locally

Requirements: Node.js 20.12 or newer and a PostgreSQL database.

1. Clone this branch:
   ```bash
   git clone -b integration/neon-database https://github.com/Daksha-tech/GoRide.git
   cd GoRide
   ```
2. Install dependencies:
   ```bash
   npm install
   ```
3. Copy the environment template:
   ```bash
   cp .env.example .env
   ```
4. Fill the required server-side values in `.env` (see the database and authentication setup below).
5. Start GoRide:
   ```bash
   npm start
   ```
6. Open `http://localhost:3000`.

The server binds to `0.0.0.0` by default so another device on the same local network can reach it. Browser GPS access generally requires HTTPS or localhost; a plain HTTP LAN address may not be treated as a secure context.

## Database and authentication setup

Create or select a PostgreSQL database (Neon is supported). In `.env`, configure:

- `DATABASE_URL`: pooled PostgreSQL connection string.
- `DATABASE_URL_UNPOOLED`: direct connection string for migrations, if provided by your database host.
- `NEON_AUTH_BASE_URL`: Neon Auth URL configured for the same Neon project/branch.
- `NEON_AUTH_COOKIE_SECRET`: random secret of at least 32 characters. Generate locally; never commit it.
- `GORIDE_ADMIN_AUTH_USER_IDS`: comma-separated Neon Auth user IDs explicitly authorized for the GoRide admin portal. Never allowlist an email address or a user-controlled value.

### Sign-in and account recovery

Returning passengers and drivers should use the email from their original account. They can continue with Google, enter their password, or choose **Email me a code**. **Forgot password?** sends a separate code for setting a new password. GoRide resolves the profile from the signed Neon session after each method. A matching email in the browser never grants profile access.

For a previously unlinked profile with a matching verified email, choose **Send email code**. Enter the six-digit code in **Link your GoRide account** to keep the original profile, trips and role. The server uses the signed-in email and checks the identity returned by Neon Auth. Existing linked users can sign in directly with their original identity.

New users add a contact number after verifying their email. The number remains unverified. A phone-only profile requires a separate identity check by support before recovery. Never transfer its trips or driver status on the basis of a newly supplied email or contact number.

In Neon Auth, enable Google and email OTP on the same branch as the database. Register the exact public origin as a trusted domain. Google returns to the Neon Auth provider callback, then Neon redirects to `/api/auth/google/callback` on the trusted GoRide origin. The server exchanges the verifier and sends the browser back to `/auth.html` without the verifier. Use dedicated Google OAuth credentials and a custom mail provider before public launch, following the [Neon production checklist](https://neon.com/docs/auth/production-checklist).

### Security settings and administrator setup

1. Apply migration `029_security_controls` with `npm run db:migrate` and verify it with `npm run db:check`. The app database role needs read and write access to `admin_grants` and `auth_rate_limits`. Keep both tables private.
2. In production set `NODE_ENV=production` and `GORIDE_PUBLIC_ORIGIN` to the public HTTPS origin, for example `https://ride.example.com`. If unset, production on Vercel uses `VERCEL_PROJECT_PRODUCTION_URL` and falls back to `VERCEL_URL`. Previews default to their own `VERCEL_URL`. The proxy must preserve the public Host header. Writes require the exact Origin, or a matching Referer if Origin is absent.
3. Create a separate verified Neon Auth account per staff member. Put the immutable IDs in `GORIDE_ADMIN_AUTH_USER_IDS`. Use dedicated staff identities without passenger or driver profiles.
4. In your deployment secret manager set `GORIDE_ADMIN_TOTP_SECRETS` to a JSON object mapping each allowed ID to its own random 20-byte secret encoded as 32 uppercase Base32 characters. Enroll each staff member privately in an authenticator app with the matching secret (SHA-1, six digits, 30 seconds). Never commit these secrets or send the whole mapping to a client. Missing, malformed or shared keys deny access.
5. Open `/admin` and enter the verified email, password, current code and a unique contact phone on first sign-in. A single unlinked legacy admin can be assigned automatically only when there is exactly one allowed identity and one admin profile. Resolve ambiguous legacy assignments with a trusted operator before enabling additional staff.
6. Remove the retired shared admin name, number, password and session secret from deployment settings. The old cookie cannot authorize a request. Each new grant is valid for up to eight hours within one Neon session. Both logout routes revoke it server-side. To remove staff access, remove their ID and key and refresh all instances. Revoke their Neon sessions and outstanding database grants before re-enabling the identity.

Authentication counters are shared in Postgres. Admin verification permits eight requests per 15 minutes per client address and per staff ID. Other authentication routes allow 20 requests per minute per address, excluding sign-out. By default the app uses the socket peer. Behind a reverse proxy set `GORIDE_TRUSTED_PROXIES` to the comma-separated addresses of trusted hops only, and configure them to replace or append the verified client address to X-Forwarded-For. Otherwise clients behind a proxy may share a limit.

Customer sign-in and email recovery do not require an SMS provider. The legacy phone API defaults to disabled. Set `SMS_PROVIDER=kusha` with its server-side token only if that API is needed. Mock mode requires explicit `NODE_ENV=test` or `development` and never exposes the code in an API response.

For the end-to-end checks run `npm run e2e:admin-audit` against a **freshly migrated, disposable loopback database**. It creates fixture data and runs three local app processes with a test identity provider.

Then run:

```bash
npm run db:check
npm start
```

The server runs the baseline schema and pending migrations during startup. Migration 012 adds the existing GoRide feature fields for subscription selections, pickup coordinates, chat, ratings and the optional driver preference.

New users can create Passenger or Driver accounts through `/auth.html`. Admin is not a public signup role. Admin access must be configured by the project owner through a controlled server-side process.

## Important limitations

- Subscription selection is stored, but no payment gateway, payment verification or subscription-expiry enforcement is connected.
- Driver suggestions are based on live database records available to the app; they are not Gemini-generated city-wide forecasts.
- Public map tiles and GPS/geocoding services have usage limits and are not guaranteed production infrastructure.
- The application does not yet provide production-grade dispatch, push notifications, emergency response, route navigation, refunds or verified driver payouts.
- Do not use real identity, licence, financial or passenger data until the deployment has completed a security and privacy review.
- Use HTTPS for any deployment accessible outside localhost.

## Development checks

```bash
npm test
npm run db:check
npm run db:smoke
```

Use a disposable development database or a separate Neon branch for tests. Never commit `.env`, database URLs, Neon Auth secrets or other credentials.


### Optional driver demand insights
The driver demand-insights panel is available only to signed-in driver accounts. To enable it, configure `GEMINI_API_KEY` and a long random `GORIDE_INSIGHTS_ACCESS_TOKEN` as server-side deployment secrets. The driver supplies the private access token in the panel; it is never stored in the repository. Requests contain only up to 10 area labels and aggregate request/driver counts (0–500), not names, phone numbers, exact coordinates, or ride chat. Leave either secret unset to keep this optional feature disabled.
