-- Review only. Do not auto-apply. No client privileges.
begin;
-- Private final approval. Run by authorized DB owner only after WCCM human review.
-- No client, worker or payment logic can grant a qualification or issue a rank.
set local lock_timeout='2s';
do $$ begin
 if exists(select from wccm_paypal.offer) then raise exception 'prior cohort requires reconciliation'; end if;
end $$;
create table wccm_paypal.approval_order(
 subject text primary key references public.wccm_mlo_members(subject),
 nmls text not null unique, ordinal integer not null unique check(ordinal>0),
 initial_approval text not null, finalized timestamptz not null default clock_timestamp()
);
alter table wccm_paypal.approval_order enable row level security;
revoke all on wccm_paypal.approval_order from public,anon,authenticated,service_role,wccm_paypal_runtime;

create function wccm_paypal.issue_reviewed(p_subject text,p_application uuid,p_approval text,p_agreement text,p_clearance text,p_hook text)
returns uuid language plpgsql security invoker set search_path='' set timezone='UTC' as $$
declare
 o wccm_paypal.offer; prev wccm_paypal.offer; n text; rank_no int; founding boolean;
begin
 if p_hook !~ '^[A-Z0-9]{17}$' or p_agreement !~ '^[A-Za-z0-9_-]{4,96}$' or p_clearance !~ '^[A-Za-z0-9_-]{4,96}$' then raise exception 'invalid evidence';end if;
 select a.nmls_id into strict n from public.wccm_mlo_applications a
 join auth.users u on u.id::text=p_subject and u.email_confirmed_at is not null and lower(u.email)=lower(a.work_email)
 where a.id=p_application and not a.qa and a.nmls_id ~ '^[1-9][0-9]{0,11}$' for share of a;
 perform 1 from public.wccm_mlo_members where subject=p_subject and approval_ref=p_approval for update;
 if not found then raise exception 'approval required';end if;
 select array_agg(s.state order by s.state) into o.states from public.wccm_mlo_approved_states s where s.subject=p_subject;
 if cardinality(o.states) is null or cardinality(o.states) not between 1 and 3 or
 exists(select from unnest(o.states) st where not exists (
 select from (select * from public.wccm_review_log l where l.application=p_application and l.state=st order by revision desc limit 1) r
 where r.decision='approve' and r.checks='[true,true,true,true,true,true]'::jsonb and r.reviewer is not null
 and btrim(r.evidence)<>'' and r.decided_at<=statement_timestamp())) then raise exception 'review required';end if;
 o.subject:=p_subject;o.application:=p_application;o.approval:=p_approval;
 o.issued:=statement_timestamp();o.expires:=o.issued+interval '15 minutes';o.revoked:=false;
 o.terms:='WCCM-MLO-2026-12-28-v1';o.hook:=p_hook;o.merchant:='PROD-16W22398270114812';
 o.clearance_ref:=p_clearance;o.agreement_ref:=p_agreement;o.ref:=gen_random_uuid();
 if wccm_paypal.eligible(o) is not true then raise exception 'qualification required';end if;
 select * into prev from wccm_paypal.offer where subject=p_subject and not revoked for update;
 if exists(select from wccm_paypal.intent where subject=p_subject and not closed) then raise exception 'reconcile open intent';end if;
 if prev.ref is not null then
  if prev.expires>clock_timestamp() then
   if prev.application=p_application and prev.approval=p_approval and prev.states=o.states and prev.agreement_ref=p_agreement
   and prev.clearance_ref=p_clearance and prev.hook=p_hook and wccm_paypal.eligible(prev) then return prev.ref;end if;
   raise exception 'conflicting offer';
  end if;
  update wccm_paypal.offer set revoked=true where ref=prev.ref;
 end if;
 lock table wccm_paypal.approval_order in share row exclusive mode;
 select ordinal into rank_no from wccm_paypal.approval_order where subject=p_subject and nmls=n;
 if rank_no is null then
  select coalesce(max(ordinal),0)+1 into rank_no from wccm_paypal.approval_order;
  insert into wccm_paypal.approval_order(subject,nmls,ordinal,initial_approval) values(p_subject,n,rank_no,p_approval);
 end if;
 o.ordinal:=rank_no;
 o.founding_ended:=exists(select from wccm_paypal.intent i join wccm_paypal.receipt r on r.subscription=i.subscription
  where i.subject=p_subject and i.closed and r.sale is not null);
 founding:=rank_no<=100 and not o.founding_ended;
 o.wording:='I accept '||o.terms||' for '||array_to_string(o.states,', ')||'. After NMLS verification and manual approval, I authorize West Coast Capital Mortgage Inc. to charge USD $'||
 ((case when founding then 99 else 199 end)+50*(cardinality(o.states)-1))::text||
 ' at PayPal confirmation and monthly thereafter until canceled. Estimated next charge: '||to_char(o.issued+interval '1 month','YYYY-MM-DD"T"HH24:MI:SS".000Z"')||
 '. Cancel any time before the next charge to stop renewal. Access continues through the paid period while you remain eligible. Voluntary cancellation has no prorated refund except as required by law. WCCM refunds incorrect or duplicate charges and charges made after timely cancellation. Cancel in Manage membership or email westccmortgage@gmail.com. Membership only. No processing or funded-file charge.'||
 case when founding then ' My founding rate ends when continuous membership ends.' else '' end;
 insert into wccm_paypal.offer select o.*;
 return o.ref;
end $$;
revoke all on function wccm_paypal.issue_reviewed(text,uuid,text,text,text,text) from public,anon,authenticated,service_role,wccm_paypal_runtime;
create function wccm_paypal.member_state(p_subject text) returns jsonb
language sql stable security definer set search_path='' as $$
 select case when i.ref is not null then jsonb_build_object(
 'ref',i.ref,'open',true,'plan',i.plan,'subscription',i.subscription,'cancelled',i.cancelled)
 else jsonb_build_object('ref',o.ref,'open',false,'terms',o.terms,'states',o.states,
 'ordinal',o.ordinal,'ended',o.founding_ended,'wording',o.wording,'hook',o.hook,'eligible',true) end
 from wccm_paypal.offer o left join wccm_paypal.intent i on i.ref=o.ref and i.subject=o.subject
 where o.subject=p_subject and o.merchant='PROD-16W22398270114812' and
 ((i.ref is not null and not i.closed) or
 (i.ref is null and o.expires>clock_timestamp() and exists(
 select from wccm_paypal.approval_order a where a.subject=o.subject and a.ordinal=o.ordinal) and wccm_paypal.eligible(o)))
 order by (i.ref is not null) desc,o.issued desc limit 1
$$;
revoke all on function wccm_paypal.member_state(text) from public,anon,authenticated,service_role;
grant execute on function wccm_paypal.member_state(text) to wccm_paypal_runtime;
commit;
-- Rollback before any issuance: disable both switches first. In a transaction drop
-- member_state(text), issue_reviewed(text,uuid,text,text,text,text), then the EMPTY
-- approval_order table, all in wccm_paypal. Never remove historical ranks.
