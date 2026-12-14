-- Bulk waybill uses the same existing fulfillment action, with one explicitly selected booking account.
create function public.shipment_followup_waybill_batch_v1(p_ids uuid[],p_account uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare r record; n int:=0;
begin
 if auth.uid() is null or not public.fulfillment_can_v2('update_tracking') then raise exception 'Permission denied';end if;
 if coalesce(cardinality(p_ids),0) not between 1 and 100 or cardinality(p_ids)<>(select count(distinct x) from unnest(p_ids) x) then raise exception 'Select 1–100 distinct parcels';end if;
 if not exists(select 1 from shipment_followup_private.accounts where id=p_account and active) then raise exception 'Select an active J&T account';end if;
 for r in select id,order_id,jt_order_number from public.fulfillment_shipments_v2 where id=any(p_ids) order by order_id,id loop
  perform public.shipment_followup_action_v1(r.order_id,r.id,'waybill',p_account,r.jt_order_number,null,null);
  n:=n+1;
 end loop;
 if n<>cardinality(p_ids) then raise exception 'One or more selected parcels no longer exist';end if;
 return jsonb_build_object('updated',n);
end $$;
revoke all on function public.shipment_followup_waybill_batch_v1(uuid[],uuid) from public,anon,authenticated;
grant execute on function public.shipment_followup_waybill_batch_v1(uuid[],uuid) to authenticated;
