-- First touch only. Apply before deploying the optional field. No historic backfill.
alter table public.wccm_mlo_applications add column campaign_source text
 check(campaign_source ~ '^(EN|RU|UA)-(instagram|facebook|linkedin|email|telegram)-(story0[1-9]|story1[0-5])$');
create function public.wccm_submit_mlo_campaign(p_number text,p_name text,p_email text,p_states text[],p_campaign_source text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 insert into public.wccm_mlo_applications(nmls_id,applicant_name,work_email,requested_states,campaign_source)
 values(p_number,trim(p_name),lower(trim(p_email)),array(select distinct s from unnest(p_states) s order by s),p_campaign_source)
 on conflict do nothing;
 return true;
end $$;
revoke all on function public.wccm_submit_mlo_campaign(text,text,text,text[],text) from public,anon,authenticated;
grant execute on function public.wccm_submit_mlo_campaign(text,text,text,text[],text) to service_role;
