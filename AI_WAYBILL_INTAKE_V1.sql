-- AI Waybill Intake. Only explicit physical packing and booking confirmation advances orders.
-- Existing notebook, payment, inventory, hold, and pickup rules remain intact.
create unique index ai_waybill_booking_unique_v1 on public.fulfillment_shipments_v2(trim(jt_order_number)) where trim(jt_order_number) ~ '^[0-9]{19}$';
create function public.ai_waybill_search_v1(p_name text,p_booking text default '')
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare name_key text:=regexp_replace(lower(trim(coalesce(p_name,''))),'[^[:alnum:]]','','g'); result jsonb;
begin
 if auth.uid() is null or not public.fulfillment_can_v2('update_tracking') then raise exception 'Permission denied';end if;
 if length(name_key)>150 or length(coalesce(p_booking,''))>80 then raise exception 'Invalid search';end if;
 select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) into result from (
 select o.id order_id,o.order_number,o.customer_name,o.order_date,o.address,o.status,o.payment_status,
 s.id shipment_id,s.parcel_number,s.status parcel_status,s.jt_order_number,
 coalesce(f.on_hold,false) on_hold,f.listed_at is not null listed,
 (o.created_at>=timestamptz '2026-12-08 00:00:00+08') current_ops,
 regexp_replace(lower(o.customer_name),'[^[:alnum:]]','','g')=name_key exact_name,
 (o.payment_status in ('paid','overpaid') and not exists(select 1 from public.payments p where p.order_id=o.id and p.status='submitted')) payment_ready
 from public.orders o left join public.fulfillment_shipments_v2 s on s.order_id=o.id
 left join public.fulfillment_order_state_v2 f on f.order_id=o.id
 where o.fulfillment_method='jnt' and o.status not in ('cancelled','refunded') and (
 (length(trim(coalesce(p_booking,'')) )>0 and trim(s.jt_order_number)=trim(p_booking))
 or (length(name_key)>=3 and (strpos(regexp_replace(lower(o.customer_name),'[^[:alnum:]]','','g'),name_key)>0 or lower(o.order_number)=lower(trim(p_name))) and o.status not in ('shipped','delivered')))
 order by coalesce(trim(s.jt_order_number)=trim(p_booking) and length(trim(p_booking))>0,false) desc,exact_name desc,o.order_date desc,o.id,s.parcel_number limit 51
 ) x;
 return result;
end $$;

create function public.ai_waybill_confirm_v1(p_order_id uuid,p_shipment_id uuid,p_account uuid,p_booking text,p_attest boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.orders%rowtype;s public.fulfillment_shipments_v2%rowtype; sid uuid; booked public.fulfillment_shipments_v2%rowtype; ref text:=trim(coalesce(p_booking,'')); before_status text; r jsonb;
begin
 if auth.uid() is null or not public.fulfillment_can_v2('update_tracking') then raise exception 'Permission denied';end if;
 if p_attest is distinct from true then raise exception 'Confirm physical packing and actual waybill creation first';end if;
 if ref !~ '^[0-9]{19}$' then raise exception 'Enter the exact 19-digit booking barcode from this J&T screenshot format (not tracking)';end if;
 if not exists(select 1 from shipment_followup_private.accounts where id=p_account and active) then raise exception 'Select the actual J&T booking account';end if;
 select * into o from public.orders where id=p_order_id for update;
 if not found or o.fulfillment_method<>'jnt' or o.status in ('cancelled','refunded') then raise exception 'Eligible J&T order not found';end if;
 perform pg_advisory_xact_lock(hashtextextended(ref,20261215));
 select * into booked from public.fulfillment_shipments_v2 where trim(jt_order_number)=ref;
 if found then
  if booked.order_id<>p_order_id or (p_shipment_id is not null and booked.id<>p_shipment_id) then raise exception 'Booking already belongs to another order or parcel';end if;
  if exists(select 1 from shipment_followup_private.records where shipment_id=booked.id and account_id is distinct from p_account and account_id is not null) then raise exception 'Booking already belongs to a different J&T account';end if;
  if booked.status<>'needs_waybill' then
   perform public.shipment_followup_action_v1(p_order_id,booked.id,'account',p_account,ref,null,null);
   return jsonb_build_object('already_recorded',true,'order_id',o.id,'shipment_id',booked.id,'status',booked.status);
  end if;
 end if;
 if o.status not in ('confirmed','ready_to_pack','packing','ready_to_ship') then raise exception 'Order is not ready for packing or waybill; review existing status';end if;
 if o.payment_status not in ('paid','overpaid') or exists(select 1 from public.payments where order_id=o.id and status='submitted') then raise exception 'Verify full payment first';end if;
 if exists(select 1 from public.fulfillment_order_state_v2 where order_id=o.id and on_hold) then raise exception 'Resolve order hold first';end if;
 if o.created_at>=timestamptz '2026-12-08 00:00:00+08' and not exists(select 1 from public.fulfillment_order_state_v2 where order_id=o.id and listed_at is not null) then raise exception 'Confirm Listed in Notebook first';end if;
 if p_shipment_id is not null then
  select * into s from public.fulfillment_shipments_v2 where id=p_shipment_id and order_id=o.id for update;
  if not found or s.status<>'needs_waybill' or (nullif(trim(s.jt_order_number),'') is not null and trim(s.jt_order_number)<>ref) then raise exception 'Select an unbooked parcel';end if;
  sid:=s.id;
 elsif exists(select 1 from public.fulfillment_shipments_v2 where order_id=o.id) then raise exception 'Select the exact existing parcel; refresh matches';
 end if;
 before_status:=o.status;
 if o.status<>'ready_to_ship' then
  if not public.fulfillment_can_v2('edit_orders') then raise exception 'Packing permission required';end if;
  if o.status in ('confirmed','ready_to_pack') then
   perform public.update_order_operations_v14(o.id,'packing',o.fulfillment_method,o.tracking_number,null,null,null,o.customer_update_note,'AI Waybill Intake: staff confirmed physical packing');
  end if;
  perform public.update_order_operations_v14(o.id,'ready_to_ship',o.fulfillment_method,o.tracking_number,null,null,null,o.customer_update_note,'AI Waybill Intake: staff confirmed packed parcel');
 end if;
 if sid is null then
  select id into sid from public.fulfillment_shipments_v2 where order_id=o.id and parcel_number=1;
  if sid is null then sid:=public.fulfillment_create_parcel_v2(o.id,1);end if;
 end if;
 r:=public.shipment_followup_action_v1(o.id,sid,'waybill',p_account,ref,null,null);
 perform public.fulfillment_log_v2(o.id,sid,'ai_waybill_intake_confirmed',before_status,'awaiting_pickup',jsonb_build_object('booking',ref,'account_id',p_account,'physical_packing_confirmed',true));
 return jsonb_build_object('order_id',o.id,'shipment_id',sid,'status','awaiting_pickup','already_recorded',false);
end $$;
revoke all on function public.ai_waybill_search_v1(text,text),public.ai_waybill_confirm_v1(uuid,uuid,uuid,text,boolean) from public,anon,authenticated;
grant execute on function public.ai_waybill_search_v1(text,text),public.ai_waybill_confirm_v1(uuid,uuid,uuid,text,boolean) to authenticated;
