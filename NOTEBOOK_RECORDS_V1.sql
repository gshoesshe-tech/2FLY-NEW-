-- 2FLY Notebook Records V1
-- Read-only digital mirror of Prepare Notebook + Shipping Notebook.
-- One row per order; multi-parcel shipment data is aggregated.
-- SECURITY INVOKER keeps underlying RLS/permissions in force.

create or replace view public.v_notebook_records_v1
with (security_invoker = true)
as
select
  o.id as order_id,
  o.order_number,
  o.customer_name,
  o.phone,
  o.address,
  o.order_date,
  o.fulfillment_method,
  o.status as order_status,
  o.payment_status,
  o.pending_payment_count,
  o.total_quantity,
  o.tracking_number as order_tracking_number,
  o.ready_to_ship_at,
  o.shipped_at as order_shipped_at,
  o.delivered_at as order_delivered_at,
  o.last_status_at,
  st.listed_at,
  st.listed_name,
  coalesce(st.on_hold,false) as on_hold,
  st.hold_reason,
  coalesce(st.delayed,false) as delayed,
  coalesce(st.late_input,false) as late_input,
  st.invoice_sent_at,
  st.invoice_sent_name,
  (st.listed_at is not null) as prepare_record,
  (o.ready_to_ship_at is not null or o.status::text in ('ready_to_ship','shipped','delivered')) as shipping_record,
  coalesce(
    o.ready_to_ship_at,
    packed.created_at,
    case when o.status::text in ('ready_to_ship','shipped','delivered') then o.last_status_at else null end
  ) as packed_at,
  packed.packed_name,
  coalesce(ship.parcel_count,0) as parcel_count,
  ship.shipment_ids,
  ship.tracking_summary,
  ship.shipment_rank,
  case
    when o.status::text='delivered' then 'delivered'
    when o.status::text='shipped' then 'shipped'
    when o.fulfillment_method::text='jnt'
         and (o.ready_to_ship_at is not null or o.status::text='ready_to_ship')
         and coalesce(ship.parcel_count,0)=0 then 'needs_waybill'
    when ship.shipment_rank=1 then 'needs_waybill'
    when ship.shipment_rank=2 then 'awaiting_pickup'
    when ship.shipment_rank=3 then 'awaiting_tracking'
    when ship.shipment_rank=4 then 'shipped'
    when ship.shipment_rank=5 then 'delivered'
    else null
  end as shipment_status,
  ship.latest_shipped_at as shipment_shipped_at,
  ship.latest_delivered_at as shipment_delivered_at
from public.v_daily_ops_orders_v16 o
left join public.fulfillment_order_state_v2 st on st.order_id=o.id
left join lateral (
  select a.created_at,coalesce(a.full_name,a.email,'Staff') as packed_name
  from public.v_order_activity_v14 a
  where a.order_id=o.id and a.new_status='ready_to_ship'
  order by a.created_at desc
  limit 1
) packed on true
left join lateral (
  select
    count(*)::integer as parcel_count,
    string_agg(s.shipment_id,' · ' order by s.parcel_number) as shipment_ids,
    string_agg(coalesce(nullif(s.tracking_number,''),nullif(s.jt_order_number,''),s.shipment_id),' · ' order by s.parcel_number) as tracking_summary,
    min(case s.status
      when 'needs_waybill' then 1
      when 'awaiting_pickup' then 2
      when 'awaiting_tracking' then 3
      when 'shipped' then 4
      when 'delivered' then 5
      else 99 end) as shipment_rank,
    max(s.shipped_at) as latest_shipped_at,
    max(s.delivered_at) as latest_delivered_at
  from public.fulfillment_shipments_v2 s
  where s.order_id=o.id
) ship on true
where st.listed_at is not null
   or o.ready_to_ship_at is not null
   or o.status::text in ('ready_to_ship','shipped','delivered');

revoke all on public.v_notebook_records_v1 from anon;
grant select on public.v_notebook_records_v1 to authenticated;
