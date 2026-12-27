-- WCCM MLO Professional Membership — Durable Postgres Ledger (Zero extra cost on existing Supabase)
-- Strict service-role only (RLS enabled with no public/anon/authenticated policies).
-- All multi-table state transitions execute inside ACID Postgres RPC functions with row locking.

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

-- Shared MLO recruiting outreach queue (deduplicated, daily cap 50/day, strictly separate from borrowers/investors)
create table if not exists public.wccm_mlo_outreach_queue (
  id text primary key,
  grcrm_contact_id text unique not null,
  dedup_key text unique not null,
  full_name text not null,
  state text not null check (state in ('CA', 'FL', 'TX')),
  company text not null default '',
  nmls text not null default '',
  profile_url text not null default '',
  scheduled_date date not null,
  daily_slot integer not null check (daily_slot between 1 and 50),
  status text not null default 'queued' check (status in ('queued', 'claimed', 'sent', 'skipped_duplicate', 'opted_out')),
  queued_at timestamptz not null default now()
);

-- ── ACID RPC Functions (row-locked, atomic across tables) ───────────────────

create or replace function public.wccm_mlo_record_consent(
  p_consent_ref text,
  p_subject text,
  p_approved_states text,
  p_exact_wording text,
  p_terms text,
  p_monthly_cents integer,
  p_next_renewal_at text,
  p_consented_at bigint,
  p_action text,
  p_price text
) returns jsonb
language plpgsql
security definer
as $$
declare
  v_row public.wccm_mlo_members%rowtype;
begin
  select * into v_row from public.wccm_mlo_members where subject = p_subject for update;
  if not found or v_row.subscription is not null or v_row.status is not null or v_row.attempt is not null then
    return jsonb_build_object('ok', false, 'status', 409);
  end if;

  insert into public.wccm_mlo_consent_records(
    consent_ref, subject, approved_states, exact_wording, terms,
    monthly_cents, currency, cadence, next_renewal_at, consented_at, action
  ) values (
    p_consent_ref, p_subject, p_approved_states, p_exact_wording, p_terms,
    p_monthly_cents, 'usd', 'month', p_next_renewal_at, p_consented_at, p_action
  );

  update public.wccm_mlo_members
  set consent_states = p_approved_states,
      terms = p_terms,
      consent_at = p_consented_at,
      consent_ref = p_consent_ref,
      price = p_price,
      monthly_cents = p_monthly_cents,
      version = version + 1
  where subject = p_subject;

  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.wccm_mlo_reserve_checkout(
  p_subject text,
  p_attempt text,
  p_now bigint,
  p_expires bigint,
  p_expected_snapshot text
) returns jsonb
language plpgsql
security definer
as $$
declare
  v_row public.wccm_mlo_members%rowtype;
  v_snapshot text;
begin
  select * into v_row from public.wccm_mlo_members where subject = p_subject for update;
  if not found then
    return jsonb_build_object('ok', false, 'status', 409);
  end if;
  if v_row.subscription is not null or v_row.status is not null then
    return jsonb_build_object('ok', false, 'status', 409);
  end if;

  v_snapshot := json_build_array(
    v_row.customer, v_row.price, v_row.consent_states, v_row.consent_ref,
    v_row.consent_at, v_row.terms, v_row.approval_ref, v_row.monthly_cents
  )::text;

  if v_snapshot <> p_expected_snapshot then
    return jsonb_build_object('ok', false, 'status', 409);
  end if;

  if v_row.attempt is null then
    if v_row.eligibility_until <= p_expires then
      return jsonb_build_object('ok', false, 'status', 403);
    end if;
    update public.wccm_mlo_members
    set attempt = p_attempt,
        started = p_now,
        expires = p_expires,
        reserved_consent = p_expected_snapshot
    where subject = p_subject
    returning * into v_row;
  end if;

  if v_row.reserved_consent <> p_expected_snapshot or v_row.expires <= p_now or v_row.eligibility_until < v_row.expires then
    return jsonb_build_object('ok', false, 'status', 409);
  end if;

  return jsonb_build_object('ok', true, 'member', to_jsonb(v_row));
end;
$$;

create or replace function public.wccm_mlo_apply_webhook(
  p_event text,
  p_received bigint,
  p_subject text,
  p_expected_version integer,
  p_expected_customer text,
  p_expected_attempt text,
  p_expected_price text,
  p_expected_monthly_cents integer,
  p_subscription text,
  p_status text,
  p_cancel_at bigint,
  p_update_sub boolean,
  p_review_reason text
) returns jsonb
language plpgsql
security definer
as $$
declare
  v_row public.wccm_mlo_members%rowtype;
begin
  if exists (select 1 from public.wccm_mlo_receipts where event = p_event) then
    return jsonb_build_object('ok', true, 'duplicate', true);
  end if;

  select * into v_row from public.wccm_mlo_members where subject = p_subject for update;
  if not found
     or v_row.version <> p_expected_version
     or v_row.customer <> p_expected_customer
     or v_row.attempt <> p_expected_attempt
     or v_row.price <> p_expected_price
     or v_row.monthly_cents <> p_expected_monthly_cents then
    return jsonb_build_object('ok', false, 'status', 503);
  end if;

  insert into public.wccm_mlo_receipts(event, received) values (p_event, p_received);

  if p_update_sub then
    update public.wccm_mlo_members
    set subscription = p_subscription,
        status = p_status,
        cancel_at = p_cancel_at,
        version = version + 1
    where subject = p_subject;
  else
    update public.wccm_mlo_members
    set status = 'review',
        version = version + 1
    where subject = p_subject;
  end if;

  insert into public.wccm_mlo_reviews(event, subject, reason) values (p_event, p_subject, p_review_reason);
  return jsonb_build_object('ok', true, 'duplicate', false);
end;
$$;

create or replace function public.wccm_mlo_record_unexpected_sub(
  p_event text,
  p_received bigint,
  p_subject text
) returns jsonb
language plpgsql
security definer
as $$
begin
  if exists (select 1 from public.wccm_mlo_receipts where event = p_event) then
    return jsonb_build_object('ok', true, 'duplicate', true);
  end if;
  insert into public.wccm_mlo_receipts(event, received) values (p_event, p_received);
  insert into public.wccm_mlo_reviews(event, subject, reason) values (p_event, p_subject, 'unexpected_subscription');
  return jsonb_build_object('ok', true, 'duplicate', false);
end;
$$;

create or replace function public.wccm_mlo_request_state_change(
  p_id text,
  p_subject text,
  p_current_states text,
  p_requested_states text,
  p_proposed_monthly_cents integer,
  p_requested_at bigint,
  p_note text
) returns jsonb
language plpgsql
security definer
as $$
begin
  insert into public.wccm_mlo_state_change_requests(
    id, subject, current_states, requested_states, proposed_monthly_cents, status, requested_at, note
  ) values (
    p_id, p_subject, p_current_states, p_requested_states, p_proposed_monthly_cents, 'pending_review', p_requested_at, p_note
  );
  insert into public.wccm_mlo_reviews(event, subject, reason) values ('state_change:' || p_id, p_subject, 'state_change_requested');
  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.wccm_mlo_request_manual_cancel(
  p_id text,
  p_subject text,
  p_subscription text,
  p_channel text,
  p_requested_at bigint,
  p_effective_target_at bigint
) returns jsonb
language plpgsql
security definer
as $$
begin
  insert into public.wccm_mlo_manual_cancel_requests(
    id, subject, subscription, channel, requested_at, effective_target_at, status
  ) values (
    p_id, p_subject, p_subscription, p_channel, p_requested_at, p_effective_target_at, 'received'
  );
  insert into public.wccm_mlo_reviews(event, subject, reason) values ('manual_cancel:' || p_id, p_subject, 'manual_cancel_requested');
  return jsonb_build_object('ok', true);
end;
$$;

-- Enforce strict service-role-only access (no browser direct reads/writes)
alter table public.wccm_mlo_members enable row level security;
alter table public.wccm_mlo_approved_states enable row level security;
alter table public.wccm_mlo_receipts enable row level security;
alter table public.wccm_mlo_reviews enable row level security;
alter table public.wccm_mlo_consent_records enable row level security;
alter table public.wccm_mlo_state_change_requests enable row level security;
alter table public.wccm_mlo_manual_cancel_requests enable row level security;
alter table public.wccm_mlo_notifications enable row level security;
alter table public.wccm_mlo_outreach_queue enable row level security;
