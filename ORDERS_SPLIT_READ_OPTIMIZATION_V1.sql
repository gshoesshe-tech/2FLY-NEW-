-- Keep the optimized query plan local to this read-only RPC.
create or replace function public.list_orders_split_v1(p_scope text,p_offset integer default 0,p_limit integer default 250,p_order_id uuid default null)
returns setof public.v_orders_split_summary_v1
language sql stable security invoker
set search_path=public,pg_temp
set enable_nestloop=off
as $$
 select * from public.v_orders_split_summary_v1
 where (p_order_id is not null and id=p_order_id)
    or (p_order_id is null and ops_scope=p_scope and p_scope in ('legacy','current'))
 order by order_date desc,created_at desc,id
 offset greatest(coalesce(p_offset,0),0)
 limit least(greatest(coalesce(p_limit,250),1),500)
$$;
revoke all on function public.list_orders_split_v1(text,integer,integer,uuid) from public,anon;
grant execute on function public.list_orders_split_v1(text,integer,integer,uuid) to authenticated;
