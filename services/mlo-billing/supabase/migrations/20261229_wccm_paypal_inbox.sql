-- Additive inbox only. A signed event is a pointer for reconciliation, never an entitlement.
begin;
create schema wccm_paypal_inbox;
revoke all on schema wccm_paypal_inbox from public,anon,authenticated,service_role;
create table wccm_paypal_inbox.incoming (
 event_id text primary key check(event_id ~ '^[A-Z0-9-]{4,80}$'),
 kind text not null check(kind in ('PAYMENT.SALE.COMPLETED','PAYMENT.SALE.REFUNDED','PAYMENT.SALE.REVERSED',
 'BILLING.SUBSCRIPTION.CANCELLED','BILLING.SUBSCRIPTION.SUSPENDED','BILLING.SUBSCRIPTION.EXPIRED','BILLING.SUBSCRIPTION.PAYMENT.FAILED')),
 resource_id text not null check(resource_id ~ '^[A-Z0-9-]{4,80}$'),
 hook_id text not null check(hook_id ~ '^[A-Z0-9-]{4,80}$'),
 received_at timestamptz not null default clock_timestamp(),
 reconciled_at timestamptz
);
alter table wccm_paypal_inbox.incoming enable row level security;
revoke all on wccm_paypal_inbox.incoming from public,anon,authenticated,service_role;
create function public.wccm_pp_receive(p_event text,p_kind text,p_resource text,p_hook text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 insert into wccm_paypal_inbox.incoming(event_id,kind,resource_id,hook_id)
 values(p_event,p_kind,p_resource,p_hook) on conflict(event_id) do nothing;
 return exists(select from wccm_paypal_inbox.incoming where event_id=p_event and kind=p_kind and resource_id=p_resource and hook_id=p_hook);
end
$$;
revoke all on function public.wccm_pp_receive(text,text,text,text) from public,anon,authenticated;
grant execute on function public.wccm_pp_receive(text,text,text,text) to service_role;
notify pgrst,'reload schema';
commit;
