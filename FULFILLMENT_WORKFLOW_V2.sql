-- 2FLY NUMBERS Fulfillment Workflow V2
-- ADDITIVE/STAGING FIRST. Do not run on production until the V2 frontend is validated.
-- Preserves existing orders, payments, inventory, tracking, and historical records.

begin;

create sequence if not exists public.fulfillment_shipment_seq_v2;

create table if not exists public.fulfillment_order_state_v2 (
  order_id uuid primary key references public.orders(id) on delete restrict,
  listed_at timestamptz,
  listed_by uuid,
  listed_name text,
  on_hold boolean not null default false,
  hold_reason text,
  hold_at timestamptz,
  hold_by uuid,
  hold_name text,
  hold_released_at timestamptz,
  hold_released_by uuid,
  hold_released_name text,
  invoice_sent_at timestamptz,
  invoice_sent_by uuid,
  invoice_sent_name text,
  updated_at timestamptz not null default now()
);

create table if not exists public.fulfillment_shipments_v2 (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete restrict,
  parcel_number integer not null check (parcel_number > 0),
  shipment_id text not null unique,
  status text not null default 'needs_waybill'
    check (status in ('needs_waybill','awaiting_pickup','awaiting_tracking','shipped','delivered')),
  historical_import boolean not null default false,
  jt_order_number text,
  tracking_number text,
  waybill_storage_path text,
  waybill_uploaded_at timestamptz,
  waybill_uploaded_by uuid,
  waybill_uploaded_name text,
  waybill_at timestamptz,
  waybill_by uuid,
  waybill_name text,
  pickup_at timestamptz,
  pickup_by uuid,
  pickup_name text,
  shipped_at timestamptz,
  shipped_by uuid,
  shipped_name text,
  delivered_at timestamptz,
  delivered_by uuid,
  delivered_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(order_id, parcel_number)
);

create table if not exists public.fulfillment_events_v2 (
  id bigint generated always as identity primary key,
  order_id uuid not null references public.orders(id) on delete restrict,
  shipment_row_id uuid references public.fulfillment_shipments_v2(id) on delete restrict,
  action text not null,
  previous_status text,
  new_status text,
  actor_user_id uuid,
  actor_name text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists fulfillment_shipments_v2_order_idx on public.fulfillment_shipments_v2(order_id);
create index if not exists fulfillment_shipments_v2_status_idx on public.fulfillment_shipments_v2(status, created_at);
create index if not exists fulfillment_shipments_v2_tracking_idx on public.fulfillment_shipments_v2(tracking_number);
create index if not exists fulfillment_shipments_v2_jt_order_idx on public.fulfillment_shipments_v2(jt_order_number);
create index if not exists fulfillment_events_v2_order_idx on public.fulfillment_events_v2(order_id, created_at desc);

alter table public.fulfillment_order_state_v2 enable row level security;
alter table public.fulfillment_shipments_v2 enable row level security;
alter table public.fulfillment_events_v2 enable row level security;

revoke all on public.fulfillment_order_state_v2 from public, anon, authenticated;
revoke all on public.fulfillment_shipments_v2 from public, anon, authenticated;
revoke all on public.fulfillment_events_v2 from public, anon, authenticated;

grant select on public.fulfillment_order_state_v2 to authenticated;
grant select on public.fulfillment_shipments_v2 to authenticated;
grant select on public.fulfillment_events_v2 to authenticated;

create or replace function public.fulfillment_can_v2(p_permission text)
returns boolean
language sql stable security definer
set search_path=public,pg_temp
as $$
  select coalesce((
    select p.active and (
      p.role::text in ('owner','admin') or
      coalesce((to_jsonb(public.get_daily_ops_permissions_v14())->>p_permission)::boolean,false)
    )
    from public.profiles p
    where p.user_id=auth.uid()
  ),false);
$$;

revoke all on function public.fulfillment_can_v2(text) from public,anon;
grant execute on function public.fulfillment_can_v2(text) to authenticated;

drop policy if exists fulfillment_order_state_read_v2 on public.fulfillment_order_state_v2;
create policy fulfillment_order_state_read_v2 on public.fulfillment_order_state_v2
for select to authenticated
using (public.fulfillment_can_v2('edit_orders') or public.fulfillment_can_v2('update_tracking'));

drop policy if exists fulfillment_shipments_read_v2 on public.fulfillment_shipments_v2;
create policy fulfillment_shipments_read_v2 on public.fulfillment_shipments_v2
for select to authenticated
using (public.fulfillment_can_v2('edit_orders') or public.fulfillment_can_v2('update_tracking'));

drop policy if exists fulfillment_events_read_v2 on public.fulfillment_events_v2;
create policy fulfillment_events_read_v2 on public.fulfillment_events_v2
for select to authenticated
using (public.fulfillment_can_v2('edit_orders') or public.fulfillment_can_v2('update_tracking'));

create or replace function public.fulfillment_actor_name_v2()
returns text
language sql stable security definer
set search_path=public,pg_temp
as $$
  select coalesce(nullif(full_name,''),email,'Staff')
  from public.profiles
  where user_id=auth.uid();
$$;

revoke all on function public.fulfillment_actor_name_v2() from public,anon,authenticated;

create or replace function public.fulfillment_next_id_v2()
returns text
language plpgsql security definer
set search_path=public,pg_temp
as $$
declare n bigint;
begin
  n:=nextval('public.fulfillment_shipment_seq_v2');
  return '2FLY-SHP-'||lpad(n::text,greatest(6,length(n::text)),'0');
end;
$$;

revoke all on function public.fulfillment_next_id_v2() from public,anon,authenticated;

create or replace function public.fulfillment_log_v2(
  p_order_id uuid,
  p_shipment_row_id uuid,
  p_action text,
  p_previous_status text default null,
  p_new_status text default null,
  p_details jsonb default '{}'::jsonb
) returns void
language plpgsql security definer
set search_path=public,pg_temp
as $$
begin
  insert into public.fulfillment_events_v2(
    order_id,shipment_row_id,action,previous_status,new_status,
    actor_user_id,actor_name,details
  ) values (
    p_order_id,p_shipment_row_id,p_action,p_previous_status,p_new_status,
    auth.uid(),coalesce(public.fulfillment_actor_name_v2(),'System'),coalesce(p_details,'{}'::jsonb)
  );
end;
$$;

revoke all on function public.fulfillment_log_v2(uuid,uuid,text,text,text,jsonb) from public,anon,authenticated;

create or replace function public.fulfillment_create_parcel_v2(p_order_id uuid,p_parcel_number integer)
returns uuid
language plpgsql security definer
set search_path=public,pg_temp
as $$
declare sid uuid;
begin
  insert into public.fulfillment_shipments_v2(order_id,parcel_number,shipment_id)
  values(p_order_id,p_parcel_number,public.fulfillment_next_id_v2())
  on conflict(order_id,parcel_number) do update set updated_at=now()
  returning id into sid;
  return sid;
end;
$$;

revoke all on function public.fulfillment_create_parcel_v2(uuid,integer) from public,anon,authenticated;

create or replace function public.fulfillment_set_parcel_count_v2(p_order_id uuid,p_count integer)
returns void
language plpgsql security definer
set search_path=public,pg_temp
as $$
declare
  o public.orders%rowtype;
  current_count integer;
  n integer;
begin
  if auth.uid() is null or not (public.fulfillment_can_v2('edit_orders') or public.fulfillment_can_v2('update_tracking')) then
    raise exception 'Permission denied';
  end if;
  if p_count is null or p_count < 1 or p_count > 20 then raise exception 'Parcel count must be between 1 and 20'; end if;

  select * into o from public.orders where id=p_order_id for update;
  if not found then raise exception 'Order not found'; end if;
  if regexp_replace(lower(coalesce(o.fulfillment_method::text,'')),'[^a-z0-9]','','g') not in ('jnt','jt') then
    raise exception 'Multiple parcels are only available for J&T orders';
  end if;
  if o.status::text not in ('ready_to_ship','shipped') then raise exception 'Order must be packed first'; end if;

  if exists(
    select 1 from public.fulfillment_shipments_v2
    where order_id=p_order_id and status<>'needs_waybill'
  ) then raise exception 'Parcel count cannot change after waybill work has started'; end if;

  select count(*) into current_count from public.fulfillment_shipments_v2 where order_id=p_order_id;
  if current_count < p_count then
    for n in current_count+1..p_count loop
      perform public.fulfillment_create_parcel_v2(p_order_id,n);
    end loop;
  elsif current_count > p_count then
    delete from public.fulfillment_shipments_v2
    where order_id=p_order_id and parcel_number>p_count and status='needs_waybill';
  end if;

  perform public.fulfillment_log_v2(p_order_id,null,'parcel_count_changed',current_count::text,p_count::text,jsonb_build_object('parcel_count',p_count));
end;
$$;

revoke all on function public.fulfillment_set_parcel_count_v2(uuid,integer) from public,anon;
grant execute on function public.fulfillment_set_parcel_count_v2(uuid,integer) to authenticated;

create or replace function public.fulfillment_action_v2(
  p_order_id uuid,
  p_action text,
  p_shipment_row_id uuid default null,
  p_jt_order_number text default null,
  p_tracking_number text default null,
  p_hold_reason text default null
) returns jsonb
language plpgsql security definer
set search_path=public,pg_temp
as $$
declare
  o public.orders%rowtype;
  s public.fulfillment_shipments_v2%rowtype;
  actor text;
  old_status text;
  all_shipped boolean;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  actor:=coalesce(public.fulfillment_actor_name_v2(),'Staff');
  select * into o from public.orders where id=p_order_id for update;
  if not found then raise exception 'Order not found'; end if;

  if p_action='list' then
    if not public.fulfillment_can_v2('edit_orders') then raise exception 'Permission denied'; end if;
    if o.status::text not in ('confirmed','ready_to_pack') then raise exception 'Order is not waiting for packing'; end if;
    insert into public.fulfillment_order_state_v2(order_id,listed_at,listed_by,listed_name,updated_at)
    values(p_order_id,now(),auth.uid(),actor,now())
    on conflict(order_id) do update set
      listed_at=coalesce(fulfillment_order_state_v2.listed_at,excluded.listed_at),
      listed_by=coalesce(fulfillment_order_state_v2.listed_by,excluded.listed_by),
      listed_name=coalesce(fulfillment_order_state_v2.listed_name,excluded.listed_name),
      updated_at=now();
    perform public.fulfillment_log_v2(p_order_id,null,'listed_in_notebook',null,'listed','{}'::jsonb);
    return jsonb_build_object('ok',true,'action','list');
  end if;

  if p_action='hold' then
    if not public.fulfillment_can_v2('edit_orders') then raise exception 'Permission denied'; end if;
    if nullif(trim(coalesce(p_hold_reason,'')),'') is null then raise exception 'Hold reason is required'; end if;
    insert into public.fulfillment_order_state_v2(order_id,on_hold,hold_reason,hold_at,hold_by,hold_name,updated_at)
    values(p_order_id,true,trim(p_hold_reason),now(),auth.uid(),actor,now())
    on conflict(order_id) do update set
      on_hold=true,hold_reason=excluded.hold_reason,hold_at=excluded.hold_at,
      hold_by=excluded.hold_by,hold_name=excluded.hold_name,updated_at=now();
    perform public.fulfillment_log_v2(p_order_id,null,'placed_on_hold',null,'on_hold',jsonb_build_object('reason',trim(p_hold_reason)));
    return jsonb_build_object('ok',true,'action','hold');
  end if;

  if p_action='release_hold' then
    if not public.fulfillment_can_v2('edit_orders') then raise exception 'Permission denied'; end if;
    update public.fulfillment_order_state_v2 set
      on_hold=false,hold_released_at=now(),hold_released_by=auth.uid(),hold_released_name=actor,updated_at=now()
    where order_id=p_order_id;
    perform public.fulfillment_log_v2(p_order_id,null,'released_hold','on_hold',null,'{}'::jsonb);
    return jsonb_build_object('ok',true,'action','release_hold');
  end if;

  if p_action='invoice_sent' then
    if not (public.fulfillment_can_v2('edit_orders') or public.fulfillment_can_v2('update_tracking')) then raise exception 'Permission denied'; end if;
    if o.status::text not in ('shipped','delivered') then raise exception 'Invoice can only be confirmed after shipment'; end if;
    insert into public.fulfillment_order_state_v2(order_id,invoice_sent_at,invoice_sent_by,invoice_sent_name,updated_at)
    values(p_order_id,now(),auth.uid(),actor,now())
    on conflict(order_id) do update set
      invoice_sent_at=coalesce(fulfillment_order_state_v2.invoice_sent_at,excluded.invoice_sent_at),
      invoice_sent_by=coalesce(fulfillment_order_state_v2.invoice_sent_by,excluded.invoice_sent_by),
      invoice_sent_name=coalesce(fulfillment_order_state_v2.invoice_sent_name,excluded.invoice_sent_name),
      updated_at=now();
    perform public.fulfillment_log_v2(p_order_id,null,'invoice_sent',null,'invoice_sent','{}'::jsonb);
    return jsonb_build_object('ok',true,'action','invoice_sent');
  end if;

  if not public.fulfillment_can_v2('update_tracking') then raise exception 'Permission denied'; end if;
  if p_shipment_row_id is null then raise exception 'Shipment is required'; end if;

  select * into s from public.fulfillment_shipments_v2
  where id=p_shipment_row_id and order_id=p_order_id for update;
  if not found then raise exception 'Shipment not found'; end if;
  old_status:=s.status;

  if p_action='waybill' then
    if s.status<>'needs_waybill' then raise exception 'Shipment is not waiting for a waybill'; end if;
    update public.fulfillment_shipments_v2 set
      status='awaiting_pickup',jt_order_number=nullif(trim(coalesce(p_jt_order_number,'')),''),
      waybill_at=now(),waybill_by=auth.uid(),waybill_name=actor,updated_at=now()
    where id=s.id;
    perform public.fulfillment_log_v2(p_order_id,s.id,'waybill_created',old_status,'awaiting_pickup',
      jsonb_build_object('jt_order_number',nullif(trim(coalesce(p_jt_order_number,'')),'')));
    return jsonb_build_object('ok',true,'status','awaiting_pickup');
  elsif p_action='pickup' then
    if s.status<>'awaiting_pickup' then raise exception 'Create the waybill first'; end if;
    update public.fulfillment_shipments_v2 set
      status='awaiting_tracking',pickup_at=now(),pickup_by=auth.uid(),pickup_name=actor,updated_at=now()
    where id=s.id;
    perform public.fulfillment_log_v2(p_order_id,s.id,'pickup_confirmed',old_status,'awaiting_tracking','{}'::jsonb);
    return jsonb_build_object('ok',true,'status','awaiting_tracking');
  elsif p_action='ship' then
    if s.status<>'awaiting_tracking' then raise exception 'Confirm physical J&T pickup first'; end if;
    if nullif(trim(coalesce(p_tracking_number,'')),'') is null then raise exception 'Actual J&T tracking number is required'; end if;
    update public.fulfillment_shipments_v2 set
      status='shipped',tracking_number=trim(p_tracking_number),
      shipped_at=now(),shipped_by=auth.uid(),shipped_name=actor,updated_at=now()
    where id=s.id;
    perform public.fulfillment_log_v2(p_order_id,s.id,'tracking_saved_and_shipped',old_status,'shipped',
      jsonb_build_object('tracking_number',trim(p_tracking_number)));

    select bool_and(status in ('shipped','delivered')) into all_shipped
    from public.fulfillment_shipments_v2 where order_id=p_order_id;

    if coalesce(all_shipped,false) then
      perform public.update_order_operations_v14(
        p_order_id=>p_order_id,
        p_status=>'shipped',
        p_fulfillment_method=>o.fulfillment_method,
        p_tracking_number=>coalesce(
          (select tracking_number from public.fulfillment_shipments_v2 where order_id=p_order_id order by parcel_number limit 1),
          o.tracking_number
        ),
        p_actual_courier_cost=>case when o.courier_cost_finalized then o.actual_courier_cost else null end,
        p_shipped_date=>current_date,
        p_delivered_date=>null,
        p_customer_update_note=>coalesce(o.customer_update_note,''),
        p_status_note=>'All J&T parcels shipped from Shipment Management'
      );
    end if;
    return jsonb_build_object('ok',true,'status','shipped','all_shipped',coalesce(all_shipped,false));
  else
    raise exception 'Unknown fulfillment action';
  end if;
end;
$$;

revoke all on function public.fulfillment_action_v2(uuid,text,uuid,text,text,text) from public,anon;
grant execute on function public.fulfillment_action_v2(uuid,text,uuid,text,text,text) to authenticated;

create or replace function public.fulfillment_attach_waybill_v2(
  p_shipment_row_id uuid,
  p_storage_path text
) returns void
language plpgsql security definer
set search_path=public,pg_temp
as $
declare s public.fulfillment_shipments_v2%rowtype; actor text;
begin
  if auth.uid() is null or not public.fulfillment_can_v2('update_tracking') then raise exception 'Permission denied'; end if;
  if nullif(trim(coalesce(p_storage_path,'')),'') is null then raise exception 'Storage path is required'; end if;
  actor:=coalesce(public.fulfillment_actor_name_v2(),'Staff');
  select * into s from public.fulfillment_shipments_v2 where id=p_shipment_row_id for update;
  if not found then raise exception 'Shipment not found'; end if;
  update public.fulfillment_shipments_v2 set
    waybill_storage_path=trim(p_storage_path),
    waybill_uploaded_at=now(),
    waybill_uploaded_by=auth.uid(),
    waybill_uploaded_name=actor,
    updated_at=now()
  where id=s.id;
  perform public.fulfillment_log_v2(s.order_id,s.id,'waybill_file_uploaded',s.status,s.status,
    jsonb_build_object('storage_path',trim(p_storage_path)));
end;
$;

revoke all on function public.fulfillment_attach_waybill_v2(uuid,text) from public,anon;
grant execute on function public.fulfillment_attach_waybill_v2(uuid,text) to authenticated;

create or replace function public.fulfillment_bulk_action_v2(p_shipment_ids uuid[],p_action text)
returns integer
language plpgsql security definer
set search_path=public,pg_temp
as $$
declare sid uuid; row_count integer:=0; oid uuid;
begin
  if p_action not in ('waybill','pickup') then raise exception 'Unsupported bulk action'; end if;
  foreach sid in array coalesce(p_shipment_ids,'{}'::uuid[]) loop
    select order_id into oid from public.fulfillment_shipments_v2 where id=sid;
    if oid is null then continue; end if;
    perform public.fulfillment_action_v2(oid,p_action,sid,null,null,null);
    row_count:=row_count+1;
  end loop;
  return row_count;
end;
$$;

revoke all on function public.fulfillment_bulk_action_v2(uuid[],text) from public,anon;
grant execute on function public.fulfillment_bulk_action_v2(uuid[],text) to authenticated;

create or replace function public.fulfillment_bulk_tracking_v2(p_rows jsonb)
returns integer
language plpgsql security definer
set search_path=public,pg_temp
as $$
declare x jsonb; row_count integer:=0; sid uuid; oid uuid; tracking text;
begin
  if jsonb_typeof(coalesce(p_rows,'[]'::jsonb))<>'array' then raise exception 'Rows must be an array'; end if;
  for x in select * from jsonb_array_elements(p_rows) loop
    sid:=(x->>'shipment_id')::uuid;
    tracking:=nullif(trim(x->>'tracking_number'),'');
    select order_id into oid from public.fulfillment_shipments_v2 where id=sid;
    if oid is null or tracking is null then continue; end if;
    perform public.fulfillment_action_v2(oid,'ship',sid,null,tracking,null);
    row_count:=row_count+1;
  end loop;
  return row_count;
end;
$$;

revoke all on function public.fulfillment_bulk_tracking_v2(jsonb) from public,anon;
grant execute on function public.fulfillment_bulk_tracking_v2(jsonb) to authenticated;

create or replace function public.fulfillment_bulk_invoice_v2(p_order_ids uuid[])
returns integer
language plpgsql security definer
set search_path=public,pg_temp
as $$
declare oid uuid; row_count integer:=0;
begin
  foreach oid in array coalesce(p_order_ids,'{}'::uuid[]) loop
    perform public.fulfillment_action_v2(oid,'invoice_sent',null,null,null,null);
    row_count:=row_count+1;
  end loop;
  return row_count;
end;
$$;

revoke all on function public.fulfillment_bulk_invoice_v2(uuid[]) from public,anon;
grant execute on function public.fulfillment_bulk_invoice_v2(uuid[]) to authenticated;

create or replace function public.fulfillment_order_guard_v2()
returns trigger
language plpgsql security definer
set search_path=public,pg_temp
as $$
begin
  if tg_op='UPDATE' and new.status::text='packing' and old.status::text is distinct from 'packing' then
    if not exists(select 1 from public.fulfillment_order_state_v2 s where s.order_id=new.id and s.listed_at is not null) then
      raise exception 'Confirm Already Listed in Notebook before starting packing.';
    end if;
    if exists(select 1 from public.fulfillment_order_state_v2 s where s.order_id=new.id and s.on_hold) then
      raise exception 'Release this order from Needs Attention before packing.';
    end if;
  end if;

  if tg_op='UPDATE'
     and new.status::text='ready_to_ship'
     and old.status::text is distinct from 'ready_to_ship'
     and regexp_replace(lower(coalesce(new.fulfillment_method::text,'')),'[^a-z0-9]','','g') in ('jnt','jt') then
    if not exists(select 1 from public.fulfillment_shipments_v2 s where s.order_id=new.id) then
      perform public.fulfillment_create_parcel_v2(new.id,1);
    end if;
  end if;

  if tg_op='UPDATE'
     and new.status::text='shipped'
     and old.status::text is distinct from 'shipped'
     and regexp_replace(lower(coalesce(new.fulfillment_method::text,'')),'[^a-z0-9]','','g') in ('jnt','jt') then
    if exists(select 1 from public.fulfillment_shipments_v2 s where s.order_id=new.id and s.status not in ('shipped','delivered')) then
      raise exception 'Every J&T parcel must have pickup confirmation and actual tracking before the order can be fully shipped.';
    end if;
  end if;

  if tg_op='UPDATE' and new.status::text='delivered' and old.status::text is distinct from 'delivered' then
    update public.fulfillment_shipments_v2 set
      status='delivered',delivered_at=coalesce(delivered_at,now()),
      delivered_by=coalesce(delivered_by,auth.uid()),
      delivered_name=coalesce(delivered_name,public.fulfillment_actor_name_v2()),
      updated_at=now()
    where order_id=new.id and status='shipped';
  end if;

  return new;
end;
$$;

revoke all on function public.fulfillment_order_guard_v2() from public,anon,authenticated;
drop trigger if exists fulfillment_order_guard_v2 on public.orders;
create trigger fulfillment_order_guard_v2
after insert or update of status,fulfillment_method on public.orders
for each row execute function public.fulfillment_order_guard_v2();

-- Existing ready-to-ship and historical shipped/delivered J&T orders receive one
-- internal shipment row so universal search includes existing history.
-- We do NOT invent waybill, pickup, shipped, or delivered timestamps.
insert into public.fulfillment_shipments_v2(order_id,parcel_number,shipment_id,status,tracking_number,historical_import)
select
  o.id,
  1,
  public.fulfillment_next_id_v2(),
  case
    when o.status::text='delivered' then 'delivered'
    when o.status::text='shipped' then 'shipped'
    else 'needs_waybill'
  end,
  nullif(trim(coalesce(o.tracking_number::text,'')),''),
  o.status::text in ('shipped','delivered')
from public.orders o
where o.status::text in ('ready_to_ship','shipped','delivered')
  and regexp_replace(lower(coalesce(o.fulfillment_method::text,'')),'[^a-z0-9]','','g') in ('jnt','jt')
  and not exists(select 1 from public.fulfillment_shipments_v2 s where s.order_id=o.id)
on conflict(order_id,parcel_number) do nothing;

create or replace function public.enforce_max_five_order_payments_v2()
returns trigger
language plpgsql security definer
set search_path=public,pg_temp
as $
declare active_count integer;
begin
  select count(*) into active_count
  from public.payments
  where order_id=new.order_id
    and coalesce(status::text,'')<>'rejected';

  if active_count >= 5 then
    raise exception 'Maximum 5 active payment records per order';
  end if;

  if lower(coalesce(new.payment_method::text,''))='gcash'
     and nullif(trim(coalesce(new.reference_number::text,'')),'') is not null
     and exists(
       select 1 from public.payments p
       where coalesce(p.status::text,'')<>'rejected'
         and lower(coalesce(p.payment_method::text,''))='gcash'
         and regexp_replace(lower(coalesce(p.reference_number::text,'')),'[^a-z0-9]','','g')
             =regexp_replace(lower(new.reference_number::text),'[^a-z0-9]','','g')
     ) then
    raise exception 'This GCash reference number is already used on another payment';
  end if;

  return new;
end;
$;

revoke all on function public.enforce_max_five_order_payments_v2() from public,anon,authenticated;
drop trigger if exists enforce_max_five_order_payments_v2 on public.payments;
create trigger enforce_max_five_order_payments_v2
before insert on public.payments
for each row execute function public.enforce_max_five_order_payments_v2();

create or replace view public.v_fulfillment_shipments_v2
with (security_invoker=true)
as
select
  s.*,
  o.order_number,
  o.customer_name,
  o.phone,
  o.address,
  o.order_date,
  o.created_at as order_created_at,
  o.status as order_status,
  o.fulfillment_method,
  o.total_quantity,
  o.total_due,
  st.listed_at,
  st.listed_name,
  st.on_hold,
  st.hold_reason,
  st.invoice_sent_at,
  st.invoice_sent_name
from public.fulfillment_shipments_v2 s
join public.orders o on o.id=s.order_id
left join public.fulfillment_order_state_v2 st on st.order_id=o.id;

grant select on public.v_fulfillment_shipments_v2 to authenticated;

notify pgrst,'reload schema';
commit;
