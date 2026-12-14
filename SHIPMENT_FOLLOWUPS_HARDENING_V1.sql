create or replace function public.shipment_followup_list_v1(p_scope text default 'active',p_status text default 'all',p_account text default 'all',p_search text default '',p_from date default null,p_to date default null,p_offset int default 0)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
 if auth.uid() is null or not public.fulfillment_can_v2('update_tracking') then raise exception 'Permission denied';end if;
 if length(coalesce(p_search,''))>150 or p_offset<0 or p_offset>200000 then raise exception 'Invalid filter';end if;
 with scoped as materialized (
  select * from shipment_followup_private.queue q
  where (p_scope='all' or (p_scope='active' and not q.historical_review) or (p_scope='historical' and q.historical_review) or (p_scope='current' and q.ops_scope='current'))
  and (p_account='all' or (p_account='unknown' and q.account_id is null) or q.account_id::text=p_account)
  and (coalesce(p_search,'')='' or strpos(lower(concat_ws(' ',q.customer_name,q.phone,q.order_number,q.tracking,q.booking_ref,q.shipment_number,q.order_id::text)),lower(trim(p_search)))>0)
  and (p_from is null or q.order_date>=p_from) and (p_to is null or q.order_date<=p_to)
 ), filtered as materialized (
  select * from scoped q where (p_status='all' and followup_status<>'updated') or p_status=followup_status or (p_status='updated_today' and followup_status='updated' and (notified_at at time zone 'Asia/Manila')::date=public.manila_today()) or (p_status='overdue' and overdue) or (p_status='unknown' and account_id is null and followup_status<>'updated')
 ), page as (
  select * from filtered order by overdue desc,since_at asc,key offset p_offset limit 50
 )
 select jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(page) order by overdue desc,since_at,key) from page),'[]'::jsonb),
 'total',(select count(*) from filtered),
 'counts',(select jsonb_build_object('missing_tracking',count(*) filter(where followup_status='missing_tracking'),'tracking_update',count(*) filter(where followup_status='tracking_update'),'overdue',count(*) filter(where overdue),'unknown',count(*) filter(where account_id is null and followup_status<>'updated'),'updated_today',count(*) filter(where followup_status='updated' and (notified_at at time zone 'Asia/Manila')::date=public.manila_today()),'open',count(*) filter(where followup_status<>'updated')) from scoped))
 into result;
 return result;
end $$;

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
   update public.fulfillment_shipments_v2 set tracking_number=ref,updated_at=now() where id=s.id;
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
 elsif p_action='reopen' then
  update shipment_followup_private.records set notified_at=null,notified_by=null,notified_name=null,notified_tracking=null,updated_at=now() where key=k;
 else raise exception 'Invalid action';end if;
 insert into shipment_followup_private.events(key,order_id,action,actor_id,actor_name,details)
 values(k,p_order_id,p_action,auth.uid(),actor,jsonb_strip_nulls(jsonb_build_object('account_id',p_account,'booking',p_booking,'tracking',ref,'previous_tracking',prior,'note',p_note)));
 return public.shipment_followup_record_v1(p_order_id,p_shipment_id);
end $$;
