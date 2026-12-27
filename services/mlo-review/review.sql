-- Staff review. Existing intake, staff directory and Auth tables are read-only.
begin;
create table public.wccm_review_log (
 application uuid not null references public.wccm_mlo_applications(id),
 state text not null, revision int not null check(revision>0),
 reviewer uuid not null, nonce uuid unique not null,
 decided_at timestamptz not null default clock_timestamp(),
 decision text not null check(decision in ('approve','reject','documents')),
 checks jsonb not null, evidence text not null,
 primary key(application,state,revision)
);
alter table public.wccm_review_log enable row level security;
revoke all on public.wccm_review_log from public,anon,authenticated,service_role;

create function public.wccm_staff_review(p_user uuid,p_session uuid,p_input jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 a uuid; st text; rev int; last_action text; evidence text; checks jsonb;
begin
 if not exists (
  select from public.commercial_organization_members m
  join public.commercial_organizations o on m.organization_id=o.id
  join auth.users u on u.id=m.user_id
  join auth.sessions s on s.user_id=u.id
  join auth.mfa_factors f on f.id=s.factor_id and f.user_id=u.id
  where o.slug='wccm' and o.nmls_company='2817729' and o.status in ('pilot','active')
  and m.role in ('owner','admin') and m.status='active'
  and u.id=p_user and u.email_confirmed_at is not null and u.deleted_at is null
  and not u.is_anonymous and (u.banned_until is null or u.banned_until<now())
  and s.id=p_session and s.aal='aal2' and f.status='verified'
  and s.oauth_client_id is null and (s.not_after is null or s.not_after>now())
 ) then raise insufficient_privilege; end if;
 if p_input->>'op'='check' then return '[]'::jsonb; end if;
 if p_input->>'op'='decide' then
  a:=(p_input->>'id')::uuid; st:=p_input->>'state';
  perform from public.wccm_mlo_applications where id=a and not qa
   and st=any(requested_states) for update;
  if not found then raise invalid_parameter_value; end if;
  select revision,decision into rev,last_action from public.wccm_review_log
    where application=a and state=st order by revision desc limit 1;
  rev:=coalesce(rev,0);
  if rev is distinct from (p_input->>'revision')::int or last_action in ('approve','reject')
    then raise exception 'refresh required' using errcode='40001'; end if;
  checks:=p_input->'checks'; evidence:=trim(p_input->>'evidence');
  if (p_input->'confirmed') is distinct from 'true'::jsonb
    or evidence is null or evidence !~ '^[A-Za-z][A-Za-z0-9_-]{3,47}$'
    or jsonb_typeof(checks) is distinct from 'array'
    or not (checks <@ '[true,false]'::jsonb) or jsonb_array_length(checks)<>6
    or (p_input->>'decision'='approve' and checks <> '[true,true,true,true,true,true]'::jsonb)
    then raise invalid_parameter_value; end if;
  insert into public.wccm_review_log(application,state,revision,reviewer,nonce,decision,checks,evidence)
   values(a,st,rev+1,p_user,(p_input->>'nonce')::uuid,p_input->>'decision',checks,evidence);
 elsif p_input->>'op' is distinct from 'list' then raise invalid_parameter_value; end if;
 return (select coalesce(jsonb_agg(to_jsonb(r) order by r.received_at desc,r.id),'[]'::jsonb) from (
   select x.id,x.applicant_name,x.nmls_id,x.work_email,x.requested_states,x.received_at,
   (select coalesce(jsonb_agg(to_jsonb(l)-'nonce'-'application' order by l.decided_at,l.revision),'[]'::jsonb)
    from public.wccm_review_log l where l.application=x.id) history
   from public.wccm_mlo_applications x where not x.qa
 ) r);
end $$;
revoke all on function public.wccm_staff_review(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.wccm_staff_review(uuid,uuid,jsonb) to service_role;
commit;
