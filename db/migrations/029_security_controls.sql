-- An elevation belongs to one Neon login. Keep revoked grants through expiry
-- so concurrent requests cannot reuse a previously accepted TOTP step.
create table admin_grants (
  token_hash text primary key,
  user_id uuid not null references users(id) on delete cascade,
  auth_user_id text not null,
  auth_session_id text not null,
  factor_step bigint not null,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  unique (auth_user_id, factor_step)
);
create index admin_grants_expiry on admin_grants(expires_at);
create index admin_grants_session on admin_grants(auth_user_id, auth_session_id);

create table auth_rate_limits (
  key_hash text primary key,
  attempts integer not null,
  expires_at timestamptz not null
);
create index auth_rate_limits_expiry on auth_rate_limits(expires_at);
revoke all on admin_grants, auth_rate_limits from public;
