create or replace view public.v_current_fulfillment_shipments_v1 with (security_invoker=true) as
SELECT sh.id,
    sh.order_id,
    sh.parcel_number,
    sh.shipment_id,
    sh.status,
    sh.historical_import,
    sh.jt_order_number,
    sh.tracking_number,
    sh.waybill_storage_path,
    sh.waybill_uploaded_at,
    sh.waybill_uploaded_by,
    sh.waybill_uploaded_name,
    sh.waybill_at,
    sh.waybill_by,
    sh.waybill_name,
    sh.pickup_at,
    sh.pickup_by,
    sh.pickup_name,
    sh.shipped_at,
    sh.shipped_by,
    sh.shipped_name,
    sh.delivered_at,
    sh.delivered_by,
    sh.delivered_name,
    sh.created_at,
    sh.updated_at,
    sh.order_number,
    sh.customer_name,
    sh.phone,
    sh.address,
    sh.order_date,
    sh.order_created_at,
    sh.order_status,
    sh.fulfillment_method,
    sh.total_quantity,
    sh.total_due,
    sh.listed_at,
    sh.listed_name,
    sh.on_hold,
    sh.hold_reason,
    sh.invoice_sent_at,
    sh.invoice_sent_name
   FROM (v_fulfillment_shipments_v2 sh
     JOIN v_order_ops_scope_v1 s ON ((s.order_id = sh.order_id)))
  WHERE (s.ops_scope = 'current'::text) and sh.order_status not in ('cancelled','refunded');
create or replace view public.v_current_notebook_records_v1 with (security_invoker=true) as
SELECT n.order_id,
    n.order_number,
    n.customer_name,
    n.phone,
    n.address,
    n.order_date,
    n.fulfillment_method,
    n.order_status,
    n.payment_status,
    n.pending_payment_count,
    n.total_quantity,
    n.order_tracking_number,
    n.ready_to_ship_at,
    n.order_shipped_at,
    n.order_delivered_at,
    n.last_status_at,
    n.listed_at,
    n.listed_name,
    n.on_hold,
    n.hold_reason,
    n.delayed,
    n.late_input,
    n.invoice_sent_at,
    n.invoice_sent_name,
    n.prepare_record,
    n.shipping_record,
    n.packed_at,
    n.packed_name,
    n.parcel_count,
    n.shipment_ids,
    n.tracking_summary,
    n.shipment_rank,
    n.shipment_status,
    n.shipment_shipped_at,
    n.shipment_delivered_at
   FROM (v_notebook_records_v1 n
     JOIN v_order_ops_scope_v1 s ON ((s.order_id = n.order_id)))
  WHERE (s.ops_scope = 'current'::text) and n.order_status not in ('cancelled','refunded');
create or replace view public.v_current_ops_orders_v1 with (security_invoker=true) as
SELECT o.id,
    o.order_number,
    o.raw_order_form,
    o.form_fingerprint,
    o.customer_name,
    o.phone,
    o.address,
    o.order_type,
    o.fulfillment_method,
    o.order_date,
    o.expected_release_date,
    o.product_total,
    o.shipping_fee_due,
    o.total_due,
    o.actual_courier_cost,
    o.courier_cost_finalized,
    o.payment_status,
    o.status,
    o.inventory_state,
    o.tracking_number,
    o.ready_to_ship_at,
    o.shipped_at,
    o.delivered_at,
    o.tracking_updated_at,
    o.customer_update_note,
    o.notes,
    o.last_status_at,
    o.created_by,
    o.updated_by,
    o.created_at,
    o.updated_at,
    o.verified_product_paid,
    o.verified_shipping_paid,
    o.verified_total_paid,
    o.remaining_balance,
    o.current_shipping_profit,
    o.total_quantity,
    o.line_count,
    o.shortage_quantity,
    o.incoming_reserved_quantity,
    o.latest_payment_date,
    o.latest_payment_amount,
    o.latest_payment_method,
    o.latest_payment_reference,
    o.latest_payment_account_id,
    o.latest_payment_account_name,
    o.days_since_latest_payment,
    o.missing_tracking,
    o.paid_not_shipped_alert,
    o.last_activity_at,
    o.facebook_profile,
    o.pending_payment_count,
    o.pending_payment_amount,
    o.latest_submission_at,
    o.latest_submission_account_id,
    o.latest_submission_account_name,
    o.latest_submission_reference
   FROM (v_daily_ops_orders_v16 o
     JOIN v_order_ops_scope_v1 s ON ((s.order_id = o.id)))
  WHERE (s.ops_scope = 'current'::text) and o.status not in ('cancelled','refunded');
create or replace view public.v_current_payment_verification_queue_v1 with (security_invoker=true) as
SELECT q.payment_id,
    q.order_id,
    q.order_number,
    q.customer_name,
    q.phone,
    q.facebook_profile,
    q.order_date,
    q.total_due,
    q.payment_status,
    q.order_status,
    q.payment_date,
    q.amount,
    q.payment_method,
    q.cash_account_id,
    q.cash_account_name,
    q.verifier_user_id,
    q.reference_number,
    q.proof_storage_path,
    q.notes,
    q.status,
    q.submitted_at,
    q.reviewed_at,
    q.rejection_reason,
    q.submitted_by_name,
    q.submitted_by_email,
    q.reviewed_by_name,
    q.reviewed_by_email,
    q.can_current_user_review
   FROM (v_payment_verification_queue_v16 q
     JOIN v_order_ops_scope_v1 s ON ((s.order_id = q.order_id)))
  WHERE (s.ops_scope = 'current'::text) and exists(select 1 from public.orders src where src.id=q.order_id and src.status not in ('cancelled','refunded'));
-- Preserve the existing authorization and matching logic.
do $patch$
declare src text; revised text;
begin
 src:=pg_get_functiondef('dispatch_private.search_orders(text,uuid)'::regprocedure);
 revised:=replace(src,'WHERE (p_order_id IS NULL',$rule$WHERE o.status not in ('cancelled','refunded') AND (p_order_id IS NULL$rule$);
 if src=revised then raise exception 'Unexpected dispatch search definition'; end if;
 execute revised;
 src:=pg_get_functiondef('public.statement_match_status_v1(uuid)'::regprocedure);
 revised:=replace(src,$rule$or pay.status<>'submitted'$rule$,$rule$or pay.status<>'submitted' or not exists(select 1 from public.orders o where o.id=pay.order_id and o.status not in ('cancelled','refunded'))$rule$);
 if src=revised then raise exception 'Unexpected statement matching definition'; end if;
 execute revised;
end $patch$;

-- Lock the parent when a staff action starts so cancellation and processing cannot race.
create or replace function public.guard_closed_order_v1()
returns trigger language plpgsql security definer set search_path='' as $$
declare parent_status text;
begin
 if tg_table_name='orders' then
   parent_status:=old.status;
 else
   select status into parent_status from public.orders where id=new.order_id for share;
   if tg_op='UPDATE' and old.order_id is distinct from new.order_id then
     if exists(select from public.orders where id=old.order_id and status in ('cancelled','refunded')) then
       raise exception 'Cannot move records from a closed order';
     end if;
   end if;
 end if;
 if parent_status in ('cancelled','refunded') then
   raise exception 'Order is % and read-only. Refresh your list.',parent_status;
 end if;
 return new;
end $$;
revoke all on function public.guard_closed_order_v1() from public,anon,authenticated;
create trigger closed_order_readonly before update on public.orders
for each row when (old.status in ('cancelled','refunded')) execute function public.guard_closed_order_v1();
do $$
declare tbl text;
begin
 foreach tbl in array array['payments','fulfillment_order_state_v2','fulfillment_shipments_v2','order_items'] loop
   execute format('create trigger closed_order_readonly before insert or update on public.%I for each row execute function public.guard_closed_order_v1()',tbl);
 end loop;
end $$;
