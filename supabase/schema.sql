-- =====================================================================
-- Rajiv Madan CPA - consultation booking schema
-- Run once in Supabase: Dashboard > SQL Editor > New query > paste > Run
-- The backend talks to these tables with the service_role key, which
-- bypasses RLS. RLS is enabled with no policies so the public anon key
-- can never read or write them.
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------- Settings (single row) ----------
create table if not exists public.settings (
  id                 smallint primary key default 1 check (id = 1),
  timezone           text    not null default 'America/Toronto',
  slot_minutes       int     not null default 30  check (slot_minutes between 10 and 240),
  price_cents        int     not null default 25000 check (price_cents >= 0),
  currency           text    not null default 'CAD',
  free_minutes       int     not null default 10  check (free_minutes >= 0),
  hold_minutes       int     not null default 10  check (hold_minutes between 2 and 60),
  min_notice_minutes int     not null default 120 check (min_notice_minutes >= 0),
  horizon_days       int     not null default 60  check (horizon_days between 1 and 365),
  updated_at         timestamptz not null default now()
);
insert into public.settings (id) values (1) on conflict (id) do nothing;

-- ---------- Weekly working hours (business timezone) ----------
-- weekday: ISO 1 = Monday ... 7 = Sunday. Several rows per day = several windows.
create table if not exists public.weekly_hours (
  id         bigserial primary key,
  weekday    smallint not null check (weekday between 1 and 7),
  start_time time     not null,
  end_time   time     not null,
  check (end_time > start_time)
);
insert into public.weekly_hours (weekday, start_time, end_time)
select d, '10:00', '17:00' from generate_series(1, 5) as d
where not exists (select 1 from public.weekly_hours);

-- ---------- Date-specific availability set by the admin ----------
-- kind = 'open' : on this date I am free only between start_time and end_time
--                 (replaces the weekly hours for that date; several rows allowed)
-- kind = 'busy' : I am busy between start_time and end_time (shown as Busy)
-- kind = 'off'  : the whole date is unavailable (times are null)
create table if not exists public.availability_blocks (
  id         uuid primary key default gen_random_uuid(),
  date       date not null,
  kind       text not null check (kind in ('open', 'busy', 'off')),
  start_time time,
  end_time   time,
  note       text,
  created_at timestamptz not null default now(),
  check (
    (kind = 'off' and start_time is null and end_time is null)
    or (kind <> 'off' and start_time is not null and end_time is not null and end_time > start_time)
  )
);
create index if not exists availability_blocks_date_idx on public.availability_blocks (date);

-- ---------- Bookings (holds + confirmed consultations) ----------
create table if not exists public.bookings (
  id                uuid primary key default gen_random_uuid(),
  hold_token        uuid not null unique default gen_random_uuid(),
  start_at          timestamptz not null,
  end_at            timestamptz not null,
  status            text not null default 'held'
                    check (status in ('held', 'confirmed', 'cancelled', 'expired')),
  expires_at        timestamptz,
  first_name        text,
  last_name         text,
  email             text,
  phone             text,
  meeting_type      text,
  notes             text,
  subscribe         boolean not null default false,
  billing           jsonb,
  amount_cents      int  not null,
  currency          text not null,
  payment_provider  text,
  payment_intent_id text,
  paid_at           timestamptz,
  refunded          boolean not null default false,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  check (end_at > start_at)
);
create index if not exists bookings_start_idx on public.bookings (start_at);
create index if not exists bookings_pi_idx on public.bookings (payment_intent_id);

-- THE SLOT LOCK: two held/confirmed bookings can never overlap in time.
-- Postgres enforces this even when two customers click "Next" at the same instant.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'bookings_no_overlap') then
    alter table public.bookings
      add constraint bookings_no_overlap
      exclude using gist (tstzrange(start_at, end_at, '[)') with &&)
      where (status in ('held', 'confirmed'));
  end if;
end $$;

-- Atomically: expire stale holds on this time range, then try to place a new hold.
-- Returns the new booking row, or no rows if the slot is already taken.
create or replace function public.hold_slot(
  p_start    timestamptz,
  p_end      timestamptz,
  p_expires  timestamptz,
  p_amount   int,
  p_currency text
) returns setof public.bookings
language plpgsql
as $$
begin
  update public.bookings
     set status = 'expired', updated_at = now()
   where status = 'held'
     and expires_at < now()
     and tstzrange(start_at, end_at, '[)') && tstzrange(p_start, p_end, '[)');

  return query
    insert into public.bookings (start_at, end_at, status, expires_at, amount_cents, currency)
    values (p_start, p_end, 'held', p_expires, p_amount, p_currency)
    returning *;
exception
  when exclusion_violation or unique_violation then
    return;
end;
$$;

-- ---------- Lock everything down from the public API ----------
alter table public.settings            enable row level security;
alter table public.weekly_hours        enable row level security;
alter table public.availability_blocks enable row level security;
alter table public.bookings            enable row level security;

revoke execute on function public.hold_slot(timestamptz, timestamptz, timestamptz, int, text) from public, anon, authenticated;
grant  execute on function public.hold_slot(timestamptz, timestamptz, timestamptz, int, text) to service_role;
