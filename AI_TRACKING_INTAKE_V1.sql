-- AI Tracking Intake: explicit courier status + reviewed match, not fabricated booking or handwritten notebook records.
create schema if not exists tracking_intake_private;
revoke all on schema tracking_intake_private from public,anon,authenticated;
create table tracking_intake_private.reconcile_context(
 tx bigint not null,order_id uuid not null,actor uuid not null,primary key(tx,order_id,actor)
);
alter table tracking_intake_private.reconcile_context enable row level security;
revoke all on tracking_intake_private.reconcile_context from public,anon,authenticated;
-- Narrow exception to the notebook gate, only for the transaction-local authorized reconciliation.
-- All other existing trigger checks remain exactly unchanged.
do $patch$
declare d text; old_condition text:='if not exists(select 1 from public.fulfillment_order_state_v2 s where s.order_id=new.id and s.listed_at is not null)';
begin
 select pg_get_functiondef('public.fulfillment_order_guard_v2()'::regprocedure) into d;
 if strpos(d,old_condition)=0 then raise exception 'Order guard changed; review before migration';end if;
 execute replace(d,old_condition,old_condition||' and not exists(select 1 from tracking_intake_private.reconcile_context c where c.tx=txid_current() and c.order_id=new.id and c.actor=auth.uid())');
end $patch$;

create unique index ai_tracking_awb_unique_v1 on public.fulfillment_shipments_v2(upper(trim(tracking_number))) where upper(trim(tracking_number)) ~ '^JT[0-9]{12,16}$';

create function public.ai_tracking_search_v1(p_name text,p_awb text default '')
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare n text:=regexp_replace(lower(trim(coalesce(p_name,''))),'[^[:alnum:]]','','g'); ref text:=upper(trim(coalesce(p_awb,''))); result jsonb;
begin
 if auth.uid() is null or not public.fulfillment_can_v2('update_tracking') then raise exception 'Permission denied';end if;
 if length(n)>150 or length(ref)>80 then raise exception 'Invalid search';end if;
 select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) into result from (
  select o.id order_id,o.order_number,o.customer_name,o.address,o.order_date,o.status,o.payment_status,
   s.id shipment_id,s.parcel_number,s.status parcel_status,s.jt_order_number,
   case when s.id is null then o.tracking_number else s.tracking_number end tracking,
   coalesce(f.on_hold,false) on_hold,
   o.payment_status in ('paid','overpaid') and not exists(select 1 from public.payments p where p.order_id=o.id and p.status='submitted') payment_ready,
   regexp_replace(lower(o.customer_name),'[^[:alnum:]]','','g')=n exact_name,
   (o.created_at<timestamptz '2026-12-08 00:00+08') legacy,
   a.label account_name
  from public.orders o left join public.fulfillment_shipments_v2 s on s.order_id=o.id
  left join public.fulfillment_order_state_v2 f on f.order_id=o.id
  left join shipment_followup_private.records r on r.shipment_id=s.id
  left join shipment_followup_private.accounts a on a.id=r.account_id
  where o.fulfillment_method='jnt' and o.status not in ('cancelled','refunded') and
   ((ref~'^JT[0-9]{12,16}$' and upper(trim(case when s.id is null then o.tracking_number else s.tracking_number end))=ref)
   or (length(n)>=3 and (strpos(regexp_replace(lower(o.customer_name),'[^[:alnum:]]','','g'),n)>0 or lower(o.order_number)=lower(trim(p_name)))))
  order by coalesce(upper(trim(case when s.id is null then o.tracking_number else s.tracking_number end))=ref and ref<>'',false) desc,
   exact_name desc,(o.status not in ('shipped','delivered')) desc,o.order_date desc,o.id,s.parcel_number limit 51
 )x;
 return result;
end $$;

create function public.ai_tracking_confirm_v1(p_order_id uuid,p_shipment_id uuid,p_awb text,p_courier_status text,p_account uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.orders%rowtype;s public.fulfillment_shipments_v2%rowtype; sid uuid;
 ref text:=upper(trim(coalesce(p_awb,''))); r jsonb; before_status text; existing_account uuid;
begin
 if auth.uid() is null or not public.fulfillment_can_v2('update_tracking') then raise exception 'Permission denied';end if;
 if ref !~ '^JT[0-9]{12,16}$' then raise exception 'Enter exact J&T AWB, not booking barcode';end if;
 if p_courier_status not in ('in_transit','delivered') or p_courier_status is null then raise exception 'Confirm actual courier In Transit or Delivered status first';end if;
 if p_account is not null and not exists(select 1 from shipment_followup_private.accounts where id=p_account and active) then raise exception 'Select an active J&T account or leave unknown';end if;
 select * into o from public.orders where id=p_order_id for update;
 if not found or o.fulfillment_method<>'jnt' or o.status in ('cancelled','refunded') then raise exception 'Eligible J&T order not found';end if;
 perform pg_advisory_xact_lock(hashtextextended(lower(ref),20261215));
 if p_shipment_id is not null then
  select * into s from public.fulfillment_shipments_v2 where id=p_shipment_id and order_id=o.id for update;
  if not found then raise exception 'Selected parcel changed; refresh matches';end if;
  sid:=s.id;
 elsif exists(select 1 from public.fulfillment_shipments_v2 where order_id=o.id) then raise exception 'Select exact parcel; refresh matches';end if;
 if exists(select 1 from public.fulfillment_shipments_v2 x where upper(trim(x.tracking_number))=ref and x.id is distinct from sid)
 or exists(select 1 from public.orders x where upper(trim(x.tracking_number))=ref and x.id<>o.id) then raise exception 'Tracking already linked to a different parcel/order';end if;
 if nullif(trim(s.tracking_number),'') is not null and upper(trim(s.tracking_number))<>ref then raise exception 'Parcel already has different tracking; use manual correction';end if;
 if (sid is null or s.parcel_number=1) and nullif(trim(o.tracking_number),'') is not null and upper(trim(o.tracking_number))<>ref then raise exception 'Order already has different tracking; use manual correction';end if;
 if (sid is not null and upper(trim(s.tracking_number))=ref and s.status in ('shipped','delivered'))
 or (sid is null and upper(trim(o.tracking_number))=ref and o.status in ('shipped','delivered')) then
  return jsonb_build_object('already_recorded',true,'order_id',o.id,'shipment_id',sid,'status',o.status);
 end if;
 if o.payment_status not in ('paid','overpaid') or exists(select 1 from public.payments where order_id=o.id and status='submitted') then raise exception 'Verify full payment first';end if;
 if exists(select 1 from public.fulfillment_order_state_v2 where order_id=o.id and on_hold) then raise exception 'Resolve order hold first';end if;
 if sid is not null and p_account is not null then
  select account_id into existing_account from shipment_followup_private.records where shipment_id=sid;
  if existing_account is not null and existing_account<>p_account then raise exception 'Existing booking account differs; review';end if;
 end if;
 before_status:=o.status;
 if o.status in ('shipped','delivered') then
  if sid is not null and s.status not in ('shipped','delivered') then raise exception 'Conflicting order and parcel statuses; review manually';end if;
  perform public.shipment_followup_action_v1(o.id,sid,'tracking',null,null,ref,null);
 elsif o.status in ('confirmed','ready_to_pack','packing','ready_to_ship','payment_review','draft','waiting_stock') then
  -- Actual courier evidence replaces the notebook step without claiming a physical notebook entry.
  if not public.fulfillment_can_v2('edit_orders') then raise exception 'Order editing permission required to reconcile missing stages';end if;
  if o.status not in ('packing','ready_to_ship') then
   insert into tracking_intake_private.reconcile_context(tx,order_id,actor) values(txid_current(),o.id,auth.uid());
   perform public.update_order_operations_v14(o.id,'packing',o.fulfillment_method,o.tracking_number,null,null,null,o.customer_update_note,'AI Tracking Intake: reconciled from reviewed courier status; notebook not asserted');
   delete from tracking_intake_private.reconcile_context where tx=txid_current() and order_id=o.id and actor=auth.uid();
  end if;
  if o.status<>'ready_to_ship' then
   perform public.update_order_operations_v14(o.id,'ready_to_ship',o.fulfillment_method,o.tracking_number,null,null,null,o.customer_update_note,'AI Tracking Intake: packing reconciled from courier status');
  end if;
  if sid is null then
   select id into sid from public.fulfillment_shipments_v2 where order_id=o.id and parcel_number=1;
   if sid is null then sid:=public.fulfillment_create_parcel_v2(o.id,1);end if;
  end if;
  select * into s from public.fulfillment_shipments_v2 where id=sid for update;
  if s.status='needs_waybill' then
   perform public.fulfillment_action_v2(o.id,'waybill',sid,s.jt_order_number,null,null);
  end if;
  select * into s from public.fulfillment_shipments_v2 where id=sid;
  if s.status='awaiting_pickup' then perform public.fulfillment_action_v2(o.id,'pickup',sid);end if;
  select * into s from public.fulfillment_shipments_v2 where id=sid;
  if s.status='awaiting_tracking' then
   perform public.fulfillment_action_v2(o.id,'ship',sid,null,ref,null);
  elsif s.status in ('shipped','delivered') and nullif(trim(s.tracking_number),'') is null then
   perform public.shipment_followup_action_v1(o.id,sid,'tracking',null,null,ref,null);
  else raise exception 'Parcel status changed; refresh matches';end if;
 else raise exception 'Order status requires manual review';end if;
 if p_account is not null then
  perform public.shipment_followup_action_v1(o.id,sid,'account',p_account,s.jt_order_number,null,null);
 end if;
 perform public.fulfillment_log_v2(o.id,sid,'ai_tracking_intake_reconciled',before_status,(select status from public.orders where id=o.id),jsonb_build_object('awb',ref,'reported_courier_status',p_courier_status,'source','staff reviewed J&T screenshot','timestamps','reconciliation time, not actual courier scan time','booking_number_not_inferred',true));
 insert into shipment_followup_private.events(key,order_id,action,actor_id,actor_name,details)
 values(case when sid is null then 'o:'||o.id::text else 's:'||sid::text end,o.id,'tracking',auth.uid(),coalesce(public.fulfillment_actor_name_v2(),'Staff'),jsonb_build_object('tracking',ref,'source','AI Tracking Intake'));
 return jsonb_build_object('already_recorded',false,'order_id',o.id,'shipment_id',sid,'status',(select status from public.orders where id=o.id),'parcel_status',(select status from public.fulfillment_shipments_v2 where id=sid));
end $$;
revoke all on function public.ai_tracking_search_v1(text,text),public.ai_tracking_confirm_v1(uuid,uuid,text,text,uuid) from public,anon,authenticated;
grant execute on function public.ai_tracking_search_v1(text,text),public.ai_tracking_confirm_v1(uuid,uuid,text,text,uuid) to authenticated;
