-- Operations Streamline V1: atomic intake flags, trusted Dispatch proof receipt, read-only summary.
-- No change to payment confirmation, inventory or packing eligibility.
create or replace function public.create_intake_order_ops_v1(p_order jsonb,p_items jsonb,p_payment jsonb,p_late boolean default false,p_delayed boolean default false)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare r jsonb; oid uuid; actor text; flag text;
begin
 if auth.uid() is null or not public.fulfillment_can_v2('create_orders') then raise exception 'Permission denied';end if;
 if p_payment is null then r:=public.create_daily_order_v14(p_order,p_items,null,false);
 else r:=public.create_order_with_payment_submission_v16(p_order,p_items,p_payment);end if;
 oid:=(r->>'order_id')::uuid;
 if coalesce(p_late,false) or coalesce(p_delayed,false) then
  actor:=coalesce(public.fulfillment_actor_name_v2(),'Staff');
  insert into public.fulfillment_order_state_v2(order_id,updated_at) values(oid,now()) on conflict(order_id) do nothing;
  if p_late then
   update public.fulfillment_order_state_v2 set late_input=true,late_input_reason='late input due to backlogs',late_input_at=now(),late_input_by=auth.uid(),late_input_name=actor,updated_at=now() where order_id=oid;
   perform public.fulfillment_log_v2(oid,null,'marked_late_input',null,'late_input',jsonb_build_object('reason','late input due to backlogs','source','AI Order Intake'));
  end if;
  if p_delayed then
   update public.fulfillment_order_state_v2 set delayed=true,delayed_reason='marked during order intake',delayed_at=now(),delayed_by=auth.uid(),delayed_name=actor,updated_at=now() where order_id=oid;
   perform public.fulfillment_log_v2(oid,null,'marked_delayed',null,'delayed',jsonb_build_object('reason','marked during order intake','source','AI Order Intake'));
  end if;
 end if;
 return r;
end $$;
revoke all on function public.create_intake_order_ops_v1(jsonb,jsonb,jsonb,boolean,boolean) from public,anon,authenticated;
grant execute on function public.create_intake_order_ops_v1(jsonb,jsonb,jsonb,boolean,boolean) to authenticated;

-- Only the already-registered server-to-server Dispatch bridge may attest attached parcel proof.
create table if not exists dispatch_private.proof_receipts_v1(
 record_id text primary key,order_id uuid not null references public.orders(id),
 proof_at timestamptz not null, staff_name text not null, received_at timestamptz not null default now()
);
alter table dispatch_private.proof_receipts_v1 enable row level security;
revoke all on dispatch_private.proof_receipts_v1 from public,anon,authenticated;
create or replace function dispatch_private.receive_proof_v1(p_order_id uuid,p_record_id text,p_proof_at timestamptz,p_staff text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare secret text:=coalesce(nullif(current_setting('request.headers',true),'')::jsonb->>'x-dispatch-key',''); f public.fulfillment_order_state_v2%rowtype; old_receipt dispatch_private.proof_receipts_v1%rowtype; o public.orders%rowtype; late_cleared boolean:=false; delayed_cleared boolean:=false;
begin
 if secret !~ '^[a-f0-9]{64}$' or not exists(select 1 from dispatch_private.bridge_key where key_hash=encode(sha256(convert_to(secret,'UTF8')),'hex')) then raise exception 'Dispatch connection is not authorized' using errcode='42501';end if;
 if p_record_id is null or length(p_record_id)>100 or p_proof_at is null or p_proof_at>now()+interval '5 minutes' or p_staff is null or length(p_staff)>200 then raise exception 'Invalid proof metadata';end if;
 select * into o from public.orders where id=p_order_id for update;
 if not found then raise exception 'Order not found';end if;
 if o.status in ('cancelled','refunded') then return jsonb_build_object('ignored',true);end if;
 select * into old_receipt from dispatch_private.proof_receipts_v1 where record_id=p_record_id;
 if found and old_receipt.order_id<>p_order_id then raise exception 'Proof already linked to another order';end if;
 if found and old_receipt.proof_at>=p_proof_at then return jsonb_build_object('already_recorded',true);end if;
 insert into dispatch_private.proof_receipts_v1(record_id,order_id,proof_at,staff_name) values(p_record_id,p_order_id,p_proof_at,p_staff)
 on conflict(record_id) do update set proof_at=excluded.proof_at,staff_name=excluded.staff_name,received_at=now();
 select * into f from public.fulfillment_order_state_v2 where order_id=p_order_id for update;
 if found and not f.on_hold then
  late_cleared:=coalesce(f.late_input and f.late_input_at<=p_proof_at,false);
  delayed_cleared:=coalesce(f.delayed and f.delayed_at<=p_proof_at,false);
  if late_cleared or delayed_cleared then
   update public.fulfillment_order_state_v2 set
    late_input=case when late_cleared then false else late_input end,
    late_input_cleared_at=case when late_cleared then now() else late_input_cleared_at end,
    late_input_cleared_by=case when late_cleared then null else late_input_cleared_by end,
    late_input_cleared_name=case when late_cleared then 'Dispatch · '||p_staff else late_input_cleared_name end,
    delayed=case when delayed_cleared then false else delayed end,
    delayed_cleared_at=case when delayed_cleared then now() else delayed_cleared_at end,
    delayed_cleared_by=case when delayed_cleared then null else delayed_cleared_by end,
    delayed_cleared_name=case when delayed_cleared then 'Dispatch · '||p_staff else delayed_cleared_name end,updated_at=now() where order_id=p_order_id;
  end if;
 end if;
 insert into public.fulfillment_events_v2(order_id,action,actor_name,details) values(p_order_id,'dispatch_proof_received','Dispatch · '||p_staff,jsonb_build_object('record_id',p_record_id,'proof_at',p_proof_at,'late_input_cleared',late_cleared,'delayed_cleared',delayed_cleared));
 if late_cleared then insert into public.fulfillment_events_v2(order_id,action,actor_name,details) values(p_order_id,'cleared_late_input','Dispatch · '||p_staff,jsonb_build_object('source','dispatch_proof','record_id',p_record_id));end if;
 if delayed_cleared then insert into public.fulfillment_events_v2(order_id,action,actor_name,details) values(p_order_id,'cleared_delayed','Dispatch · '||p_staff,jsonb_build_object('source','dispatch_proof','record_id',p_record_id));end if;
 return jsonb_build_object('late_input_cleared',late_cleared,'delayed_cleared',delayed_cleared);
end $$;
revoke all on function dispatch_private.receive_proof_v1(uuid,text,timestamptz,text) from public,anon,authenticated;
grant execute on function dispatch_private.receive_proof_v1(uuid,text,timestamptz,text) to anon;
create or replace function public.dispatch_bridge_proof_v1(p_order_id uuid,p_record_id text,p_proof_at timestamptz,p_staff text)
returns jsonb language sql set search_path='' as $$ select dispatch_private.receive_proof_v1(p_order_id,p_record_id,p_proof_at,p_staff); $$;
revoke all on function public.dispatch_bridge_proof_v1(uuid,text,timestamptz,text) from public,anon,authenticated;
grant execute on function public.dispatch_bridge_proof_v1(uuid,text,timestamptz,text) to anon;

create or replace function public.ops_streamline_summary_v1(p_date date)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare start_at timestamptz:=p_date::timestamp at time zone 'Asia/Manila'; end_at timestamptz:=(p_date+1)::timestamp at time zone 'Asia/Manila';
begin
 if auth.uid() is null or not public.fulfillment_can_v2('view_daily_summary') then raise exception 'Permission denied';end if;
 return jsonb_build_object(
 'encoded',(select count(*) from public.orders where created_at>=start_at and created_at<end_at),
 'verified',(select count(*) from public.payments where status='verified' and verified_at>=start_at and verified_at<end_at),
 'packed',(select count(distinct order_id) from public.order_activity_v14 where new_status='ready_to_ship' and old_status is distinct from new_status and created_at>=start_at and created_at<end_at),
 'dispatch_proof',(select count(distinct order_id) from dispatch_private.proof_receipts_v1 where proof_at>=start_at and proof_at<end_at),
 'pending_payments',(select count(*) from public.payments p join public.orders o on o.id=p.order_id where p.status='submitted' and o.status not in ('cancelled','refunded')),
 'packing',(select count(*) from public.orders o join public.fulfillment_order_state_v2 f on f.order_id=o.id where o.created_at>=timestamptz '2026-12-08 00:00:00+08' and o.status in ('confirmed','ready_to_pack') and o.payment_status in ('paid','overpaid') and f.listed_at is not null and not f.on_hold and not exists(select 1 from public.payments p where p.order_id=o.id and p.status='submitted')),
 'packed_without_proof',(select count(*) from public.orders o where o.created_at>=timestamptz '2026-12-08 00:00:00+08' and o.status='ready_to_ship' and not exists(select 1 from dispatch_private.proof_receipts_v1 r where r.order_id=o.id)),
 'late',(select count(*) from public.fulfillment_order_state_v2 f join public.orders o on o.id=f.order_id where f.late_input and o.status not in ('cancelled','refunded','delivered')),
 'delayed',(select count(*) from public.fulfillment_order_state_v2 f join public.orders o on o.id=f.order_id where f.delayed and o.status not in ('cancelled','refunded','delivered')),
 'proof_sync_started',(select min(received_at) from dispatch_private.proof_receipts_v1));
end $$;
revoke all on function public.ops_streamline_summary_v1(date) from public,anon,authenticated;
grant execute on function public.ops_streamline_summary_v1(date) to authenticated;
