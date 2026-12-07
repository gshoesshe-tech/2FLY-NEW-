-- 2FLY Current Ops Cutover V1
-- Clean-start boundary: 2026-12-08 00:00 Asia/Manila.
-- Older orders remain preserved as Legacy unless owner/admin carries them over.

create table if not exists public.ops_cutover_config_v1 (
  singleton boolean primary key default true check (singleton),
  cutover_at timestamptz not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into public.ops_cutover_config_v1(singleton,cutover_at,active)
values(true,timestamptz '2026-12-08 00:00:00+08',true)
on conflict(singleton) do update
set cutover_at=excluded.cutover_at,active=excluded.active,updated_at=now();

alter table public.ops_cutover_config_v1 enable row level security;
drop policy if exists "Signed in staff can read ops cutover" on public.ops_cutover_config_v1;
create policy "Signed in staff can read ops cutover"
on public.ops_cutover_config_v1 for select to authenticated
using ((select auth.uid()) is not null);
revoke all on public.ops_cutover_config_v1 from anon;
grant select on public.ops_cutover_config_v1 to authenticated;

create table if not exists public.order_ops_scope_v1 (
  order_id uuid primary key references public.orders(id) on delete cascade,
  scope text not null check (scope in ('current','legacy')),
  reason text,
  set_by uuid,
  set_name text,
  set_at timestamptz not null default now()
);
create index if not exists idx_order_ops_scope_v1_scope on public.order_ops_scope_v1(scope);

alter table public.order_ops_scope_v1 enable row level security;
drop policy if exists "Signed in staff can read order ops scope" on public.order_ops_scope_v1;
create policy "Signed in staff can read order ops scope"
on public.order_ops_scope_v1 for select to authenticated
using ((select auth.uid()) is not null);
revoke all on public.order_ops_scope_v1 from anon;
revoke insert,update,delete on public.order_ops_scope_v1 from authenticated;
grant select on public.order_ops_scope_v1 to authenticated;

create or replace function public.set_order_ops_scope_v1(
  p_order_ids uuid[], p_scope text, p_reason text default null
) returns jsonb
language plpgsql security definer
set search_path='public','pg_temp'
as $$
declare
  actor_name text;
  changed integer:=0;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;

  select coalesce(p.full_name,p.email,'Staff') into actor_name
  from public.profiles p
  where p.user_id=auth.uid() and p.active and p.role in ('owner','admin');

  if actor_name is null then raise exception 'Owner/admin access required'; end if;
  if coalesce(array_length(p_order_ids,1),0)=0 then raise exception 'Select at least one order'; end if;

  if p_scope='auto' then
    delete from public.order_ops_scope_v1 where order_id=any(p_order_ids);
    get diagnostics changed=row_count;
    return jsonb_build_object('ok',true,'scope','auto','changed',changed);
  end if;

  if p_scope not in ('current','legacy') then raise exception 'Invalid scope'; end if;

  insert into public.order_ops_scope_v1(order_id,scope,reason,set_by,set_name,set_at)
  select id,p_scope,nullif(trim(coalesce(p_reason,'')),''),auth.uid(),actor_name,now()
  from public.orders where id=any(p_order_ids)
  on conflict(order_id) do update set
    scope=excluded.scope,reason=excluded.reason,set_by=excluded.set_by,
    set_name=excluded.set_name,set_at=excluded.set_at;

  get diagnostics changed=row_count;
  return jsonb_build_object('ok',true,'scope',p_scope,'changed',changed);
end;
$$;
revoke all on function public.set_order_ops_scope_v1(uuid[],text,text) from public,anon;
grant execute on function public.set_order_ops_scope_v1(uuid[],text,text) to authenticated;

create or replace view public.v_order_ops_scope_v1
with (security_invoker=true) as
select
  o.id as order_id,o.order_number,o.created_at,cfg.cutover_at,
  coalesce(ov.scope,case
    when cfg.active and o.created_at>=cfg.cutover_at then 'current'
    when not cfg.active then 'current'
    else 'legacy' end) as ops_scope,
  case when ov.order_id is not null then 'manual' else 'cutover' end as scope_source,
  ov.reason as scope_reason,ov.set_name as scope_set_name,ov.set_at as scope_set_at
from public.orders o
cross join public.ops_cutover_config_v1 cfg
left join public.order_ops_scope_v1 ov on ov.order_id=o.id
where cfg.singleton=true;
revoke all on public.v_order_ops_scope_v1 from anon;
grant select on public.v_order_ops_scope_v1 to authenticated;

create or replace view public.v_current_ops_orders_v1
with (security_invoker=true) as
select o.*
from public.v_daily_ops_orders_v16 o
join public.v_order_ops_scope_v1 s on s.order_id=o.id
where s.ops_scope='current';
revoke all on public.v_current_ops_orders_v1 from anon;
grant select on public.v_current_ops_orders_v1 to authenticated;

create or replace view public.v_legacy_orders_v1
with (security_invoker=true) as
select o.*,s.scope_source,s.scope_reason,s.scope_set_name,s.scope_set_at
from public.v_daily_ops_orders_v16 o
join public.v_order_ops_scope_v1 s on s.order_id=o.id
where s.ops_scope='legacy';
revoke all on public.v_legacy_orders_v1 from anon;
grant select on public.v_legacy_orders_v1 to authenticated;

create or replace view public.v_carried_over_orders_v1
with (security_invoker=true) as
select o.*,s.scope_reason,s.scope_set_name,s.scope_set_at
from public.v_daily_ops_orders_v16 o
join public.v_order_ops_scope_v1 s on s.order_id=o.id
where s.ops_scope='current' and s.scope_source='manual' and o.created_at<s.cutover_at;
revoke all on public.v_carried_over_orders_v1 from anon;
grant select on public.v_carried_over_orders_v1 to authenticated;

create or replace view public.v_current_fulfillment_shipments_v1
with (security_invoker=true) as
select sh.* from public.v_fulfillment_shipments_v2 sh
join public.v_order_ops_scope_v1 s on s.order_id=sh.order_id
where s.ops_scope='current';
revoke all on public.v_current_fulfillment_shipments_v1 from anon;
grant select on public.v_current_fulfillment_shipments_v1 to authenticated;

create or replace view public.v_current_payment_verification_queue_v1
with (security_invoker=true) as
select q.* from public.v_payment_verification_queue_v16 q
join public.v_order_ops_scope_v1 s on s.order_id=q.order_id
where s.ops_scope='current';
revoke all on public.v_current_payment_verification_queue_v1 from anon;
grant select on public.v_current_payment_verification_queue_v1 to authenticated;

create or replace view public.v_current_notebook_records_v1
with (security_invoker=true) as
select n.* from public.v_notebook_records_v1 n
join public.v_order_ops_scope_v1 s on s.order_id=n.order_id
where s.ops_scope='current';
revoke all on public.v_current_notebook_records_v1 from anon;
grant select on public.v_current_notebook_records_v1 to authenticated;
