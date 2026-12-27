-- WCCM MLO Professional Membership — Durable Postgres Ledger (Zero extra cost on existing Supabase)
-- Strict service-role only (RLS enabled with no public/anon/authenticated policies).
-- Consent evidence table is immutable via BEFORE UPDATE OR DELETE trigger.

create table if not exists public.wccm_mlo_members (
  subject text primary key,
  customer text unique not null,
  consent_states text not null,
  eligibility_until bigint not null,
  approval_ref text not null,
  terms text not null,
  consent_at bigint not null,
  consent_ref text not null,
  price text not null,
  monthly_cents integer not null check (monthly_cents in (12900, 17900, 22900)),
  attempt text unique,
  started bigint,
  expires bigint,
  reserved_consent text,
  subscription text unique,
  status text,
  cancel_at bigint,
  version integer not null default 0
);

create table if not exists public.wccm_mlo_approved_states (
  subject text not null references public.wccm_mlo_members(subject) on delete restrict,
  state text not null check (state in ('CA', 'FL', 'TX')),
  mlo_ref text not null,
  entity_ref text not null,
  reviewed_at bigint not null,
  valid_until bigint not null,
  primary key (subject, state)
);

create table if not exists public.wccm_mlo_receipts (
  event text primary key,
  received bigint not null
);

create table if not exists public.wccm_mlo_reviews (
  event text primary key,
  subject text not null,
  reason text not null
);

create table if not exists public.wccm_mlo_consent_records (
  consent_ref text primary key,
  subject text not null references public.wccm_mlo_members(subject) on delete restrict,
  approved_states text not null,
  exact_wording text not null,
  terms text not null,
  monthly_cents integer not null check (monthly_cents in (12900, 17900, 22900)),
  currency text not null check (currency = 'usd'),
  cadence text not null check (cadence = 'month'),
  next_renewal_at text not null,
  consented_at bigint not null,
  action text not null
);

create or replace function public.wccm_mlo_block_consent_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception 'wccm_mlo_consent_records are immutable';
end;
$$;

drop trigger if exists trg_wccm_mlo_consent_immutable on public.wccm_mlo_consent_records;
create trigger trg_wccm_mlo_consent_immutable
  before update or delete on public.wccm_mlo_consent_records
  for each row execute function public.wccm_mlo_block_consent_mutation();

create table if not exists public.wccm_mlo_state_change_requests (
  id text primary key,
  subject text not null references public.wccm_mlo_members(subject) on delete restrict,
  current_states text not null,
  requested_states text not null,
  proposed_monthly_cents integer not null check (proposed_monthly_cents in (12900, 17900, 22900)),
  status text not null check (status in ('pending_review', 'approved_for_renewal', 'rejected', 'canceled')),
  requested_at bigint not null,
  note text not null default ''
);

create table if not exists public.wccm_mlo_manual_cancel_requests (
  id text primary key,
  subject text not null references public.wccm_mlo_members(subject) on delete restrict,
  subscription text,
  channel text not null check (channel in ('portal_fallback', 'email')),
  requested_at bigint not null,
  effective_target_at bigint,
  status text not null check (status in ('received', 'confirmed', 'reconciled'))
);

create table if not exists public.wccm_mlo_notifications (
  id text primary key,
  subject text not null references public.wccm_mlo_members(subject) on delete restrict,
  kind text not null,
  channel text not null,
  status text not null,
  sent_at bigint not null
);

-- Enforce strict service-role-only access (no browser direct reads/writes)
alter table public.wccm_mlo_members enable row level security;
alter table public.wccm_mlo_approved_states enable row level security;
alter table public.wccm_mlo_receipts enable row level security;
alter table public.wccm_mlo_reviews enable row level security;
alter table public.wccm_mlo_consent_records enable row level security;
alter table public.wccm_mlo_state_change_requests enable row level security;
alter table public.wccm_mlo_manual_cancel_requests enable row level security;
alter table public.wccm_mlo_notifications enable row level security;
