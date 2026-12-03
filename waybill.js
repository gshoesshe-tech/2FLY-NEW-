(() => {
  'use strict';
  const TF = window.TwoFly;
  let orders = [];
  let itemMap = new Map();
  let selectedId = null;
  let currentPreviewUrl = '';

  const q = {
    search: 'all',
    queue: 'missing',
    status: 'all',
    preset: 'all'
  };

  function isJnt(order) {
    const raw = String(order?.fulfillment_method || '').trim().toLowerCase();
    const normalized = raw.replace(/[^a-z0-9]/g, '');
    return normalized === 'jnt' || normalized === 'jt';
  }

  function simpleStatus(order) {
    if (order?.status === 'delivered') return 'delivered';
    if (['packing', 'ready_to_ship', 'shipped'].includes(order?.status)) return 'processing';
    return 'pending';
  }

  function simpleStatusLabel(value) {
    if (value === 'processing') return 'Processing';
    if (value === 'delivered') return 'Delivered';
    return 'Pending';
  }

  function simpleStatusPill(value) {
    const cls = value === 'delivered' ? 'ok' : value === 'processing' ? 'warn' : '';
    return `<span class="pill ${cls}">${TF.esc(simpleStatusLabel(value))}</span>`;
  }

  function queueOf(order) {
    if (order.status === 'delivered') return 'delivered';
    if (order.status === 'shipped') return 'shipped';
    if (order.pickup_at) return 'tracking';
    if (order.waybill_at) return 'ready';
    return 'missing';
  }

  function queueLabel(queue) {
    if (queue === 'missing') return 'Needs waybill';
    if (queue === 'ready') return 'Awaiting pickup';
    if (queue === 'tracking') return 'Awaiting tracking';
    if (queue === 'shipped') return 'Shipped';
    if (queue === 'delivered') return 'Delivered';
    return 'Missing waybill';
  }

  function queuePill(order) {
    const queue = queueOf(order);
    const cls = queue === 'ready' ? 'ok' : queue === 'delivered' ? 'ok' : 'warn';
    return `<span class="pill ${cls}">${TF.esc(queueLabel(queue))}</span>`;
  }

  function paymentPill(order) {
    if (TF.num(order.pending_payment_count) > 0) return TF.statusPill('submitted');
    return TF.statusPill(order.payment_status || 'unpaid');
  }

  function piecesText(order) {
    const pieces = TF.num(order.total_quantity || 0);
    return `${pieces.toLocaleString()} ${pieces === 1 ? 'pc' : 'pcs'}`;
  }

  function itemSummary(orderId) {
    const items = itemMap.get(orderId) || [];
    if (!items.length) return 'No items';
    if (items.length === 1) return items[0].category || 'Item';
    return `${items[0].category || 'Item'} +${items.length - 1} more`;
  }

  function orderSearchText(order) {
    return [
      order.order_number,
      order.customer_name,
      order.phone,
      order.facebook_profile,
      order.tracking_number,
      order.shipment_id,
      order.jt_order_number,
      ...(itemMap.get(order.id) || []).map((item) => item.category)
    ].join(' ').toLowerCase();
  }

  function applyFilters() {
    const preset = TF.presetRange(q.preset);
    return orders.filter((order) => {
      if (!isJnt(order)) return false;
      const search = TF.$('wbSearch')?.value.trim() || '';
      if (!search && q.queue !== 'all' && queueOf(order) !== q.queue) return false;
      if (q.status !== 'all' && simpleStatus(order) !== q.status) return false;
      if (!TF.dateInRange(order.order_date, preset.start, preset.end)) return false;
      const text = TF.$('wbSearch')?.value.trim().toLowerCase() || '';
      if (text && !orderSearchText(order).includes(text)) return false;
      return true;
    });
  }

  function refreshCounts() {
    const jntOrders = orders.filter((order) => isJnt(order));
    TF.$('wbAllCount').textContent = jntOrders.length.toLocaleString();
    TF.$('wbMissingCount').textContent = jntOrders.filter((order) => queueOf(order) === 'missing').length.toLocaleString();
    TF.$('wbReadyCount').textContent = jntOrders.filter((order) => queueOf(order) === 'ready').length.toLocaleString();
    TF.$('wbTrackingCount').textContent = jntOrders.filter(order=>queueOf(order)==='tracking').length.toLocaleString();
    TF.$('wbShippedCount').textContent = jntOrders.filter(order=>queueOf(order)==='shipped').length.toLocaleString();
    TF.$('wbDeliveredCount').textContent = jntOrders.filter((order) => queueOf(order) === 'delivered').length.toLocaleString();
  }

  function renderTable() {
    const filtered = applyFilters();
    if (!filtered.some((row) => row.id === selectedId)) selectedId = filtered[0]?.id || null;
    const rows = filtered.map((order) => {
      const selected = order.id === selectedId ? ' selected' : '';
      return `<tr class="waybill-row${selected}" data-waybill-row="${order.id}">
        <td>
          <strong>${TF.esc(order.order_number)}</strong>
          <small>${TF.esc(order.shipment_id || 'Historical order')}</small><small>${TF.formatDate(order.order_date)}</small>
        </td>
        <td>
          <strong>${TF.esc(order.customer_name || '—')}</strong>
          <small>${TF.esc(order.phone || '—')}</small>
        </td>
        <td>
          <strong>${piecesText(order)}</strong>
          <small>${TF.esc(itemSummary(order.id))}</small>
        </td>
        <td>${paymentPill(order)}</td>
        <td>${simpleStatusPill(simpleStatus(order))}<div class="waybill-fulfillment-text">J&amp;T</div></td>
        <td>${queuePill(order)}</td>
        <td>
          <strong>${TF.esc(order.tracking_number || 'Add after scan')}</strong>
          <small>${order.waybill_storage_path ? 'Barcode / waybill uploaded' : 'No barcode uploaded yet'}</small>
        </td>
        <td><button class="btn small" data-open-waybill="${order.id}">Open</button></td>
      </tr>`;
    }).join('');

    TF.$('waybillTableWrap').innerHTML = `<table class="waybill-table">
      <thead>
        <tr>
          <th>Order</th>
          <th>Customer</th>
          <th>Items</th>
          <th>Payment</th>
          <th>Status</th>
          <th>Waybill</th>
          <th>Tracking</th>
          <th>Action</th>
        </tr>
      </thead>
      <tbody>${rows || `<tr><td colspan="8" class="empty">No J&amp;T orders match your filters.</td></tr>`}</tbody>
    </table>`;

    renderSidePanel();
  }

  async function signedWaybillUrl(path) {
    if (!path) return '';
    const result = await TF.state.supa.storage.from('waybills').createSignedUrl(path, 3600);
    if (result.error) throw result.error;
    return result.data?.signedUrl || '';
  }

  function isPreviewable(path) {
    return /\.(png|jpg|jpeg|webp|gif|pdf)$/i.test(String(path || ''));
  }

  async function renderSidePanel() {
    const panel = TF.$('waybillSidePanel');
    const order = orders.find((row) => row.id === selectedId);
    if (!order) {
      panel.innerHTML = '<div class="waybill-panel-empty">Select a J&amp;T order to manage its waybill.</div>';
      return;
    }

    const items = itemMap.get(order.id) || [];
    panel.innerHTML = `<div class="waybill-panel-head">
        <div>
          <h3>${TF.esc(order.order_number)}</h3>
          <p>${TF.esc(order.customer_name || '—')} • ${piecesText(order)}</p>
        </div>
        <div class="waybill-head-pills">${simpleStatusPill(simpleStatus(order))}${queuePill(order)}</div>
      </div>
      <div class="waybill-info-grid">
        <div><span>Customer</span><strong>${TF.esc(order.customer_name || '—')}</strong></div>
        <div><span>Phone</span><strong>${TF.esc(order.phone || '—')}</strong></div>
        <div><span>Facebook</span><strong>${order.facebook_profile ? `<a href="${TF.esc(order.facebook_profile)}" target="_blank" rel="noopener noreferrer">Open profile</a>` : '—'}</strong></div>
        <div><span>Order date</span><strong>${TF.formatDate(order.order_date)}</strong></div>
        <div><span>Payment</span><strong>${TF.statusLabel(order.payment_status || 'unpaid')}</strong></div>
        <div><span>Received in</span><strong>${TF.esc(order.latest_payment_account_name || '—')}</strong></div>
        <div class="span-2"><span>Address</span><strong>${TF.esc(order.address || '—')}</strong></div>
      </div>

      <section class="waybill-section">
        <h4>Internal shipment</h4>
        <p><strong>${TF.esc(order.shipment_id || 'Historical order')}</strong></p>
        ${order.waybill_at ? `<p>Waybill: ${TF.esc(order.waybill_name || 'Staff')} · ${TF.esc(order.waybill_at)}</p>` : ''}
        ${order.pickup_at ? `<p>Pickup: ${TF.esc(order.pickup_name || 'Staff')} · ${TF.esc(order.pickup_at)}</p>` : ''}
        ${queueOf(order)==='missing' ? `<label>J&amp;T order number (optional)<input id="wbJtOrder" placeholder="Order number before scan"></label><button class="btn primary" id="wbCreatedBtn" type="button">Mark Waybill Created</button>` : ''}
        ${order.jt_order_number ? `<p>J&amp;T order number: ${TF.esc(order.jt_order_number)}</p>` : ''}
        ${queueOf(order)==='ready' ? '<button class="btn primary" id="wbPickupBtn" type="button">Confirm J&amp;T Pickup</button>' : ''}
      </section>
      <section class="waybill-section">
        <div class="dialog-section-head"><h4>Order items</h4><button id="wbCopyItemsBtn" class="btn small" type="button">Copy order details</button></div>
        <div class="simple-lines">${items.map((item) => `<div class="simple-line"><strong>${TF.esc(item.category || 'Item')}</strong><span>${TF.num(item.quantity)} pcs • ${TF.money(item.line_total)}</span></div>`).join('') || '<div class="empty">No items</div>'}</div>
      </section>

      <section class="waybill-section">
        <div class="dialog-section-head"><div><h4>Barcode / waybill</h4><p class="muted">Optional barcode attachment for reference only; J&amp;T attaches the physical waybill at its hub.</p></div>${order.waybill_storage_path ? '<button id="wbOpenFileBtn" class="btn small" type="button">Open file</button>' : ''}</div>
        <div id="wbPreviewBox" class="waybill-preview-box">${order.waybill_storage_path ? '<div class="muted">Loading waybill preview…</div>' : '<div class="waybill-panel-empty">No waybill uploaded yet.</div>'}</div>
      </section>

      <section class="waybill-section">
        <div class="dialog-section-head"><div><h4>Tracking and optional barcode file</h4><p class="muted">After J&amp;T picks up and scans the parcel, enter the actual tracking number and save as shipped. No file upload is required for shipping.</p></div></div>
        <form id="wbForm" class="form-grid cols-2">
          <label>J&amp;T tracking number <small>(after scan)</small><input id="wbTrackingInput" value="${TF.esc(order.tracking_number || '')}" placeholder="Scan / enter tracking later"></label>
          <label>Barcode / waybill file<input id="wbFileInput" type="file" accept="image/*,application/pdf"></label>
          <label class="span-2">Internal note<textarea id="wbInternalNote" placeholder="Optional note, for example: waybill generated and ready to scan."></textarea></label>
          <div class="waybill-inline-actions span-2">
            <button class="btn primary" id="wbSaveBtn">Save barcode</button>
            <button class="btn" id="wbMarkShippedBtn" type="button" ${queueOf(order) === "tracking" ? "" : "disabled"}>Save tracking &amp; mark shipped</button>
            <button class="btn" id="wbCopyTrackingBtn" type="button">Copy tracking</button>
          </div>
          <div class="span-2 muted small-note">Save barcode is optional. Use Save tracking &amp; mark shipped after the courier scan.</div>
        </form>
      </section>`;

    TF.$('wbCreatedBtn')?.addEventListener('click',()=>shipmentAction(order,'waybill',TF.$('wbJtOrder')?.value));
    TF.$('wbPickupBtn')?.addEventListener('click',()=>{if(confirm('Confirm this parcel was physically handed to J&T?')) shipmentAction(order,'pickup');});
    TF.$('wbCopyItemsBtn')?.addEventListener('click', () => {
      const text = `${order.order_number}\n${items.map((item) => `${item.category} — ${TF.num(item.quantity)} pcs — ${TF.money(item.line_total)}`).join('\n')}`;
      TF.copyText(text, 'Order details copied');
    });
    TF.$('wbCopyTrackingBtn')?.addEventListener('click', () => TF.copyText(order.tracking_number || '', 'Tracking copied'));
    TF.$('wbForm')?.addEventListener('submit', saveWaybill);
    TF.$('wbMarkShippedBtn')?.addEventListener('click', markShipped);

    if (order.waybill_storage_path) {
      try {
        currentPreviewUrl = await signedWaybillUrl(order.waybill_storage_path);
        const preview = TF.$('wbPreviewBox');
        if (!preview) return;
        if (!currentPreviewUrl) {
          preview.innerHTML = '<div class="notice danger">The waybill file could not be opened.</div>';
        } else if (!isPreviewable(order.waybill_storage_path)) {
          preview.innerHTML = '<div class="waybill-panel-empty">Preview is not available for this file type. Use the Open file button.</div>';
        } else if (/\.pdf$/i.test(order.waybill_storage_path)) {
          preview.innerHTML = `<iframe class="waybill-preview-frame" src="${TF.esc(currentPreviewUrl)}"></iframe>`;
        } else {
          preview.innerHTML = `<img class="waybill-preview-image" src="${TF.esc(currentPreviewUrl)}" alt="Waybill preview">`;
        }
        TF.$('wbOpenFileBtn')?.addEventListener('click', () => window.open(currentPreviewUrl, '_blank', 'noopener'));
      } catch (error) {
        TF.fail(error, 'Waybill preview failed');
        TF.$('wbPreviewBox').innerHTML = '<div class="notice danger">The waybill preview failed to load.</div>';
      }
    }
  }

  async function shipmentAction(order,action,jt=null) {
    const button=TF.$(action==='waybill'?'wbCreatedBtn':'wbPickupBtn');
    TF.setLoading(button,true,'Saving…');
    try {
      const result=await TF.state.supa.rpc('fulfillment_action_v1',{p_order_id:order.id,p_action:action,p_jt_order_number:jt||null});
      if(result.error) throw result.error;
      TF.toast(action==='waybill'?'Waybill created':'Pickup confirmed');
      await load();
    } catch(error){ TF.fail(error,'Shipment update failed'); }
    finally{TF.setLoading(button,false);}
  }
  async function uploadWaybill(file, orderId) {
    const safe = file.name.replace(/[^a-zA-Z0-9._-]/g, '-');
    const path = `${TF.state.session.user.id}/orders/${orderId}/${TF.today()}-${crypto.randomUUID()}-${safe}`;
    const result = await TF.state.supa.storage.from('waybills').upload(path, file, {
      contentType: file.type || 'application/octet-stream',
      upsert: false
    });
    if (result.error) throw result.error;
    return path;
  }

  async function saveWaybill(event) {
    event.preventDefault();
    const order = orders.find((row) => row.id === selectedId);
    if (!order) return;
    const button = TF.$('wbSaveBtn');
    TF.setLoading(button, true, 'Saving…');
    try {
      const tracking = ['tracking','shipped','delivered'].includes(queueOf(order)) ? TF.$('wbTrackingInput').value.trim() : '';
      const file = TF.$('wbFileInput').files?.[0];
      const note = TF.$('wbInternalNote').value.trim();
      if (!file && !order.waybill_storage_path) throw new Error('Upload the J&T barcode / waybill first.');
      const storagePath = file ? await uploadWaybill(file, order.id) : order.waybill_storage_path;
      const result = await TF.state.supa.rpc('save_order_waybill_v1', {
        p_order_id: order.id,
        p_tracking_number: tracking || null,
        p_waybill_storage_path: storagePath,
        p_fulfillment_method: 'jnt',
        p_status_note: note || (tracking ? 'Barcode and tracking saved from the Waybill tab' : 'Barcode uploaded; tracking will be added after scan')
      });
      if (result.error) throw result.error;
      TF.toast(tracking ? 'Barcode and tracking saved' : 'Barcode saved — tracking can be added after scan');
      await load();
    } catch (error) {
      TF.fail(error, 'Waybill save failed');
    } finally {
      TF.setLoading(button, false);
    }
  }

  async function markShipped() {
    const order = orders.find((row) => row.id === selectedId);
    if (!order) return;
    const button = TF.$('wbMarkShippedBtn');
    TF.setLoading(button, true, 'Marking…');
    try {
      const tracking = TF.$('wbTrackingInput').value.trim() || order.tracking_number || '';
      if (!tracking) throw new Error('Add the actual J&T tracking number first.');
      if (!confirm('Confirm this is the actual tracking number after J&T scan, not the J&T order number?')) return;
      if (queueOf(order) !== 'tracking') throw new Error('Confirm J&T pickup first.');
      const result = await TF.state.supa.rpc('update_order_operations_v14', {
        p_order_id: order.id,
        p_status: 'shipped',
        p_fulfillment_method: 'jnt',
        p_tracking_number: tracking,
        p_actual_courier_cost: order.courier_cost_finalized ? order.actual_courier_cost : null,
        p_shipped_date: order.shipped_at ? String(order.shipped_at).slice(0, 10) : TF.today(),
        p_delivered_date: null,
        p_customer_update_note: order.customer_update_note || '',
        p_status_note: 'Marked shipped from Waybill tab'
      });
      if (result.error) throw result.error;
      TF.toast('Order marked shipped');
      await load();
    } catch (error) {
      TF.fail(error, 'Ship update failed');
    } finally {
      TF.setLoading(button, false);
    }
  }

  async function loadRowsInChunks(table, selectColumns, filterColumn, ids, chunkSize = 150) {
    const rows = [];
    for (let i = 0; i < ids.length; i += chunkSize) {
      const chunk = ids.slice(i, i + chunkSize);
      const result = await TF.state.supa.from(table).select(selectColumns).in(filterColumn, chunk);
      if (result.error) throw result.error;
      rows.push(...(result.data || []));
    }
    return rows;
  }

  async function load() {
    // Pull the daily-ops view first, then identify J&T orders in the browser.
    // We intentionally avoid an exact server-side equality filter because older
    // records may contain values such as "J&T", "JNT", or "jnt".
    const all=[];
    for(let from=0;;from+=1000){
      const result=await TF.state.supa.from('v_daily_ops_orders_v16').select('*').in('status',['ready_to_ship','shipped','delivered']).order('order_date',{ascending:true}).order('id',{ascending:true}).range(from,from+999);
      if(result.error) throw result.error;
      all.push(...(result.data||[]));
      if((result.data||[]).length<1000) break;
    }
    const baseRows=all.filter(isJnt);
    const ids = baseRows.map((row) => row.id).filter(Boolean);

    if (!ids.length) {
      orders = [];
      itemMap = new Map();
      refreshCounts();
      renderTable();
      return;
    }

    // Query in small chunks so a large number of orders cannot create an
    // oversized Supabase URL / 400 Bad Request.
    const [orderRows, itemRows, workflowRows] = await Promise.all([
      loadRowsInChunks(
        'orders',
        'id,waybill_storage_path,waybill_uploaded_at,waybill_uploaded_by,tracking_number,fulfillment_method,status',
        'id',
        ids
      ),
      loadRowsInChunks(
        'order_items',
        'order_id,category_id,quantity,line_total,line_number',
        'order_id',
        ids
      ),
      loadRowsInChunks('fulfillment_workflow_v1','*','order_id',ids)
    ]);

    const orderExtras = new Map(orderRows.map((row) => [row.id, row]));
    const nextItemMap = new Map();

    itemRows
      .sort((a, b) => String(a.order_id).localeCompare(String(b.order_id)) || TF.num(a.line_number) - TF.num(b.line_number))
      .forEach((item) => {
        const category = TF.state.categoryById.get(item.category_id);
        const normalizedItem = {
          ...item,
          category: category?.name || 'Item',
          category_code: category?.code || ''
        };
        if (!nextItemMap.has(item.order_id)) nextItemMap.set(item.order_id, []);
        nextItemMap.get(item.order_id).push(normalizedItem);
      });

    itemMap = nextItemMap;
    const workflow = new Map(workflowRows.map(row=>[row.order_id,row]));
    orders = baseRows.map((row) => ({ ...row, ...(orderExtras.get(row.id) || {}), ...(workflow.get(row.id)||{}) }));
    refreshCounts();
    renderTable();
  }

  function bindFilters() {
    TF.$('wbSearch').addEventListener('input', renderTable);
    TF.$('wbQueueFilter').addEventListener('change', (event) => { q.queue = event.target.value; renderTable(); });
    TF.$('wbStatusFilter').addEventListener('change', (event) => { q.status = event.target.value; renderTable(); });
    TF.$('wbDatePreset').addEventListener('change', (event) => { q.preset = event.target.value; renderTable(); });
    TF.$('wbClearBtn').addEventListener('click', () => {
      TF.$('wbSearch').value = '';
      TF.$('wbQueueFilter').value = 'all';
      TF.$('wbStatusFilter').value = 'all';
      TF.$('wbDatePreset').value = 'all';
      q.queue = 'all'; q.status = 'all'; q.preset = 'all';
      renderTable();
    });
    TF.$('waybillTableWrap').addEventListener('click', (event) => {
      const rowButton = event.target.closest('[data-open-waybill]');
      const row = event.target.closest('[data-waybill-row]');
      const id = rowButton?.dataset.openWaybill || row?.dataset.waybillRow;
      if (!id) return;
      selectedId = id;
      renderTable();
    });
    TF.$$('a[data-queue-card]').forEach((card) => card.addEventListener('click', (event) => {
      event.preventDefault();
      const queue = card.dataset.queueCard || 'all';
      q.queue = queue;
      TF.$('wbQueueFilter').value = queue;
      renderTable();
    }));
    window.addEventListener('twofly:refresh', async () => {
      try {
        await load();
      } catch (error) {
        TF.fail(error, 'Refresh failed');
      }
    });
  }

  async function init() {
    await TF.ready;
    bindFilters();
    await load();
  }

  init().catch((error) => TF.fail(error, 'Waybill page failed'));
})();
