-- DRAFT ONLY. Do not run on live. Preserve prior consents and offers.
begin;
alter table public.wccm_mlo_members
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
 new.founding_ended := old.founding_ended or coalesce(new.status in ('canceled','incomplete_expired'),false);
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
