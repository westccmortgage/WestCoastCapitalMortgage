-- After reverting the browser and function. Preserve populated attribution history.
begin;
set local lock_timeout = '3s';
create or replace function public.wccm_submit_mlo_application(p_number text,p_name text,p_email text,p_states text[])
returns boolean language plpgsql security definer set search_path='' as $$
begin
 insert into public.wccm_mlo_applications(nmls_id,applicant_name,work_email,requested_states)
 values(p_number,trim(p_name),lower(trim(p_email)),array(select distinct s from unnest(p_states) s order by s))
 on conflict do nothing;
 return true;
end $$;

drop function public.wccm_submit_mlo_application_tagged(text,text,text,text[],text);
lock table public.wccm_mlo_case_source in access exclusive mode;
do $$
begin
 if not exists(select from public.wccm_mlo_case_source) then
   drop table public.wccm_mlo_case_source;
 end if;
end $$;
notify pgrst,'reload schema';
commit;
