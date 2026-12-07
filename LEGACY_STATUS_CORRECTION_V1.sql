-- Historical status corrections are archival annotations, not fulfillment transitions.
create table if not exists public.legacy_status_audit_v1 (
  id bigint generated always as identity primary key,
  order_id uuid not null references public.orders(id) on delete restrict,
  previous_status text not null,
  corrected_status text check (corrected_status in ('shipped','delivered','cancelled')),
  original_status text not null,
  reason text not null check (length(trim(reason)) between 1 and 500),
  actor_id uuid not null,
  actor_name text not null,
  corrected_at timestamptz not null default now()
);
create index if not exists legacy_status_audit_order_idx on public.legacy_status_audit_v1(order_id,id desc);
alter table public.legacy_status_audit_v1 enable row level security;
revoke all on public.legacy_status_audit_v1 from public,anon,authenticated;
grant select on public.legacy_status_audit_v1 to authenticated;
drop policy if exists legacy_status_management_read on public.legacy_status_audit_v1;
create policy legacy_status_management_read on public.legacy_status_audit_v1 for select to authenticated
using (exists(select 1 from public.profiles p where p.user_id=(select auth.uid()) and p.active and p.role in ('owner','admin')));

create or replace function public.correct_legacy_status_v1(p_orders jsonb,p_status text,p_reason text)
returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare
 actor text; entry jsonb; oid uuid; base_status text; latest public.legacy_status_audit_v1%rowtype; n integer:=0;
begin
 select coalesce(p.full_name,p.email,'Staff') into actor from public.profiles p
 where p.user_id=auth.uid() and p.active and p.role in ('owner','admin');
 if auth.uid() is null or actor is null then raise exception 'Owner/admin access required'; end if;
 if p_status is not null and p_status not in ('shipped','delivered','cancelled') then raise exception 'Invalid historical status'; end if;
 if p_reason is null or length(trim(p_reason)) not between 1 and 500 then raise exception 'Reason required (1–500 characters)'; end if;
 if jsonb_typeof(p_orders) is distinct from 'array' then raise exception 'Select orders'; end if;
 if jsonb_array_length(p_orders) not between 1 and 100 then raise exception 'Select 1–100 orders per update'; end if;
 -- Consistent lock ordering for overlapping correction batches.
 for entry in select value from jsonb_array_elements(p_orders) order by value->>'id' loop
   oid:=(entry->>'id')::uuid;
   select o.status::text into base_status from public.orders o where o.id=oid for update;
   if not found then raise exception 'Order not found'; end if;
   if not exists(select 1 from public.v_order_ops_scope_v1 s where s.order_id=oid and s.ops_scope='legacy' and s.created_at<s.cutover_at) then
     raise exception 'Only historical Legacy orders can be corrected';
   end if;
   select * into latest from public.legacy_status_audit_v1 a where a.order_id=oid order by a.id desc limit 1;
   if latest.id is distinct from (entry->>'revision')::bigint or base_status is distinct from entry->>'original_status' then
     raise exception 'Order changed since loading. Refresh and retry.';
   end if;
   if p_status is null and (latest.id is null or latest.corrected_status is null or latest.original_status is distinct from base_status) then
     raise exception 'No current correction to undo';
   end if;
   if p_status is not null and base_status='refunded' then raise exception 'Refunded orders cannot be relabelled'; end if;
   if p_status is not distinct from latest.corrected_status then continue; end if;
   insert into public.legacy_status_audit_v1(order_id,previous_status,corrected_status,original_status,reason,actor_id,actor_name)
   values(oid,coalesce(latest.corrected_status,base_status),p_status,base_status,trim(p_reason),auth.uid(),actor);
   n:=n+1;
 end loop;
 return n;
end $$;
revoke all on function public.correct_legacy_status_v1(jsonb,text,text) from public,anon;
grant execute on function public.correct_legacy_status_v1(jsonb,text,text) to authenticated;

create or replace view public.v_legacy_status_latest_v1 with (security_invoker=true) as
select distinct on (order_id) id,order_id,previous_status,corrected_status,original_status,reason,actor_name,corrected_at
from public.legacy_status_audit_v1 order by order_id,id desc;
revoke all on public.v_legacy_status_latest_v1 from public,anon;
grant select on public.v_legacy_status_latest_v1 to authenticated;
