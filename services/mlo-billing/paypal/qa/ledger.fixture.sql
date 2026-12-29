-- Private server entry points. No schema exposure or runtime grant in this migration.
set local lock_timeout='2s';
set local statement_timeout='10s';
create schema wccm_paypal;
revoke all on schema wccm_paypal from public, anon, authenticated, service_role;
create table wccm_paypal.intent (
 ref uuid primary key,
 subject text not null references public.wccm_mlo_members(subject),
 consent text unique not null check(length(consent)>0),
 approval text not null check(length(approval)>0),
 plan text not null, cents integer not null, 
 check ((plan,cents) in (('P-17C574096U625670JNMZROAA',9900),
 ('P-60U34612SG122500WNMZROHY',14900),
 ('P-65776338CR235013RNMZROKA',19900),
 ('P-1KE006236G038424PNMZROLY',19900),
 ('P-6DF192561W737283LNMZROOA',24900),
 ('P-34M82587PD990483FNMZROQI',29900))),
 subscription text unique check(subscription ~ '^I-[A-Z0-9]+$'),
 created bigint not null, version integer not null default 0,
 hold boolean not null default false, until_ms bigint not null default 0, last_ms bigint not null default 0,
 cancel_requested_at timestamptz, cancel_ref uuid unique, cancelled boolean not null default false,
 closed boolean not null default false,
 check(not closed or (hold and until_ms=0))
);
create unique index pp_single_open on wccm_paypal.intent(subject) where not closed;
create table wccm_paypal.receipt (
 event_id text primary key, sale text unique,
 subscription text not null references wccm_paypal.intent(subscription),
 review_late_charge boolean not null default false, kind text not null, received_at timestamptz not null default now()
);
alter table wccm_paypal.intent enable row level security;
alter table wccm_paypal.receipt enable row level security;
revoke all on all tables in schema wccm_paypal from public, anon, authenticated, service_role;

create index pp_receipt_sub on wccm_paypal.receipt(subscription);
-- A frozen, reviewed offer is a prerequisite, never created by a client or a payment.
create table wccm_paypal.offer (
 ref uuid primary key, subject text not null references public.wccm_mlo_members(subject),
 application uuid not null references public.wccm_mlo_applications(id),
 approval text not null check(btrim(approval)<>''), ordinal int not null check(ordinal>0),
 founding_ended boolean not null, states text[] not null check(cardinality(states) between 1 and 3),
 agreement_ref text not null check(btrim(agreement_ref)<>''), clearance_ref text not null check(btrim(clearance_ref)<>''),
 merchant text not null check(btrim(merchant)<>''), hook text not null check(btrim(hook)<>''),
 wording text not null check(length(wording)>100), terms text not null check(terms='WCCM-MLO-2026-12-28-v1'),
 issued timestamptz not null, expires timestamptz not null check(expires>issued and expires<=issued+interval '15 minutes'),
 revoked boolean not null default false
);
create unique index pp_offer_current on wccm_paypal.offer(subject) where not revoked;
create unique index pp_ordinal_current on wccm_paypal.offer(ordinal) where not revoked;
create index pp_offer_app on wccm_paypal.offer(application);
create table wccm_paypal.acceptance(
 ref uuid primary key references wccm_paypal.offer(ref), wording text not null, terms text not null,
 accepted timestamptz not null default clock_timestamp(), confirmed boolean not null check(confirmed)
);
alter table wccm_paypal.offer enable row level security;
alter table wccm_paypal.acceptance enable row level security;
revoke all on wccm_paypal.offer,wccm_paypal.acceptance from public,anon,authenticated,service_role;

create function wccm_paypal.eligible(o wccm_paypal.offer) returns boolean
language sql stable security invoker set search_path='' as $$
 select not o.revoked and o.issued<=statement_timestamp() and exists(
 select 1 from public.wccm_mlo_members m join public.wccm_mlo_applications a on a.id=o.application
 where m.subject=o.subject and m.approval_ref=o.approval and m.eligibility_until>extract(epoch from statement_timestamp())
 and m.subscription is null and m.attempt is null and m.status is null and m.reserved_consent is null
 and a.qa=false and a.nmls_id ~ '^[1-9][0-9]{0,11}$' and o.states <@ a.requested_states
 and o.states=(select array_agg(s.state order by s.state) from public.wccm_mlo_approved_states s where s.subject=m.subject)
 and not exists(select from unnest(o.states) state_code where state_code not in ('CA','FL','TX') or not exists(
 select from public.wccm_mlo_approved_states s join public.wccm_mlo_qualification q on q.subject=s.subject and q.state=s.state
 where s.subject=m.subject and s.state=state_code and q.application_id=a.id and q.approval_ref=o.approval
 and s.reviewed_at between 1 and extract(epoch from o.issued) and s.valid_until>extract(epoch from statement_timestamp())
 and btrim(s.entity_ref)<>'' and btrim(s.mlo_ref)<>'' and q.reviewed_at<=o.issued and q.valid_until>statement_timestamp()
 and q.terms_ref=o.terms and q.name_matches and q.individual_eligible and q.entity_eligible
 and q.sponsorship_eligible and q.sponsorship_effective and btrim(q.reviewer)<>'' and btrim(q.regulator_clearance_ref)<>''
 and btrim(q.official_record_ref)<>'')))
$$;
create function wccm_paypal.accept_offer(p_subject text,p_ref uuid,p_text text,p_terms text,p_confirm boolean)
 returns jsonb language plpgsql security definer set search_path='' as $$
declare o wccm_paypal.offer; ix integer; plan_id text; price integer;
begin
 select * into strict o from wccm_paypal.offer where ref=p_ref and subject=p_subject for update;
 if p_confirm is not true or p_text is distinct from o.wording or p_terms is distinct from o.terms or clock_timestamp()>=o.expires
 or wccm_paypal.eligible(o) is not true then raise exception 'not eligible'; end if;
 ix:=cardinality(o.states)+case when o.ordinal<=100 and not o.founding_ended then 0 else 3 end;
 plan_id:=(array['P-17C574096U625670JNMZROAA','P-60U34612SG122500WNMZROHY','P-65776338CR235013RNMZROKA','P-1KE006236G038424PNMZROLY','P-6DF192561W737283LNMZROOA','P-34M82587PD990483FNMZROQI'])[ix];
 price:=(array[9900,14900,19900,19900,24900,29900])[ix];
 if position('USD $'||(price/100)::text||' at PayPal confirmation' in p_text)=0 or position('I accept '||o.terms||' for '||array_to_string(o.states,', ')||'.' in p_text)<>1 then raise exception 'bad offer';end if;
 insert into wccm_paypal.acceptance(ref,wording,terms,confirmed) values(p_ref,p_text,p_terms,true);
 insert into wccm_paypal.intent(ref,subject,consent,approval,plan,cents,created)
 values(p_ref,p_subject,p_ref::text,o.approval,plan_id,price,floor(extract(epoch from clock_timestamp())*1000));
 return jsonb_build_object('ref',p_ref,'plan',plan_id,'cents',price);
end $$;
create function wccm_paypal.bind_subscription(p_subject text,p_ref uuid,p_sub text,p_plan text,p_merchant text)
 returns boolean language plpgsql security definer set search_path='' as $$
begin
 update wccm_paypal.intent i set subscription=p_sub,version=version+1 from wccm_paypal.offer o
 where i.ref=p_ref and i.subject=p_subject and i.plan=p_plan and o.ref=i.ref and o.merchant=p_merchant
 and wccm_paypal.eligible(o) and o.expires>clock_timestamp() and i.subscription is null and not i.hold and not i.closed
 and p_sub ~ '^I-[A-Z0-9]+$' and exists(select from wccm_paypal.acceptance a where a.ref=i.ref and a.confirmed);
 return found;
end $$;
-- Caller must independently retrieve PayPal event, subscription and transaction.
create function wccm_paypal.settle(p_event text,p_ref uuid,p_sub text,p_resource text,p_plan text,p_merchant text,p_cents integer,p_currency text,p_paid bigint,p_until bigint,p_original_sale text)
 returns text language plpgsql security definer set search_path='' as $$
declare i wccm_paypal.intent; o wccm_paypal.offer; e wccm_paypal_inbox.incoming; t bigint:=floor(extract(epoch from clock_timestamp())*1000);
begin
 select * into strict i from wccm_paypal.intent where ref=p_ref and subscription=p_sub and plan=p_plan and not closed for update;
 select * into strict o from wccm_paypal.offer where ref=p_ref and merchant=p_merchant for share;
 select * into strict e from wccm_paypal_inbox.incoming where event_id=p_event and hook_id=o.hook and resource_id=p_resource for update;
 if e.reconciled_at is not null then return 'duplicate';end if;
 if e.kind='PAYMENT.SALE.COMPLETED' then
  if exists(select from wccm_paypal.receipt where sale=p_resource and subscription=p_sub) then return 'duplicate'; end if;
  if i.hold or i.cancel_ref is not null or p_currency is distinct from 'USD' or p_cents is distinct from i.cents
    or (p_paid>=i.created and p_paid>i.last_ms and p_paid<=t and p_until>greatest(t,i.until_ms) and p_until<=p_paid+2764800000) is not true
    or wccm_paypal.eligible(o) is not true or not exists(select from wccm_paypal.acceptance a where a.ref=i.ref and a.wording=o.wording and a.confirmed and a.terms=o.terms)
  then raise exception 'payment mismatch';end if;
  update wccm_paypal.intent set last_ms=p_paid,until_ms=p_until,version=version+1 where ref=p_ref;
 else
  if e.kind in ('PAYMENT.SALE.REVERSED','PAYMENT.SALE.REFUNDED') and not exists(select from wccm_paypal.receipt where sale=p_original_sale and subscription=p_sub) then raise exception 'unmatched sale'; end if;
  if e.kind like 'BILLING.%' and p_resource<>p_sub then raise exception 'wrong subscription';end if;
  update wccm_paypal.intent set hold=true,cancelled=cancelled or e.kind='BILLING.SUBSCRIPTION.CANCELLED',
  until_ms=case when e.kind='BILLING.SUBSCRIPTION.CANCELLED' and cancel_ref is not null then until_ms else 0 end,version=version+1 where ref=p_ref;
 end if;
 insert into wccm_paypal.receipt(event_id,sale,subscription,kind) values(p_event,case when e.kind='PAYMENT.SALE.COMPLETED' then p_resource end,p_sub,e.kind);
 update wccm_paypal_inbox.incoming set reconciled_at=clock_timestamp() where event_id=p_event;
 return 'recorded';
end $$;
create function wccm_paypal.entitled(p_subject text) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select from wccm_paypal.intent i join wccm_paypal.offer o on o.ref=i.ref and o.subject=i.subject
 join wccm_paypal.acceptance a on a.ref=i.ref and a.confirmed and a.wording=o.wording and a.terms=o.terms
 where i.subject=p_subject and not i.closed and (not i.hold or i.cancel_ref is not null)
 and i.until_ms>extract(epoch from statement_timestamp())*1000 and wccm_paypal.eligible(o)
 and exists(select from wccm_paypal.receipt r where r.subscription=i.subscription and r.sale is not null))
$$;
create function wccm_paypal.request_cancel(p_subject text,p_ref uuid) returns uuid language plpgsql security definer set search_path='' as $$
declare r uuid;
begin
 update wccm_paypal.intent set cancel_ref=coalesce(cancel_ref,gen_random_uuid()),cancel_requested_at=coalesce(cancel_requested_at,clock_timestamp()),hold=true,version=version+1
 where subject=p_subject and ref=p_ref and subscription is not null and not closed returning cancel_ref into strict r;
 return r;
end $$;
revoke all on all functions in schema wccm_paypal from public,anon,authenticated,service_role;

