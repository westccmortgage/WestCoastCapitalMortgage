-- Dedicated intake. No foreign keys into marketing, borrower or payment tables.
create table public.wccm_mlo_applications (
 id uuid primary key default gen_random_uuid(),
 received_at timestamptz not null default now(),
 nmls_id text not null check (nmls_id ~ '^[1-9][0-9]{0,8}$' and nmls_id <> '2817729'),
 applicant_name text not null check (length(trim(applicant_name)) between 2 and 120),
 work_email text not null check (length(work_email) between 5 and 254 and work_email=lower(trim(work_email))),
 requested_states text[] not null check (cardinality(requested_states) between 1 and 3 and requested_states <@ array['CA','FL','TX']::text[]),
 qa boolean generated always as (right(work_email,8)='.invalid') stored,
 unique (nmls_id,work_email,applicant_name,requested_states)
);
-- One case per normalized number. Preserve distinct submissions for a reviewer.
create index wccm_applications_case on public.wccm_mlo_applications(nmls_id,received_at);
alter table public.wccm_mlo_applications enable row level security;
revoke all on public.wccm_mlo_applications from public,anon,authenticated,service_role;
create function public.wccm_submit_mlo_application(p_number text,p_name text,p_email text,p_states text[])
returns boolean language plpgsql security definer set search_path='' as $$
begin
 insert into public.wccm_mlo_applications(nmls_id,applicant_name,work_email,requested_states)
 values(p_number,trim(p_name),lower(trim(p_email)),array(select distinct s from unnest(p_states) s order by s))
 on conflict do nothing;
 return true;
end $$;
revoke all on function public.wccm_submit_mlo_application(text,text,text,text[]) from public,anon,authenticated;
grant execute on function public.wccm_submit_mlo_application(text,text,text,text[]) to service_role;
-- Only an authorized WCCM operator with database review access can record evidence.
create table public.wccm_mlo_qualification (
 application_id uuid not null references public.wccm_mlo_applications(id),
 subject text not null check (trim(subject)<>''),
 state text not null check(state in ('CA','FL','TX')),
 reviewer text not null check(trim(reviewer)<>''),
 reviewed_at timestamptz not null default now(),
 valid_until timestamptz not null check(valid_until>reviewed_at),
 official_record_ref text not null check(trim(official_record_ref)<>''),
 license_type text not null check(trim(license_type)<>''),
 license_status text not null check(trim(license_status)<>''),
 name_matches boolean not null, individual_eligible boolean not null,
 entity_eligible boolean not null, sponsorship_eligible boolean not null,
 regulator_clearance_ref text not null check(trim(regulator_clearance_ref)<>''),
 sponsorship_effective boolean not null, terms_ref text not null check(trim(terms_ref)<>''),
 approval_ref text not null check(trim(approval_ref)<>''),
 primary key(application_id,state,approval_ref)
);
alter table public.wccm_mlo_qualification enable row level security;
revoke all on public.wccm_mlo_qualification from public,anon,authenticated,service_role;
