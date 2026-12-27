-- DRAFT ONLY. Do not run on live. Preserve prior consents and offers.
begin;
alter table public.wccm_mlo_members
 add column verified_application uuid references public.wccm_mlo_applications(id),
 add column verified_nmls text unique,
 add column paid_once boolean not null default false,
 add column approval_number integer unique check (approval_number>0),
 add column founding_ended boolean not null default false;
-- Retain legacy evidence. Only new, approved totals may be consented to.
do $$
declare r record;
begin
 for r in select * from (values
 ('wccm_mlo_members','monthly_cents'),
 ('wccm_mlo_consent_records','monthly_cents'),
 ('wccm_mlo_state_change_requests','proposed_monthly_cents')) as a(tbl,col)
 loop
  execute format('alter table public.%I drop constraint %I, add check (%I in (12900,17900,22900,9900,14900,19900,24900,29900))',
    r.tbl,r.tbl||'_'||r.col||'_check',r.col);
 end loop;
end $$;

create table public.wccm_mlo_approval_counter (
 singleton boolean primary key check(singleton), last_number integer not null check(last_number>=0)
);
insert into public.wccm_mlo_approval_counter values(true,0);
alter table public.wccm_mlo_approval_counter enable row level security;
revoke all on public.wccm_mlo_approval_counter from public,anon,authenticated,service_role;

-- Only a trusted reviewer can finalize an approval. Never call on intake.
-- Setting the sentinel 1 requests the next number. The trigger always replaces it.
create function public.wccm_mlo_guard_number() returns trigger
language plpgsql security definer set search_path='' as $$
declare n integer; ts bigint := floor(extract(epoch from clock_timestamp()));
begin
 if tg_op='INSERT' then
  if new.approval_number is not null or new.founding_ended then raise exception 'unreviewed insert'; end if;
  return new;
 end if;
 if old.approval_number is not null and
    (new.verified_nmls is distinct from old.verified_nmls or new.verified_application is distinct from old.verified_application)
 then raise exception 'immutable verified identity'; end if;
 if (old.approval_number is null and new.approval_number is not null) or
    (new.consent_ref<>'' and new.consent_ref is distinct from old.consent_ref) or
    (new.attempt is not null and new.attempt is distinct from old.attempt) then
   -- Only human decisions on the same application, subject, approved states and terms qualify.
   perform 1 from public.wccm_mlo_approved_states where subject=new.subject for update;
   select a.nmls_id into new.verified_nmls from public.wccm_mlo_applications a
    where a.id=new.verified_application and not a.qa and not exists (
      select 1 from public.wccm_mlo_approved_states s where s.subject=new.subject and
       (not(s.state=any(a.requested_states)) or not exists (
        select 1 from public.wccm_mlo_qualification q where q.application_id=a.id and
        q.state=s.state and q.subject=new.subject and q.approval_ref=new.approval_ref and
        q.reviewed_at<=now() and q.valid_until>to_timestamp(new.eligibility_until) and
        q.name_matches and q.individual_eligible and q.entity_eligible and
        q.sponsorship_eligible and q.sponsorship_effective and q.terms_ref='WCCM-MLO-2026-12-27'
       ))) for share;
   if new.verified_nmls is null then raise exception 'manual qualification required'; end if;
 end if;
 if old.subject is distinct from new.subject or
    (old.approval_number is not null and old.approval_number is distinct from new.approval_number)
 then raise exception 'immutable approval'; end if;
 if old.approval_number is null and new.approval_number is not null then
  if new.subscription is not null or new.status is not null or new.attempt is not null
     or new.consent_at<>0 or new.consent_ref<>'' or trim(new.approval_ref)=''
     or new.eligibility_until<=ts+3600 then raise exception 'review required'; end if;
  perform 1 from public.wccm_mlo_approved_states where subject=new.subject for update;
  select count(*) into n from public.wccm_mlo_approved_states where subject=new.subject;
  if n not between 1 and 3 or exists(select from public.wccm_mlo_approved_states where subject=new.subject
     and (trim(mlo_ref)='' or trim(entity_ref)='' or reviewed_at not between 1 and ts or valid_until<=ts+3600))
  then raise exception 'invalid state review'; end if;
  update public.wccm_mlo_approval_counter set last_number=last_number+1 where singleton
    returning last_number into strict new.approval_number;
  new.monthly_cents := (case when new.approval_number<=100 then 9900 else 19900 end)+(n-1)*5000;
  new.price := 'pending';
 end if;
 new.paid_once := old.paid_once or coalesce(new.status='active',false);
 new.founding_ended := old.founding_ended or (old.paid_once and coalesce(new.status='canceled',false));
 if new.consent_ref is distinct from old.consent_ref and new.consent_ref<>'' then
   if new.approval_number is null or new.monthly_cents <>
      (case when new.approval_number<=100 and not new.founding_ended then 9900 else 19900 end)
        +5000*(cardinality(string_to_array(new.consent_states,','))-1)
      or new.consent_states is distinct from (select string_agg(state,',' order by state) from public.wccm_mlo_approved_states where subject=new.subject)
   then raise exception 'consent scope mismatch'; end if;
 end if;
 return new;
end $$;
create trigger wccm_mlo_number before insert or update on public.wccm_mlo_members
 for each row execute function public.wccm_mlo_guard_number();

create function public.wccm_mlo_finalize_approval(p_subject text,p_review text) returns integer
language plpgsql security definer set search_path='' as $$
declare result integer;
begin
 select approval_number into strict result from public.wccm_mlo_members
 where subject=p_subject and approval_ref=p_review for update;
 if result is null then
  update public.wccm_mlo_members set approval_number=1 where subject=p_subject
    returning approval_number into strict result;
 end if;
 return result;
end $$;
create table public.wccm_mlo_expired_attempts(
 subscription text primary key, subject text not null references public.wccm_mlo_members(subject),
 attempt text unique not null, consent_ref text not null
);
alter table public.wccm_mlo_expired_attempts enable row level security;
revoke all on public.wccm_mlo_expired_attempts from public,anon,authenticated,service_role;
grant select on public.wccm_mlo_expired_attempts to service_role;

create or replace function public.wccm_mlo_reserve_checkout(
  p_subject text,
  p_attempt text,
  p_now bigint,
  p_expires bigint,
  p_expected_snapshot text
) returns jsonb
language plpgsql
security definer set search_path=''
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

  -- JSON text whitespace differs between PostgreSQL and JSON.stringify.
  if v_snapshot::jsonb is distinct from p_expected_snapshot::jsonb or v_row.consent_ref='' then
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
security definer set search_path=''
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
     or v_row.attempt is null or v_row.attempt is distinct from p_expected_attempt
     or v_row.price <> p_expected_price
     or v_row.monthly_cents <> p_expected_monthly_cents then
    return jsonb_build_object('ok', false, 'status', 503);
  end if;

  insert into public.wccm_mlo_receipts(event, received) values (p_event, p_received);

  if p_update_sub and p_status='incomplete_expired' then
    if v_row.paid_once or v_row.founding_ended or
       (v_row.subscription is not null and v_row.subscription<>p_subscription) or
       (v_row.status is not null and v_row.status<>'incomplete') then
      raise exception 'cannot release this attempt';
    end if;
    insert into public.wccm_mlo_expired_attempts(subscription,subject,attempt,consent_ref)
    values(p_subscription,p_subject,v_row.attempt,v_row.consent_ref);
    update public.wccm_mlo_members set subscription=null,status=null,cancel_at=null,attempt=null,
      started=null,expires=null,reserved_consent=null,consent_ref='',consent_at=0,
      consent_states='',terms='',price='pending',version=version+1 where subject=p_subject;
  elsif p_update_sub then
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

-- The original migration uses SECURITY DEFINER. Close browser execution on billing RPCs.
do $$
declare fn regprocedure;
begin
 for fn in select p.oid::regprocedure from pg_proc p
 where p.pronamespace='public'::regnamespace and p.proname in
 ('wccm_mlo_finalize_approval','wccm_mlo_guard_number','wccm_mlo_record_consent',
 'wccm_mlo_reserve_checkout','wccm_mlo_apply_webhook','wccm_mlo_record_unexpected_sub',
 'wccm_mlo_request_state_change','wccm_mlo_request_manual_cancel')
 loop
  execute format('revoke execute on function %s from public,anon,authenticated',fn);
  execute format('grant execute on function %s to service_role',fn);
 end loop;
end $$;
revoke insert,update,delete,truncate on public.wccm_mlo_members from anon,authenticated;
commit;
