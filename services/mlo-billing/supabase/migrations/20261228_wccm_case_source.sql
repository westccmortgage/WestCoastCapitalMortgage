-- Review only. No changes to staff projections or applicant records.
begin;
create table public.wccm_mlo_case_source (
 application_id uuid primary key references public.wccm_mlo_applications(id) on delete cascade,
 campaign_source text not null check(campaign_source in (
  'first100_email_fix',
  'mlo_flip_488614651',
  'mlo_flip_488614989',
  'mlo_flip_488615064',
  'mlo_flip_488615155',
  'mlo_flip_488615273',
  'mlo_flip_488615340',
  'mlo_flip_488615661',
  'mlo_flip_488615840',
  'mlo_flip_488615926',
  'mlo_flip_488616021',
  'mlo_flip_488616379'
 ))
);
alter table public.wccm_mlo_case_source enable row level security;
revoke all on public.wccm_mlo_case_source from public,anon,authenticated,service_role;

create function public.wccm_submit_mlo_application_tagged(p_number text,p_name text,p_email text,p_states text[],p_source text)
returns boolean language plpgsql security definer set search_path='' as $$
declare first_case boolean; accepted_id uuid;
begin
 -- Serialize both entry points by individual and QA class at READ COMMITTED.
 perform pg_advisory_xact_lock(case when right(lower(trim(p_email)),8)='.invalid' then 48217 else 48218 end,p_number::integer);
 select not exists(select 1 from public.wccm_mlo_applications
   where nmls_id=p_number and qa=(right(lower(trim(p_email)),8)='.invalid')) into first_case;
 insert into public.wccm_mlo_applications(nmls_id,applicant_name,work_email,requested_states)
 values(p_number,trim(p_name),lower(trim(p_email)),array(select distinct s from unnest(p_states) s order by s))
 on conflict do nothing returning id into accepted_id;
 if first_case and accepted_id is not null and p_source is not null then
   insert into public.wccm_mlo_case_source values(accepted_id,p_source);
 end if;
 return true;
end $$;
revoke all on function public.wccm_submit_mlo_application_tagged(text,text,text,text[],text) from public,anon,authenticated;
grant execute on function public.wccm_submit_mlo_application_tagged(text,text,text,text[],text) to service_role;

-- Existing untagged clients retain the identical signature and success response.
create or replace function public.wccm_submit_mlo_application(p_number text,p_name text,p_email text,p_states text[])
returns boolean language sql security definer set search_path='' as $$
 select public.wccm_submit_mlo_application_tagged(p_number,p_name,p_email,p_states,null);
$$;
notify pgrst,'reload schema';
commit;
