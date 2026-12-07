-- 2FLY Fulfillment V2
-- Allow unpaid / payment-review orders to be acknowledged in the physical preparing notebook.
-- Packing itself remains blocked until payment is fully verified.

-- 1) Extend the existing notebook action to pre-payment statuses.
do $$
declare
  ddl text;
begin
  select pg_get_functiondef(p.oid)
  into ddl
  from pg_proc p
  join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public'
    and p.proname='fulfillment_action_v2'
  limit 1;

  if ddl is null then
    raise exception 'fulfillment_action_v2 not found';
  end if;

  if position('(''draft'',''payment_review'',''confirmed'',''ready_to_pack'')' in ddl)=0 then
    ddl := replace(
      ddl,
      '(''confirmed'',''ready_to_pack'')',
      '(''draft'',''payment_review'',''confirmed'',''ready_to_pack'')'
    );
    execute ddl;
  end if;
end
$$;

-- 2) Keep Start Packing locked until there is no pending payment review
-- and the order is fully paid/overpaid.
do $$
declare
  ddl text;
  needle text := $needle$
    if exists(
      select 1
      from public.fulfillment_order_state_v2 s
      where s.order_id=new.id
        and s.on_hold
    ) then
$needle$;
  replacement text := $replacement$
    if coalesce(new.payment_status::text,'unpaid') not in ('paid','overpaid')
       or exists(
         select 1
         from public.payments p
         where p.order_id=new.id
           and p.status='submitted'
       ) then
      raise exception 'Verify full payment before starting packing.';
    end if;

    if exists(
      select 1
      from public.fulfillment_order_state_v2 s
      where s.order_id=new.id
        and s.on_hold
    ) then
$replacement$;
begin
  select pg_get_functiondef(p.oid)
  into ddl
  from pg_proc p
  join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public'
    and p.proname='fulfillment_order_guard_v2'
  limit 1;

  if ddl is null then
    raise exception 'fulfillment_order_guard_v2 not found';
  end if;

  if position('Verify full payment before starting packing.' in ddl)=0 then
    ddl := replace(ddl, needle, replacement);
    execute ddl;
  end if;
end
$$;

notify pgrst,'reload schema';
