-- Review only. Do not auto-apply. No client privileges.
begin;
create function wccm_paypal.member_state(p_subject text) returns jsonb
language sql stable security definer set search_path='' as $$
 select case when i.ref is not null then jsonb_build_object(
 'ref',i.ref,'open',true,'plan',i.plan,'subscription',i.subscription,'cancelled',i.cancelled)
 else jsonb_build_object('ref',o.ref,'open',false,'terms',o.terms,'states',o.states,
 'ordinal',o.ordinal,'ended',o.founding_ended,'wording',o.wording,'hook',o.hook,'eligible',true) end
 from wccm_paypal.offer o left join wccm_paypal.intent i on i.ref=o.ref and i.subject=o.subject
 where o.subject=p_subject and o.merchant='PROD-16W22398270114812' and
 ((i.ref is not null and not i.closed) or
 (i.ref is null and o.expires>statement_timestamp() and wccm_paypal.eligible(o)))
 order by (i.ref is not null) desc,o.issued desc limit 1
$$;
revoke all on function wccm_paypal.member_state(text) from public,anon,authenticated,service_role;
grant execute on function wccm_paypal.member_state(text) to wccm_paypal_runtime;
commit;
-- Rollback after disabling ledgerReady: drop function wccm_paypal.member_state(text);
