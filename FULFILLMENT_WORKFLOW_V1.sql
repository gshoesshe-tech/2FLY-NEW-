
-- Run in the existing 2FLY Numbers Supabase SQL editor BEFORE merging frontend.
-- Additive migration. No order, payment, stock or tracking data is deleted.
begin;
create sequence if not exists public.fulfillment_shipment_seq_v1;
create table if not exists public.fulfillment_workflow_v1 (
  order_id uuid primary key references public.orders(id) on delete restrict,
  listed_at timestamptz,
  listed_by uuid,
  listed_name text,
  shipment_id text unique,
  shipment_created_at timestamptz,
  waybill_at timestamptz,
  waybill_by uuid,
  waybill_name text,
  jt_order_number text,
  pickup_at timestamptz,
  pickup_by uuid,
  pickup_name text
);
alter table public.fulfillment_workflow_v1 enable row level security;
revoke all on public.fulfillment_workflow_v1 from public, anon, authenticated;
grant select on public.fulfillment_workflow_v1 to authenticated;
create or replace function public.fulfillment_can_v1(p_permission text)
returns boolean language sql stable security definer set search_path=public,pg_temp as $$
  select coalesce((select p.active and
      (p.role::text in ('owner','admin') or
       coalesce((to_jsonb(public.get_daily_ops_permissions_v14())->>p_permission)::boolean,false))
    from public.profiles p where p.user_id=auth.uid()),false);
$$;
revoke all on function public.fulfillment_can_v1(text) from public, anon;
grant execute on function public.fulfillment_can_v1(text) to authenticated;
drop policy if exists fulfillment_read_v1 on public.fulfillment_workflow_v1;
create policy fulfillment_read_v1 on public.fulfillment_workflow_v1 for select to authenticated
  using ((public.fulfillment_can_v1('edit_orders') or public.fulfillment_can_v1('update_tracking'))
    and exists(select 1 from public.orders o where o.id=fulfillment_workflow_v1.order_id));
create or replace function public.fulfillment_next_id_v1()
returns text language plpgsql security definer set search_path=public,pg_temp as $$
declare n text;
begin
  n:=nextval('public.fulfillment_shipment_seq_v1')::text;
  return '2FLY-SHP-'||lpad(n,greatest(6,length(n)),'0');
end; $$;
revoke all on function public.fulfillment_next_id_v1() from public,anon,authenticated;
create or replace function public.fulfillment_order_hook_v1()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if tg_op='UPDATE' and new.status::text='packing' and old.status::text is distinct from 'packing' then
    if not exists(select 1 from public.fulfillment_workflow_v1 f where f.order_id=new.id and f.listed_at is not null) then
      raise exception 'Confirm Already Listed in Notebook before starting packing.';
    end if;
  end if;
  if tg_op='UPDATE' and new.status::text in ('shipped','delivered') and old.status::text not in ('shipped','delivered')
    and regexp_replace(lower(coalesce(new.fulfillment_method::text,'')),'[^a-z0-9]','','g') in ('jnt','jt') then
    if nullif(trim(coalesce(new.tracking_number::text,'')),'') is null then raise exception 'Enter the actual J&T tracking number after scan.'; end if;
    if not exists(select 1 from public.fulfillment_workflow_v1 f where f.order_id=new.id and f.pickup_at is not null) then
      raise exception 'Confirm physical J&T pickup in Waybill before marking shipped.';
    end if;
  end if;
  if new.status::text='ready_to_ship' and regexp_replace(lower(coalesce(new.fulfillment_method::text,'')),'[^a-z0-9]','','g') in ('jnt','jt') then
    if exists(select 1 from public.fulfillment_workflow_v1 f where f.order_id=new.id and f.shipment_id is not null) then return new; end if;
    insert into public.fulfillment_workflow_v1(order_id,shipment_id,shipment_created_at)
      values(new.id,public.fulfillment_next_id_v1(),now())
    on conflict(order_id) do update set
      shipment_id=coalesce(fulfillment_workflow_v1.shipment_id,excluded.shipment_id),
      shipment_created_at=coalesce(fulfillment_workflow_v1.shipment_created_at,excluded.shipment_created_at)
      where fulfillment_workflow_v1.shipment_id is null;
  end if;
  return new;
end; $$;
revoke all on function public.fulfillment_order_hook_v1() from public,anon,authenticated;
drop trigger if exists fulfillment_order_hook_v1 on public.orders;
create trigger fulfillment_order_hook_v1 after insert or update of status,fulfillment_method on public.orders
  for each row execute function public.fulfillment_order_hook_v1();
-- Existing ready-to-ship J&T orders get IDs; existing packing and historical
-- shipped/delivered orders retain their status. Do not invent pickup timestamps.
insert into public.fulfillment_workflow_v1(order_id,shipment_id,shipment_created_at)
select o.id,public.fulfillment_next_id_v1(),now() from public.orders o
where o.status::text='ready_to_ship' and regexp_replace(lower(coalesce(o.fulfillment_method::text,'')),'[^a-z0-9]','','g') in ('jnt','jt')
and not exists(select 1 from public.fulfillment_workflow_v1 f where f.order_id=o.id and f.shipment_id is not null)
on conflict(order_id) do update set shipment_id=excluded.shipment_id,shipment_created_at=excluded.shipment_created_at
where fulfillment_workflow_v1.shipment_id is null;
create or replace function public.fulfillment_action_v1(p_order_id uuid,p_action text,p_jt_order_number text default null)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare o public.orders%rowtype; f public.fulfillment_workflow_v1%rowtype; actor text; perm text;
begin
  if p_action is null or p_action not in ('list','waybill','pickup') then raise exception 'Unknown fulfillment action'; end if;
  perm:=case when p_action='list' then 'edit_orders' else 'update_tracking' end;
  if auth.uid() is null or not public.fulfillment_can_v1(perm) then raise exception 'Permission denied'; end if;
  select coalesce(nullif(full_name,''),email,'Staff') into actor from public.profiles where user_id=auth.uid();
  select * into o from public.orders where id=p_order_id for update;
  if not found then raise exception 'Order not found'; end if;
  if p_action='list' then
    if o.status::text not in ('confirmed','ready_to_pack') then raise exception 'Order is not waiting for packing'; end if;
    insert into public.fulfillment_workflow_v1(order_id,listed_at,listed_by,listed_name)
      values(p_order_id,now(),auth.uid(),actor)
    on conflict(order_id) do update set listed_at=excluded.listed_at,listed_by=excluded.listed_by,listed_name=excluded.listed_name
      where fulfillment_workflow_v1.listed_at is null;
    return;
  end if;
  if o.status::text<>'ready_to_ship' or regexp_replace(lower(coalesce(o.fulfillment_method::text,'')),'[^a-z0-9]','','g') not in ('jnt','jt') then
    raise exception 'Only packed J&T orders can enter the shipment queue';
  end if;
  select * into f from public.fulfillment_workflow_v1 where order_id=p_order_id for update;
  if not found or f.shipment_id is null then raise exception 'Shipment ID missing; contact the owner'; end if;
  if p_action='waybill' then
    update public.fulfillment_workflow_v1 set waybill_at=now(),waybill_by=auth.uid(),waybill_name=actor,
      jt_order_number=nullif(trim(p_jt_order_number),'')
      where order_id=p_order_id and waybill_at is null;
  else
    if f.waybill_at is null then raise exception 'Confirm waybill creation first'; end if;
    update public.fulfillment_workflow_v1 set pickup_at=now(),pickup_by=auth.uid(),pickup_name=actor
      where order_id=p_order_id and pickup_at is null;
  end if;
end; $$;
revoke all on function public.fulfillment_action_v1(uuid,text,text) from public,anon;
grant execute on function public.fulfillment_action_v1(uuid,text,text) to authenticated;
notify pgrst,'reload schema';
commit;
