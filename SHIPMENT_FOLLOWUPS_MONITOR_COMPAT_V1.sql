-- Share canonical customer notification state with the newer Tracking Monitor.
create or replace view shipment_followup_private.queue as
with base as (
 select case when s.id is null then 'o:'||o.id::text else 's:'||s.id::text end as key,
 o.id order_id,s.id shipment_id,s.parcel_number,s.shipment_id shipment_number,o.order_number,o.customer_name,o.phone,o.order_date,o.created_at,
 o.status order_status,o.payment_status,o.facebook_profile,
 case when o.created_at>=timestamptz '2026-12-08 00:00:00+08' then 'current' else 'legacy' end ops_scope,
 coalesce(s.status,case when o.status in ('shipped','delivered') then o.status when o.status='ready_to_ship' then 'check_shipment' else 'check_order' end) stage,
 case when s.id is null then nullif(trim(o.tracking_number),'') else nullif(trim(s.tracking_number),'') end tracking,
 s.jt_order_number,s.waybill_at,s.pickup_at,s.shipped_at parcel_shipped_at,
 coalesce(s.shipped_at,o.shipped_at) shipped_at,
 case when s.status='needs_waybill' then s.created_at when s.status='awaiting_pickup' then coalesce(s.waybill_at,s.created_at)
 when s.status='awaiting_tracking' then coalesce(s.pickup_at,s.waybill_at,s.created_at)
 when s.status in ('shipped','delivered') or o.status in ('shipped','delivered') then coalesce(s.shipped_at,o.shipped_at,o.ready_to_ship_at,o.order_date::timestamp at time zone 'Asia/Manila')
 else coalesce(o.ready_to_ship_at,o.order_date::timestamp at time zone 'Asia/Manila',o.created_at) end since_at,
 (o.created_at<timestamptz '2026-12-08 00:00:00+08' and o.status='delivered') historical_review,
 coalesce(f.on_hold,false) on_hold
 from public.orders o left join public.fulfillment_shipments_v2 s on s.order_id=o.id
 left join public.fulfillment_order_state_v2 f on f.order_id=o.id
 where o.fulfillment_method='jnt' and o.status not in ('cancelled','refunded')
 and (s.id is not null or o.status in ('ready_to_ship','shipped','delivered') or (o.payment_status in ('paid','overpaid') and o.status in ('confirmed','ready_to_pack','packing','waiting_stock')))
), joined as (
 select b.*,r.account_id,a.label account_name,coalesce(r.booking_ref,b.jt_order_number) booking_ref,
 r.checked_at,r.checked_name,r.check_note,case when b.shipment_id is not null then ss.tracking_sent_at else r.notified_at end notified_at,case when b.shipment_id is not null then coalesce(pr.full_name,pr.email,r.notified_name) else r.notified_name end notified_name,case when b.shipment_id is not null then case when ss.tracking_sent_at is not null then b.tracking end else r.notified_tracking end notified_tracking,
 case when b.stage='needs_waybill' then 'needs_waybill'
 when b.stage='awaiting_pickup' then 'awaiting_pickup'
 when b.stage in ('check_shipment','check_order') then b.stage
 when b.tracking is null or b.stage='awaiting_tracking' then 'missing_tracking'
 when (b.shipment_id is not null and ss.tracking_sent_at is not null) or (b.shipment_id is null and r.notified_at is not null and r.notified_tracking=b.tracking) then 'updated'
 else 'tracking_update' end followup_status
 from base b left join shipment_followup_private.records r on r.key=b.key
 left join shipment_followup_private.accounts a on a.id=r.account_id left join public.fulfillment_shipments_v2 ss on ss.id=b.shipment_id left join public.profiles pr on pr.user_id=ss.tracking_sent_by
)
select *, (since_at<=now()-interval '48 hours' and followup_status<>'updated') overdue
from joined;

create or replace function public.shipment_followup_action_v1(p_order_id uuid,p_shipment_id uuid,p_action text,p_account uuid default null,p_booking text default null,p_tracking text default null,p_note text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.orders%rowtype;s public.fulfillment_shipments_v2%rowtype; q shipment_followup_private.queue%rowtype;k text; actor text; ref text:=nullif(trim(p_tracking),''); r jsonb; prior text;
begin
 if auth.uid() is null or not public.fulfillment_can_v2('update_tracking') then raise exception 'Permission denied';end if;
 select * into o from public.orders where id=p_order_id for update;
 if not found or o.fulfillment_method<>'jnt' or o.status in ('cancelled','refunded') then raise exception 'Active J&T order not found';end if;
 if p_shipment_id is not null then
  select * into s from public.fulfillment_shipments_v2 where id=p_shipment_id and order_id=p_order_id for update;
  if not found then raise exception 'Parcel not found';end if;
 elsif exists(select 1 from public.fulfillment_shipments_v2 where order_id=p_order_id) then raise exception 'Choose the actual parcel';end if;
 k:=case when p_shipment_id is null then 'o:'||p_order_id::text else 's:'||p_shipment_id::text end;
 select * into q from shipment_followup_private.queue where key=k;
 if not found then raise exception 'Order is not in shipment follow-ups';end if;
 if q.on_hold and p_action in ('waybill','pickup','tracking') then raise exception 'Order is on hold; resolve the existing hold before changing shipment status';end if;
 actor:=coalesce(public.fulfillment_actor_name_v2(),'Staff');
 if length(coalesce(p_booking,''))>150 or length(coalesce(p_note,''))>1000 then raise exception 'Booking reference or note is too long';end if;
 insert into shipment_followup_private.records(key,order_id,shipment_id) values(k,p_order_id,p_shipment_id) on conflict(key) do nothing;
 if p_action in ('account','waybill') then
  if p_account is null or not exists(select 1 from shipment_followup_private.accounts where id=p_account and active) then raise exception 'Select an active J&T booking account';end if;
  update shipment_followup_private.records set account_id=p_account,booking_ref=nullif(trim(p_booking),''),updated_at=now() where key=k;
  if p_action='waybill' then
   if s.id is null then raise exception 'Use Shipment Management to create a parcel';end if;
   r:=public.fulfillment_action_v2(p_order_id,'waybill',s.id,p_booking,null,null);
  end if;
 elsif p_action='check' then
  if nullif(trim(p_note),'') is null then raise exception 'Record what you checked or found';end if;
  update shipment_followup_private.records set checked_at=now(),checked_by=auth.uid(),checked_name=actor,check_note=trim(p_note),updated_at=now() where key=k;
 elsif p_action='pickup' then
  if s.id is null or s.status<>'awaiting_pickup' then raise exception 'Only a booked parcel can have pickup confirmed';end if;
  r:=public.fulfillment_action_v2(p_order_id,'pickup',s.id,null,null,null);
 elsif p_action='tracking' then
  if ref is null or ref !~ '^[A-Za-z0-9-]{6,80}$' then raise exception 'Enter the exact tracking number from J&T';end if;
  if q.tracking=ref and q.stage in ('shipped','delivered') then return public.shipment_followup_record_v1(p_order_id,p_shipment_id);end if;
  perform pg_advisory_xact_lock(hashtextextended(lower(ref),20261215));
  if exists(select 1 from public.fulfillment_shipments_v2 x where lower(trim(x.tracking_number))=lower(ref) and x.id is distinct from s.id)
   or exists(select 1 from public.orders x where lower(trim(x.tracking_number))=lower(ref) and x.id<>p_order_id) then raise exception 'Tracking is already linked to another parcel/order';end if;
  if s.id is not null and s.status='awaiting_tracking' then
   r:=public.fulfillment_action_v2(p_order_id,'ship',s.id,null,ref,null);
  elsif s.id is not null and s.status in ('shipped','delivered') then
   prior:=s.tracking_number;
   update public.fulfillment_shipments_v2 set tracking_number=ref,tracking_sent_at=null,tracking_sent_by=null,updated_at=now() where id=s.id;
   if s.parcel_number=1 then update public.orders set tracking_number=ref,tracking_updated_at=now(),updated_at=now(),updated_by=auth.uid() where id=p_order_id;end if;
  elsif s.id is null and o.created_at<timestamptz '2026-12-08 00:00:00+08' then
   prior:=o.tracking_number;
   update public.orders set tracking_number=ref,tracking_updated_at=now(),updated_at=now(),updated_by=auth.uid() where id=p_order_id;
  else raise exception 'Complete the existing waybill and physical pickup steps before saving tracking';end if;
  if q.tracking is distinct from ref then update shipment_followup_private.records set notified_at=null,notified_by=null,notified_name=null,notified_tracking=null,updated_at=now() where key=k;end if;
 elsif p_action='notified' then
  if q.stage not in ('shipped','delivered') or q.tracking is null or ref is distinct from q.tracking then raise exception 'Tracking changed or shipment not confirmed; refresh before marking sent';end if;
  if q.followup_status='updated' then return jsonb_build_object('already_updated',true);end if;
  update shipment_followup_private.records set notified_at=now(),notified_by=auth.uid(),notified_name=actor,notified_tracking=q.tracking,updated_at=now() where key=k;
  if s.id is not null then update public.fulfillment_shipments_v2 set tracking_sent_at=now(),tracking_sent_by=auth.uid(),updated_at=now() where id=s.id;end if;
 elsif p_action='reopen' then
  if s.id is not null then update public.fulfillment_shipments_v2 set tracking_sent_at=null,tracking_sent_by=null,updated_at=now() where id=s.id;end if;
  update shipment_followup_private.records set notified_at=null,notified_by=null,notified_name=null,notified_tracking=null,updated_at=now() where key=k;
 else raise exception 'Invalid action';end if;
 insert into shipment_followup_private.events(key,order_id,action,actor_id,actor_name,details)
 values(k,p_order_id,p_action,auth.uid(),actor,jsonb_strip_nulls(jsonb_build_object('account_id',p_account,'booking',p_booking,'tracking',ref,'previous_tracking',prior,'note',p_note)));
 return public.shipment_followup_record_v1(p_order_id,p_shipment_id);
end $$;
