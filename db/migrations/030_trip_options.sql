-- Keep short-lived pickup and sharing data separate from ride history and
-- staff exports. Existing bookings need no backfill or PIN.
create table trip_options (
  ride_id text primary key references rides(id) on delete cascade,
  pickup_pin text check (pickup_pin ~ '^[0-9]{4}$'),
  pin_failures smallint not null default 0 check (pin_failures between 0 and 5),
  quiet_ride boolean not null default false,
  chat_only boolean not null default false,
  share_hash text unique,
  share_expires_at timestamptz,
  check ((share_hash is null) = (share_expires_at is null))
);
revoke all on trip_options from public;

create function guard_trip_options() returns trigger
language plpgsql set search_path = pg_catalog, public as $$
begin
  if new.status = 'in_progress' and exists (
    select 1 from trip_options where ride_id = new.id and pickup_pin is not null
  ) then
    raise exception 'Verify the pickup PIN before starting this ride' using errcode = 'check_violation';
  end if;
  if new.status in ('completed', 'cancelled') then
    delete from trip_options where ride_id = new.id
      and (share_expires_at is null or share_expires_at <= now());
    -- A contact can see the final outcome for up to ten minutes.
    update trip_options set pickup_pin = null, pin_failures = 0, quiet_ride = false,
      chat_only = false, share_expires_at = least(share_expires_at, now() + interval '10 minutes')
      where ride_id = new.id;
  end if;
  return new;
end;
$$;

create trigger rides_trip_options_guard before update of status on rides
  for each row when (old.status is distinct from new.status)
  execute function guard_trip_options();
