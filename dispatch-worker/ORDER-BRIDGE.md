# Separate Dispatch / Numbers order connection

Numbers (`https://2flydigit.netlify.app`) remains the source of orders.
Dispatch (`https://2flydispatch.netlify.app`, repo `gshoesshe-tech/dispatch`)
retains D1 staff-key login and its existing private R2 photo store.
The repository is deployed to 2flydispatch by Netlify. The older manually
deployed 2flyshipment site remains an allowed origin; update that site separately
if staff still use its URL. Both use the same backend and existing staff keys.

## Rollout

1. Apply `20261207163843_dispatch_order_bridge.sql` and
   `20261208034141_dispatch_order_scope.sql` to the existing Numbers project.
   Both are additive: a private credential hash and narrow read-only RPCs.
2. Deploy this whole Worker folder using `npm ci && npm run deploy`. The
   entrypoint imports `numbers-bridge.mjs`; do not paste only `worker.mjs` into
   the Cloudflare editor. Keep existing DB/R2 bindings and Supabase variables.
3. Deploy the Numbers root and the updated Dispatch repository root to their
   existing Netlify sites.
4. In Numbers Orders, an owner/admin clicks **Connect Dispatch** once. The
   Worker generates and keeps a random credential in D1; only its SHA-256 hash
   goes to the Numbers database. The credential is never returned to a browser.
5. Verify order selection in Dispatch, parcel proof, appended waybill proof,
   and both photos in Numbers order details. Staff access keys are unchanged.

`GET /version` with an allowed Origin returns `numbers-bridge-v1`. It discloses
no credentials, customers, or database contents. `/orders` requires a D1 staff
session. `/integrated/bridge/*` requires a Numbers session and checks current
order visibility before serving private photos. `/connect` requires management.

## Behavior

- Source UUID identifies the order; customer/reference text is canonicalized
  server-side. A unique partial D1 index prevents concurrent duplicate shipment
  logs. Retrying the same save remains idempotent.
- Later photos, tracking, and missing-item records are attached to that order.
- Numbers order details refresh proof metadata while open; photos load lazily
  and are fetched from the same private R2 objects. There is no second photo copy.
- Search labels match the existing Orders / Orders New Operation view.
- This integration does not alter Numbers fulfillment, payment verification,
  inventory reservation, parcel count, or notebook state.
- Existing exact-reference manual shipments require explicit linking. No
  customer-name guesswork, automatic reassignment, or historical deletion.
- Previously searched snapshots support temporary Numbers network outages and
  are visibly marked stale. Credential revocation never falls back to cache.
- `CLEANUP_ENABLED=false` is preserved. No retention deletion is activated by
  this change. Existing compression, storage budget, and retention code remain.

## Verification and rollback

Run `npm test` (Node 24+) and `npx wrangler deploy --dry-run` from this folder.
Tests cover real SQLite constraints, two staff members, duplicate races, private
photo reads, source access checks, retry safety, stale fallback, and legacy links.

Before activation, existing legacy frontend writes remain supported. After
activation, new unlinked records are rejected. To roll back the frontend after
activation, clear only `numbers_bridge_config.connected_at` in D1; retain all
records, photos, source UUIDs, and schema. Then roll back code if necessary.
