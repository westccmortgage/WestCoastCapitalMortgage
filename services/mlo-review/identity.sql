begin;
create table public.wccm_staff_identity (
 identity_id uuid primary key,
 owner_id uuid unique not null,
 verified_address text unique not null,
 active boolean not null default true,
 bound_at timestamptz not null default now()
);
alter table public.wccm_staff_identity enable row level security;
revoke all on public.wccm_staff_identity from public,anon,authenticated,service_role;

create function public.wccm_identity_review(p_identity uuid,p_address text,p_input jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 p_user uuid;
 a uuid; st text; rev int; last_action text; evidence text; checks jsonb;
begin
 select m.user_id into strict p_user from public.wccm_staff_identity i
 join public.commercial_organization_members m on m.user_id=i.owner_id
 join public.commercial_organizations o on o.id=m.organization_id
 where i.identity_id=p_identity and i.active and i.verified_address=lower(p_address)
 and o.slug='wccm' and o.nmls_company='2817729' and o.status in ('pilot','active')
 and m.role='owner' and m.status='active';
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
revoke all on function public.wccm_identity_review(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.wccm_identity_review(uuid,text,jsonb) to service_role;
commit;
