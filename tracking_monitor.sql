alter table public.fulfillment_shipments_v2
 add column if not exists tracking_sent_at timestamptz,
 add column if not exists tracking_sent_by uuid,
 add column if not exists tracking_remark text;

create or replace view public.v_tracking_monitor_v1 with (security_invoker=true) as
select v.*, p.tracking_sent_at,p.tracking_remark
from public.v_current_fulfillment_shipments_v1 v
join public.fulfillment_shipments_v2 p on p.id=v.id
where v.order_status not in ('cancelled','refunded');
revoke all on public.v_tracking_monitor_v1 from public,anon;
grant select on public.v_tracking_monitor_v1 to authenticated;

create or replace function public.tracking_action_v1(p_id uuid,p_action text,p_expected text,p_value text default null)
returns void language plpgsql security definer set search_path='' as $$
declare
 s public.fulfillment_shipments_v2%rowtype;
 o public.orders%rowtype;
 val text:=nullif(btrim(p_value),'');
begin
 if auth.uid() is null or not public.fulfillment_can_v2('update_tracking') then raise exception 'Permission denied'; end if;
 select * into o from public.orders where id=(select order_id from public.fulfillment_shipments_v2 where id=p_id) for update;
 if not found or o.status in ('cancelled','refunded') or not exists(select from public.v_order_ops_scope_v1 where order_id=o.id and ops_scope='current') then raise exception 'Order unavailable'; end if;
 select * into s from public.fulfillment_shipments_v2 where id=p_id and order_id=o.id for update;
 if not found or s.tracking_number is distinct from p_expected then raise exception 'Tracking changed. Refresh and try again.'; end if;
 if p_action='remark' then
   if length(val)>1000 then raise exception 'Maximum 1000 characters'; end if;
   update public.fulfillment_shipments_v2 set tracking_remark=val,updated_at=now() where id=s.id;
 elsif p_action='sent' and s.tracking_number is not null and s.tracking_sent_at is null then
   update public.fulfillment_shipments_v2 set tracking_sent_at=now(),tracking_sent_by=auth.uid(),updated_at=now() where id=s.id;
 elsif p_action in ('pickup_ship','ship','edit') then
   if val is null or length(val)>100 then raise exception 'Enter the actual tracking number'; end if;
   if exists(select from public.fulfillment_shipments_v2 where id<>s.id and upper(tracking_number)=upper(val)) then raise exception 'Tracking already assigned to another parcel'; end if;
   if p_action='edit' and s.status in ('shipped','delivered') then
     update public.fulfillment_shipments_v2 set tracking_number=val,tracking_sent_at=null,tracking_sent_by=null,updated_at=now() where id=s.id;
     if s.parcel_number=1 and o.tracking_number is not distinct from s.tracking_number then
       update public.orders set tracking_number=val,tracking_updated_at=now(),updated_at=now(),updated_by=auth.uid() where id=o.id;
     end if;
   elsif p_action in ('pickup_ship','ship') then
     if p_action='pickup_ship' then perform public.fulfillment_action_v2(o.id,'pickup',s.id); end if;
     perform public.fulfillment_action_v2(o.id,'ship',s.id,null,val);
     return;
   else raise exception 'Refresh shipment status'; end if;
 else raise exception 'Action unavailable. Refresh and try again.'; end if;
 perform public.fulfillment_log_v2(o.id,s.id,'tracking_'||p_action,s.status,s.status,jsonb_build_object('previous_tracking',s.tracking_number,'value',val));
end $$;
revoke all on function public.tracking_action_v1(uuid,text,text,text) from public,anon;
grant execute on function public.tracking_action_v1(uuid,text,text,text) to authenticated;
