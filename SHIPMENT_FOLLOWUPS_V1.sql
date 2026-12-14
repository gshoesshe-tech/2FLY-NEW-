-- Shipment Follow-ups V1. Additive metadata, no payment or packing changes.
create schema if not exists shipment_followup_private;
revoke all on schema shipment_followup_private from public,anon,authenticated;
create table shipment_followup_private.accounts(
 id uuid primary key default gen_random_uuid(),label text not null check(length(trim(label)) between 1 and 80),active boolean not null default true,
 created_at timestamptz not null default now(),created_by uuid not null
);
create unique index shipment_followup_account_label on shipment_followup_private.accounts(lower(trim(label)));
create table shipment_followup_private.records(
 key text primary key,order_id uuid not null references public.orders(id) on delete cascade,
 shipment_id uuid references public.fulfillment_shipments_v2(id) on delete cascade,
 account_id uuid references shipment_followup_private.accounts(id),booking_ref text,
 checked_at timestamptz,checked_by uuid,checked_name text,check_note text,
 notified_at timestamptz,notified_by uuid,notified_name text,notified_tracking text,
 updated_at timestamptz not null default now(),
 check(key=case when shipment_id is null then 'o:'||order_id::text else 's:'||shipment_id::text end)
);
create index shipment_followup_records_order on shipment_followup_private.records(order_id);
create table shipment_followup_private.events(
 id bigint generated always as identity primary key,key text not null,order_id uuid not null,
 action text not null,actor_id uuid not null,actor_name text not null,details jsonb not null default '{}',created_at timestamptz not null default now()
);
create index shipment_followup_event_day on shipment_followup_private.events(created_at);
alter table shipment_followup_private.accounts enable row level security;
alter table shipment_followup_private.records enable row level security;
alter table shipment_followup_private.events enable row level security;
revoke all on all tables in schema shipment_followup_private from public,anon,authenticated;

create view shipment_followup_private.queue as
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
 r.checked_at,r.checked_name,r.check_note,r.notified_at,r.notified_name,r.notified_tracking,
 case when b.stage='needs_waybill' then 'needs_waybill'
 when b.stage='awaiting_pickup' then 'awaiting_pickup'
 when b.stage in ('check_shipment','check_order') then b.stage
 when b.tracking is null or b.stage='awaiting_tracking' then 'missing_tracking'
 when r.notified_at is not null and r.notified_tracking=b.tracking then 'updated'
 else 'tracking_update' end followup_status
 from base b left join shipment_followup_private.records r on r.key=b.key
 left join shipment_followup_private.accounts a on a.id=r.account_id
)
select *, (since_at<=now()-interval '48 hours' and followup_status<>'updated') overdue
from joined;

create function public.shipment_followup_accounts_v1() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if auth.uid() is null or not public.fulfillment_can_v2('update_tracking') then raise exception 'Permission denied';end if;
 return coalesce((select jsonb_agg(jsonb_build_object('id',id,'label',label,'active',active) order by active desc,label) from shipment_followup_private.accounts),'[]'::jsonb);
end $$;
create function public.shipment_followup_account_save_v1(p_id uuid,p_label text,p_active boolean default true) returns uuid
language plpgsql security definer set search_path='' as $$
declare out_id uuid;
begin
 if auth.uid() is null or public.current_app_role() not in ('owner','admin') or not public.fulfillment_can_v2('update_tracking') then raise exception 'Management permission required';end if;
 if p_label is null or length(trim(p_label)) not between 1 and 80 then raise exception 'Enter a short account label';end if;
 if p_id is null then insert into shipment_followup_private.accounts(label,active,created_by) values(trim(p_label),coalesce(p_active,true),auth.uid()) returning id into out_id;
 else update shipment_followup_private.accounts set label=trim(p_label),active=coalesce(p_active,true) where id=p_id returning id into out_id;end if;
 if out_id is null then raise exception 'Account not found';end if;
 return out_id;
end $$;

-- All list reads use one narrow authorization gate, no anonymous table access.
create function public.shipment_followup_list_v1(p_scope text default 'active',p_status text default 'all',p_account text default 'all',p_search text default '',p_from date default null,p_to date default null,p_offset int default 0)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
 if auth.uid() is null or not public.fulfillment_can_v2('update_tracking') then raise exception 'Permission denied';end if;
 if length(coalesce(p_search,''))>150 or p_offset<0 or p_offset>200000 then raise exception 'Invalid filter';end if;
 with scoped as materialized (
  select * from shipment_followup_private.queue q
  where (p_scope='all' or (p_scope='active' and not q.historical_review) or (p_scope='historical' and q.historical_review) or (p_scope='current' and q.ops_scope='current'))
  and (p_account='all' or (p_account='unknown' and q.account_id is null) or q.account_id::text=p_account)
  and (coalesce(p_search,'')='' or strpos(lower(concat_ws(' ',q.customer_name,q.phone,q.order_number,q.tracking,q.booking_ref,q.shipment_number)),lower(trim(p_search)))>0)
  and (p_from is null or q.order_date>=p_from) and (p_to is null or q.order_date<=p_to)
 ), filtered as materialized (
  select * from scoped q where (p_status='all' and followup_status<>'updated') or p_status=followup_status or (p_status='overdue' and overdue) or (p_status='unknown' and account_id is null and followup_status<>'updated')
 ), page as (
  select * from filtered order by overdue desc,since_at asc,key offset p_offset limit 50
 )
 select jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(page) order by overdue desc,since_at,key) from page),'[]'::jsonb),
 'total',(select count(*) from filtered),
 'counts',(select jsonb_build_object('missing_tracking',count(*) filter(where followup_status='missing_tracking'),'tracking_update',count(*) filter(where followup_status='tracking_update'),'overdue',count(*) filter(where overdue),'unknown',count(*) filter(where account_id is null and followup_status<>'updated'),'updated_today',count(*) filter(where followup_status='updated' and (notified_at at time zone 'Asia/Manila')::date=public.manila_today()),'open',count(*) filter(where followup_status<>'updated')) from scoped))
 into result;
 return result;
end $$;
create function public.shipment_followup_record_v1(p_order_id uuid,p_shipment_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare r jsonb;
begin
 if auth.uid() is null or not public.fulfillment_can_v2('update_tracking') then raise exception 'Permission denied';end if;
 select to_jsonb(q) into r from shipment_followup_private.queue q where q.order_id=p_order_id and q.shipment_id is not distinct from p_shipment_id;
 if r is null then raise exception 'J&T shipment not found';end if;
 return r;
end $$;

-- One mutation endpoint, row lock then current-state recheck. Copying text never counts as sent.
create function public.shipment_followup_action_v1(p_order_id uuid,p_shipment_id uuid,p_action text,p_account uuid default null,p_booking text default null,p_tracking text default null,p_note text default null)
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

create function public.shipment_followup_report_v1(p_date date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
 if auth.uid() is null or not public.fulfillment_can_v2('update_tracking') then raise exception 'Permission denied';end if;
 select coalesce(jsonb_agg(to_jsonb(r) order by r.notified desc,r.actor_name),'[]'::jsonb) into result from (
 select actor_name, count(distinct key) filter(where action='check') checked,count(distinct key) filter(where action='tracking') tracking_saved,
 count(distinct key) filter(where action='notified') notified,count(distinct key) filter(where action='waybill') booked
 from shipment_followup_private.events where (created_at at time zone 'Asia/Manila')::date=p_date group by actor_id,actor_name
 ) r;
 return result;
end $$;
revoke all on function public.shipment_followup_accounts_v1(),public.shipment_followup_account_save_v1(uuid,text,boolean),public.shipment_followup_list_v1(text,text,text,text,date,date,int),public.shipment_followup_record_v1(uuid,uuid),public.shipment_followup_action_v1(uuid,uuid,text,uuid,text,text,text),public.shipment_followup_report_v1(date) from public,anon,authenticated;
grant execute on function public.shipment_followup_accounts_v1(),public.shipment_followup_account_save_v1(uuid,text,boolean),public.shipment_followup_list_v1(text,text,text,text,date,date,int),public.shipment_followup_record_v1(uuid,uuid),public.shipment_followup_action_v1(uuid,uuid,text,uuid,text,text,text),public.shipment_followup_report_v1(date) to authenticated;
