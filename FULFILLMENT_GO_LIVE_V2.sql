-- 2FLY Fulfillment V2 — production go-live safeguards
-- Applied to Supabase on 2026-12-07 after preview workflow testing.
-- Purpose:
-- 1) Require notebook acknowledgement before entering Packing.
-- 2) Prevent held orders from entering Packing.
-- 3) Auto-create the first V2 J&T parcel when an order becomes Ready to Ship.
-- 4) Prevent V2 J&T orders from becoming fully Shipped while a parcel is unfinished.
-- 5) Sync delivered order status to shipped V2 parcel rows.
-- 6) Backfill only CURRENT Ready-to-Ship J&T orders into Needs Waybill.
-- Historical shipped/delivered orders are intentionally not backfilled here.

create or replace function public.fulfillment_order_guard_v2()
returns trigger
language plpgsql
security definer
set search_path=public,pg_temp
as $$
begin
  if tg_op='UPDATE'
     and new.status::text='packing'
     and old.status::text is distinct from 'packing' then

    if not exists(
      select 1
      from public.fulfillment_order_state_v2 s
      where s.order_id=new.id
        and s.listed_at is not null
    ) then
      raise exception 'Confirm Listed in Notebook before starting packing.';
    end if;

    if exists(
      select 1
      from public.fulfillment_order_state_v2 s
      where s.order_id=new.id
        and s.on_hold
    ) then
      raise exception 'Release this order from Needs Attention before packing.';
    end if;
  end if;

  if tg_op='UPDATE'
     and new.status::text='ready_to_ship'
     and old.status::text is distinct from 'ready_to_ship'
     and lower(coalesce(new.fulfillment_method::text,''))='jnt' then

    if not exists(
      select 1
      from public.fulfillment_shipments_v2 s
      where s.order_id=new.id
    ) then
      perform public.fulfillment_create_parcel_v2(new.id,1);
    end if;
  end if;

  if tg_op='UPDATE'
     and new.status::text='shipped'
     and old.status::text is distinct from 'shipped'
     and lower(coalesce(new.fulfillment_method::text,''))='jnt'
     and exists(
       select 1
       from public.fulfillment_shipments_v2 s
       where s.order_id=new.id
     )
     and exists(
       select 1
       from public.fulfillment_shipments_v2 s
       where s.order_id=new.id
         and s.status not in ('shipped','delivered')
     ) then
    raise exception 'Every J&T parcel must have pickup confirmation and actual tracking before the order can be fully shipped.';
  end if;

  if tg_op='UPDATE'
     and new.status::text='delivered'
     and old.status::text is distinct from 'delivered' then
    update public.fulfillment_shipments_v2
    set status='delivered',
        delivered_at=coalesce(delivered_at,now()),
        updated_at=now()
    where order_id=new.id
      and status='shipped';
  end if;

  return new;
end;
$$;

revoke all on function public.fulfillment_order_guard_v2() from public,anon,authenticated;

drop trigger if exists fulfillment_order_guard_v2 on public.orders;
create trigger fulfillment_order_guard_v2
after update of status,fulfillment_method on public.orders
for each row execute function public.fulfillment_order_guard_v2();

insert into public.fulfillment_shipments_v2(
  order_id,parcel_number,shipment_id,status,historical_import
)
select
  o.id,
  1,
  public.fulfillment_next_id_v2(),
  'needs_waybill',
  false
from public.orders o
where o.status='ready_to_ship'
  and lower(coalesce(o.fulfillment_method,''))='jnt'
  and not exists(
    select 1
    from public.fulfillment_shipments_v2 s
    where s.order_id=o.id
  )
on conflict(order_id,parcel_number) do nothing;

notify pgrst,'reload schema';
