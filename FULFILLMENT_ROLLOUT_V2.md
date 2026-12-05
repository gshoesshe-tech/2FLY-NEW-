# 2FLY NUMBERS — Fulfillment Workflow V2 Rollout

## Status
Staging-ready build branch. Do not merge/deploy the V2 frontend before the V2 database migration is applied and validated.

## What V2 adds
- Preparing notebook acknowledgment before packing
- Packing lock + staff accountability
- True one-order-to-many-parcels shipment model
- Internal 2FLY shipment IDs
- Needs Waybill → Awaiting Pickup → Awaiting Tracking → Shipped → Delivered
- Optional parcel-level waybill/barcode files
- Bulk waybill confirmation
- Bulk pickup confirmation
- Bulk tracking input
- Invoice-sent confirmation + invoice backlog
- Universal shipment search
- Delayed / Late Input / Needs Attention order tabs
- Owner fulfillment operations dashboard
- Payment Verification Center filtered by receiving account
- Up to 5 active payment records per order
- Duplicate active GCash reference protection
- Philippine-time operational timestamps

## Safe rollout order

1. Create/verify a fresh Supabase backup.
2. Apply `FULFILLMENT_WORKFLOW_V2.sql` to staging first.
3. Confirm these existing objects are present and compatible before production:
   - `orders`
   - `payments`
   - `profiles`
   - `v_daily_ops_orders_v16`
   - `v_payment_verification_queue_v16`
   - `v_order_activity_v14`
   - `get_daily_ops_permissions_v14()`
   - `update_order_operations_v14`
   - `submit_order_payment_v16`
   - `review_submitted_payment_v16`
   - `waybills` storage bucket
4. Deploy branch `fulfillment-workflow-v2` to a staging/preview URL.
5. Test using at least two staff accounts plus owner/admin.

## Required workflow tests

### Payment tests
- Submit one normal payment.
- Submit 2–5 partial payments from the same order screen.
- Confirm tabs preserve different account/reference/proof data.
- Attempt a 6th active payment; it must fail.
- Reject one payment, then confirm a replacement slot becomes available.
- Attempt duplicate active GCash reference; it must fail.
- Verify receiving-account filter in Payment Verification.
- Confirm/reject from Payment Verification and confirm normal inventory/payment behavior still works.

### Packing tests
- Eligible paid/stock-ready order appears as Not Listed.
- Start Packing must fail before notebook acknowledgment.
- Click Already Listed in Notebook; actor/time must save.
- Start Packing; actor/time must appear.
- Second staff account must not be able to start the same order again.
- Mark Packed; J&T order must create shipment automatically.
- Lalamove and Walk-in must not create J&T shipment records.
- Put an order On Hold; it must disappear from active packing and remain searchable in Needs Attention.
- Release Hold; it becomes eligible again.
- Late-input order must sort using the original order date.

### Single-parcel J&T test
- Mark Packed → one internal shipment ID.
- Mark Waybill Created without actual tracking.
- Confirm physical pickup.
- Attempt shipping without tracking; it must fail.
- Save actual tracking and mark shipped.
- Confirm original order becomes Shipped only after parcel ships.
- Mark Invoice Sent.
- Mark Delivered from admin Orders workflow and confirm shipment becomes Delivered.

### Multi-parcel J&T test
- Packed order starts with one parcel.
- Before waybill work, change parcel count to 3.
- Confirm three unique `2FLY-SHP-xxxxxx` IDs.
- Start waybill work on Parcel 1; parcel count must then be locked.
- Ship Parcel 1 only; order must remain processing and display Partially Shipped.
- Ship Parcel 2; still Partially Shipped.
- Ship Parcel 3; only then may original order become fully Shipped.
- Confirm each parcel keeps its own J&T order number, tracking number, optional file, and history.

### Bulk tests
- Select several Needs Waybill parcels and mark waybill created.
- Select several Awaiting Pickup parcels and confirm pickup.
- Enter different tracking numbers for multiple Awaiting Tracking parcels and save in bulk.
- Select shipped orders missing invoices and mark invoices sent.
- Confirm every affected parcel/order gets staff activity.

### Search tests
Search by:
- customer name
- phone
- order number
- internal shipment ID
- J&T order number
- actual tracking number
Search must work regardless of selected queue after switching to All Shipments.

### Historical/regression tests
- Existing old orders still load.
- Historical shipped/delivered J&T orders are searchable without invented old pickup/waybill timestamps.
- Existing financial Dashboard still matches current figures.
- Product Sales/restock analytics still load.
- AI Order Intake still saves through existing order/payment RPCs.
- Manual New Order still works.
- Inventory reservation/release behavior is unchanged.
- Existing tracking/customer update behavior still works.
- Dashboard remains management-only.
- Staff permissions still restrict payment confirmation, packing, and shipment actions.

## Concurrency tests
- Two staff click notebook acknowledgment simultaneously.
- Two staff attempt Start Packing simultaneously.
- Two admins attempt the same waybill/pickup action.
- Two admins submit the same GCash reference.
- Two admins attempt to change parcel count.
Expected: one valid transition, no duplicate shipment IDs, no duplicate payment reference, no duplicate stage timestamps.

## Production rule
Only after all staging tests pass:
1. Apply V2 SQL to production.
2. Deploy/merge the V2 frontend immediately after schema reload.
3. Smoke test owner + one staff account.
4. Keep the previous production branch/commit available for frontend rollback.
5. If frontend rollback is required after DB migration, leave the additive V2 tables intact for audit; do not delete historical V2 records.
