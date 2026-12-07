-- Fixed operational boundary: created_at, not customer order date.
create or replace view public.v_order_ops_scope_v1 with (security_invoker=true) as
select o.id as order_id,o.order_number,o.created_at,
timestamptz '2026-12-08 00:00:00+08' as cutover_at,
case when o.created_at>=timestamptz '2026-12-08 00:00:00+08' then 'current'::text else 'legacy'::text end as ops_scope,
'cutover'::text as scope_source,null::text as scope_reason,null::text as scope_set_name,null::timestamptz as scope_set_at
from public.orders o;
revoke execute on function public.set_order_ops_scope_v1(uuid[],text,text) from authenticated,anon,public;
revoke execute on function public.correct_legacy_status_v1(jsonb,text,text) from authenticated,anon,public;

-- One set-based summary instead of repeated correlated calculations for every order.
create or replace view public.v_orders_split_summary_v1 with (security_invoker=true) as
with pay as (
 select p.order_id,sum(p.amount) filter(where p.status='verified') as verified_total_paid,
 count(*) filter(where p.status='submitted')::integer as pending_payment_count
 from public.payments p group by p.order_id
), latest as (
 select distinct on (p.order_id) p.order_id,p.payment_date,a.name as latest_payment_account_name
 from public.payments p join public.cash_accounts a on a.id=p.cash_account_id
 where p.status='verified' order by p.order_id,p.payment_date desc,p.created_at desc,p.id desc
), pending as (
 select distinct on (p.order_id) p.order_id,a.name as latest_submission_account_name
 from public.payments p join public.cash_accounts a on a.id=p.cash_account_id
 where p.status='submitted' order by p.order_id,p.submitted_at desc nulls last,p.created_at desc,p.id desc
), req as (
 select order_id,category_id,sum(quantity)::integer as qty from public.order_items group by order_id,category_id
), quantities as (
 select order_id,sum(qty)::integer as total_quantity from req group by order_id
), shortages as (
 select r.order_id,sum(greatest(r.qty-(b.on_hand-b.reserved),0))::integer as shortage_quantity
 from req r join public.inventory_category_balances b on b.category_id=r.category_id group by r.order_id
)
select o.*,
 case when o.created_at>=timestamptz '2026-12-08 00:00:00+08' then 'current'::text else 'legacy'::text end as ops_scope,
 coalesce(pay.verified_total_paid,0) as verified_total_paid,
 greatest(o.total_due-coalesce(pay.verified_total_paid,0),0) as remaining_balance,
 coalesce(pay.pending_payment_count,0) as pending_payment_count,
 coalesce(quantities.total_quantity,0) as total_quantity,
 case when o.inventory_state in ('reserved','committed') then 0 else coalesce(shortages.shortage_quantity,0) end as shortage_quantity,
 latest.payment_date as latest_payment_date,latest.latest_payment_account_name,
 pending.latest_submission_account_name,
 (o.payment_status in ('paid','overpaid') and o.status not in ('shipped','delivered','cancelled','refunded') and latest.payment_date is not null and
 (public.manila_today()-latest.payment_date)>=(select paid_not_shipped_alert_days from public.daily_ops_settings_v14 where singleton=true)) as paid_not_shipped_alert
from public.orders o left join pay on pay.order_id=o.id left join latest on latest.order_id=o.id
left join pending on pending.order_id=o.id left join quantities on quantities.order_id=o.id left join shortages on shortages.order_id=o.id;
revoke all on public.v_orders_split_summary_v1 from public,anon;
grant select on public.v_orders_split_summary_v1 to authenticated;

-- Preserve original manual operations for old orders. New fulfillment gates apply only to new orders.
create or replace function public.fulfillment_order_guard_v2()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if old.created_at<timestamptz '2026-12-08 00:00:00+08' then return new; end if;
 if new.status is not distinct from old.status then return new; end if;
 if new.status='packing' then
   if not exists(select 1 from public.fulfillment_order_state_v2 s where s.order_id=new.id and s.listed_at is not null)
   then raise exception 'Confirm Listed in Notebook before starting packing.'; end if;
   if coalesce(new.payment_status,'unpaid') not in ('paid','overpaid') or exists(select 1 from public.payments p where p.order_id=new.id and p.status='submitted')
   then raise exception 'Verify full payment before starting packing.'; end if;
   if exists(select 1 from public.fulfillment_order_state_v2 s where s.order_id=new.id and s.on_hold)
   then raise exception 'Release this order from Needs Attention before packing.'; end if;
 end if;
 if new.status='ready_to_ship' then
   if old.status<>'packing' then raise exception 'Start packing before marking packed.'; end if;
   if lower(coalesce(new.fulfillment_method,''))='jnt' and not exists(select 1 from public.fulfillment_shipments_v2 s where s.order_id=new.id)
   then perform public.fulfillment_create_parcel_v2(new.id,1); end if;
 end if;
 if new.status='shipped' then
   if old.status<>'ready_to_ship' then raise exception 'Mark the order packed before shipment.'; end if;
   if lower(coalesce(new.fulfillment_method,''))='jnt' and (
     not exists(select 1 from public.fulfillment_shipments_v2 s where s.order_id=new.id)
     or exists(select 1 from public.fulfillment_shipments_v2 s where s.order_id=new.id and
       (s.status not in ('shipped','delivered') or s.pickup_at is null or nullif(trim(s.tracking_number),'') is null))
   ) then raise exception 'Complete J&T waybill, pickup and tracking in Shipment Management first.'; end if;
 end if;
 if new.status='delivered' then
   if old.status<>'shipped' then raise exception 'Complete shipment before marking delivered.'; end if;
   update public.fulfillment_shipments_v2 set status='delivered',delivered_at=coalesce(delivered_at,now()),updated_at=now()
   where order_id=new.id and status='shipped';
 end if;
 return new;
end $$;
