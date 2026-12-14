(() => {
  'use strict';
  const TF = window.TwoFly;
  let shipments = [], bookingAccounts=[];
  const bookingOptions=(value='')=>'<option value="">Select J&T account</option>'+bookingAccounts.filter(a=>a.active).map(a=>'<option value="'+TF.esc(a.id)+'"'+(value===a.id?' selected':'')+'>'+TF.esc(a.label)+'</option>').join('');
  async function loadBookingAccounts(){const r=await TF.state.supa.rpc('shipment_followup_accounts_v1');if(r.error)throw r.error;bookingAccounts=r.data||[];const select=TF.$('shipmentBookingAccount'),old=select.value;select.innerHTML=bookingOptions(old);if(bookingAccounts.some(a=>a.active&&a.id===old))select.value=old;}
  function selectedBookingAccount(){const id=TF.$('shipmentBookingAccount').value;if(!id)throw Error('Select the J&T booking account first. Add accounts in Shipment Follow-ups if needed.');return id;}
  let selectedId = null;
  const selected = new Set();

  const queueLabels = {
    needs_waybill: 'Needs Waybill',
    awaiting_pickup: 'Awaiting Pickup',
    awaiting_tracking: 'Awaiting Tracking',
    shipped: 'Shipped',
    delivered: 'Delivered'
  };

  function stageSince(row) {
    if (row.status === 'needs_waybill') return row.created_at || row.order_date;
    if (row.status === 'awaiting_pickup') return row.waybill_at || row.created_at;
    if (row.status === 'awaiting_tracking') return row.pickup_at || row.waybill_at || row.created_at;
    if (row.status === 'shipped') return row.shipped_at || row.pickup_at;
    return row.delivered_at || row.shipped_at;
  }

  function waitingDays(row) {
    return TF.daysBetween(stageSince(row));
  }

  function isOverdue(row) {
    if (!['needs_waybill','awaiting_pickup','awaiting_tracking'].includes(row.status)) return false;
    return waitingDays(row) >= 1;
  }

  function invoiceMissing(row) {
    return !row.historical_import && ['shipped','delivered'].includes(String(row.order_status || '')) && !row.invoice_sent_at;
  }

  function searchText(row) {
    return [
      row.customer_name,row.phone,row.order_number,row.shipment_id,
      row.jt_order_number,row.tracking_number,row.address
    ].join(' ').toLowerCase();
  }

  function queueMatches(row, queue) {
    if (queue === 'all') return true;
    if (queue === 'invoice_not_sent') return invoiceMissing(row);
    if (queue === 'overdue') return isOverdue(row);
    return row.status === queue;
  }

  function filteredRows() {
    const search = TF.$('shipmentSearch').value.trim().toLowerCase();
    const queue = TF.$('shipmentQueue').value;
    const start = TF.$('shipmentDateStart').value;
    const end = TF.$('shipmentDateEnd').value;
    const sort = TF.$('shipmentSort').value;
    const rows = shipments.filter((row) => {
      if (!queueMatches(row, queue)) return false;
      if (search && !searchText(row).includes(search)) return false;
      if (!TF.dateInRange(row.order_date, start, end)) return false;
      return true;
    });
    rows.sort((a,b) => {
      const av = TF.isoDate(a.order_date), bv = TF.isoDate(b.order_date);
      if (sort === 'newest') return bv.localeCompare(av) || String(b.created_at).localeCompare(String(a.created_at));
      return av.localeCompare(bv) || String(a.created_at).localeCompare(String(b.created_at));
    });
    return rows;
  }

  function countUniqueOrders(rows) {
    return new Set(rows.map((row) => row.order_id)).size;
  }

  function refreshCounts() {
    if (TF.$('shipTotal')) TF.$('shipTotal').textContent = shipments.length.toLocaleString();
    TF.$('shipNeedsWaybill').textContent = shipments.filter(r => r.status === 'needs_waybill').length.toLocaleString();
    TF.$('shipAwaitingPickup').textContent = shipments.filter(r => r.status === 'awaiting_pickup').length.toLocaleString();
    TF.$('shipAwaitingTracking').textContent = shipments.filter(r => r.status === 'awaiting_tracking').length.toLocaleString();
    TF.$('shipShipped').textContent = shipments.filter(r => r.status === 'shipped').length.toLocaleString();
    TF.$('shipDelivered').textContent = shipments.filter(r => r.status === 'delivered').length.toLocaleString();
    TF.$('shipOverdue').textContent = shipments.filter(isOverdue).length.toLocaleString();
    TF.$('shipInvoiceMissing').textContent = countUniqueOrders(shipments.filter(invoiceMissing)).toLocaleString();
  }

  function queuePill(row) {
    const cls = row.status === 'needs_waybill' || isOverdue(row) ? 'warn' : ['shipped','delivered'].includes(row.status) ? 'ok' : '';
    return `<span class="pill ${cls}">${TF.esc(queueLabels[row.status] || row.status)}</span>`;
  }

  function trackingCell(row) {
    if (row.status === 'awaiting_tracking') {
      return `<input class="shipment-inline-tracking" data-tracking-input="${row.id}" placeholder="Actual J&T tracking" value="${TF.esc(row.tracking_number || '')}">`;
    }
    return `<strong>${TF.esc(row.tracking_number || '—')}</strong>`;
  }

  function shipmentActionButton(row) {
    if (invoiceMissing(row)) return `<button class="shipment-next-btn invoice" data-shipment-next="invoice" data-id="${row.id}">▤ Mark Invoice Sent</button>`;
    if (row.status==='needs_waybill') return `<button class="shipment-next-btn" data-shipment-next="waybill" data-id="${row.id}">▣ Waybill Created</button>`;
    if (row.status==='awaiting_pickup') return `<button class="shipment-next-btn pickup" data-shipment-next="pickup" data-id="${row.id}">▱ Confirm Pickup</button>`;
    if (row.status==='awaiting_tracking') return `<div class="shipment-tracking-action"><input data-tracking-input="${row.id}" placeholder="Enter actual J&T tracking" value="${TF.esc(row.tracking_number||'')}"><button class="shipment-next-btn" data-shipment-next="ship" data-id="${row.id}">↗ Save Tracking</button></div>`;
    return `<button class="shipment-detail-btn" data-open-shipment="${row.id}">View Details</button>`;
  }

  function sectionRows(rows,label,tone,subtitle) {
    if (!rows.length) return '';
    return `<section class="shipment-stage-section ${tone}">
      <header class="shipment-stage-head"><div><h4>${label} <span>${rows.length}</span></h4><p>${subtitle}</p></div></header>
      <div class="mobile-shipment-list">
        ${rows.map(row=>`<article class="mobile-shipment-card ${isOverdue(row)?'is-overdue':''}" data-shipment-row="${row.id}">
          <div class="mobile-shipment-head">
            <div><strong>${TF.esc(row.shipment_id)}</strong><small>${TF.esc(row.order_number)} · Parcel ${row.parcel_number}</small></div>
            ${queuePill(row)}
          </div>
          <div class="mobile-shipment-customer"><strong>${TF.esc(row.customer_name||'—')}</strong><small>${TF.esc(row.phone||'')} · ${TF.num(row.total_quantity).toLocaleString()} pcs</small></div>
          <div class="mobile-shipment-meta">
            <div><span>J&T Order #</span><strong>${TF.esc(row.jt_order_number||'Not yet')}</strong></div>
            <div><span>Waiting</span><strong>${waitingDays(row)}d</strong></div>
          </div>
          <div class="mobile-shipment-next">${shipmentActionButton(row)}</div>
          <button class="mobile-open-details" type="button" data-open-shipment="${row.id}">View shipment details</button>
        </article>`).join('')}
      </div>
      <div class="shipment-stage-table-wrap"><table class="shipment-stage-table">
        <thead><tr><th></th><th>Shipment ID</th><th>Parcel</th><th>Customer</th><th>Order No.</th><th>Items</th><th>J&T Status</th><th>Created</th><th>Next Step</th></tr></thead>
        <tbody>${rows.map(row=>`<tr data-shipment-row="${row.id}" class="${isOverdue(row)?'is-overdue':''}">
          <td><input type="checkbox" data-select-shipment="${row.id}" ${selected.has(row.id)?'checked':''}></td>
          <td><strong>${TF.esc(row.shipment_id)}</strong></td>
          <td><strong>Parcel ${row.parcel_number}</strong><small>${TF.esc(row.jt_order_number||'No J&T order #')}</small></td>
          <td><strong>${TF.esc(row.customer_name||'—')}</strong><small>${TF.esc(row.phone||'')}</small></td>
          <td><a href="./orderpage.html?open=${encodeURIComponent(row.order_id)}">${TF.esc(row.order_number)}</a></td>
          <td><strong>${TF.num(row.total_quantity).toLocaleString()} pcs</strong></td>
          <td>${queuePill(row)}</td>
          <td><strong>${TF.formatDate(row.created_at)}</strong><small>${TF.formatDateTime(row.created_at).split('·').pop()||''}</small></td>
          <td>${shipmentActionButton(row)}</td>
        </tr>`).join('')}</tbody>
      </table></div>
    </section>`;
  }

  function renderTable() {
    const rows=filteredRows();
    TF.$('shipmentResultCount').textContent=`${rows.length.toLocaleString()} parcel${rows.length===1?'':'s'} in this view`;
    const needs=rows.filter(r=>r.status==='needs_waybill');
    const pickup=rows.filter(r=>r.status==='awaiting_pickup');
    const tracking=rows.filter(r=>r.status==='awaiting_tracking');
    const invoices=rows.filter(invoiceMissing);
    const shipped=rows.filter(r=>r.status==='shipped'&&!invoiceMissing(r));
    const delivered=rows.filter(r=>r.status==='delivered'&&!invoiceMissing(r));

    TF.$('shipmentTable').innerHTML=
      sectionRows(needs,'Needs Waybill','needs','Shipments ready for J&T waybill creation.')+
      sectionRows(pickup,'Awaiting Pickup','pickup','Waybill created. Ready for physical J&T pickup.')+
      sectionRows(tracking,'Awaiting Tracking','tracking','Picked up by J&T. Enter the actual tracking number to continue.')+
      sectionRows(invoices,'Invoice Not Sent','invoice','Shipment completed but invoice confirmation is still pending.')+
      sectionRows(shipped,'Shipped','done','Tracking saved and parcel shipped.')+
      sectionRows(delivered,'Delivered','done','Completed J&T parcels.')+
      (!rows.length?'<div class="empty shipment-empty">No shipments match this view.</div>':'');

    TF.$('shipmentPanel')?.classList.add('hidden');
  }

  async function signedFileUrl(path) {
    if (!path) return '';
    const result = await TF.state.supa.storage.from('waybills').createSignedUrl(path,3600);
    if (result.error) throw result.error;
    return result.data?.signedUrl || '';
  }

  async function loadEvents(orderId) {
    const result = await TF.state.supa.from('fulfillment_events_v2').select('*').eq('order_id',orderId).order('created_at',{ascending:false}).limit(100);
    if (result.error) return [];
    return result.data || [];
  }

  function orderParcelRows(orderId) {
    return shipments.filter(row => row.order_id === orderId).sort((a,b) => a.parcel_number-b.parcel_number);
  }

  function canChangeParcelCount(orderId) {
    const rows = orderParcelRows(orderId);
    return rows.length > 0 && rows.every(row => row.status === 'needs_waybill');
  }

  async function renderPanel() {
    const panel = TF.$('shipmentPanel');
    const row = shipments.find(item => item.id === selectedId);
    if (!row) {
      panel.innerHTML = '<div class="waybill-panel-empty">Select a parcel to manage it.</div>';
      return;
    }
    const parcels = orderParcelRows(row.order_id);
    const events = await loadEvents(row.order_id);
    const booking=await TF.state.supa.rpc('shipment_followup_record_v1',{p_order_id:row.order_id,p_shipment_id:row.id});
    if(selectedId!==row.id)return;
    const linked=booking.data||{};

    let action = '';
    if (row.status === 'needs_waybill') {
      action = `<label>J&T booking account<select id="panelJtAccount">${bookingOptions(linked.account_id||TF.$('shipmentBookingAccount').value)}</select></label><label>J&T order number <small>(optional)</small><input id="panelJtOrder" value="${TF.esc(linked.booking_ref||row.jt_order_number || '')}" placeholder="Available when waybill is created"></label>
        <button id="panelWaybillBtn" class="btn primary" type="button">Mark Waybill Created</button>`;
    } else if (row.status === 'awaiting_pickup') {
      action = `<div class="notice">Only confirm after this physical parcel has been handed to J&T.</div>
        <button id="panelPickupBtn" class="btn primary" type="button">Confirm J&T Pickup</button>`;
    } else if (row.status === 'awaiting_tracking') {
      action = `<label>Actual J&T tracking number<input id="panelTracking" value="${TF.esc(row.tracking_number || '')}" placeholder="Enter only after J&T scan"></label>
        <button id="panelShipBtn" class="btn primary" type="button">Save Tracking &amp; Mark Shipped</button>`;
    } else {
      action = `<div class="simple-line"><strong>Actual tracking</strong><span>${TF.esc(row.tracking_number || '—')}</span></div>
        <button id="panelCopyTracking" class="btn" type="button">Copy Tracking Number</button>`;
    }

    panel.innerHTML = `
      <div class="waybill-panel-head">
        <div><h3>${TF.esc(row.shipment_id)}</h3><p>${TF.esc(row.order_number)} · Parcel ${row.parcel_number} of ${parcels.length}</p></div>
        <div>${queuePill(row)}</div>
      </div>
      <div class="waybill-info-grid">
        <div><span>Customer</span><strong>${TF.esc(row.customer_name || '—')}</strong></div>
        <div><span>Phone</span><strong>${TF.esc(row.phone || '—')}</strong></div>
        <div><span>Order date</span><strong>${TF.formatDate(row.order_date)}</strong></div><div><span>Booking account</span><strong>${TF.esc(linked.account_name||'Unknown account')}</strong></div>
        <div><span>Total pieces</span><strong>${TF.num(row.total_quantity).toLocaleString()}</strong></div>
        <div class="span-2"><span>Address</span><strong>${TF.esc(row.address || '—')}</strong></div>
      </div>

      <section class="waybill-section">
        <div class="dialog-section-head"><div><h4>Parcel setup</h4><p class="muted">Use more than one parcel only when this order physically needs multiple boxes.</p></div></div>
        <div class="form-grid cols-2">
          <label>Number of parcels<input id="panelParcelCount" type="number" min="1" max="20" value="${parcels.length}" ${canChangeParcelCount(row.order_id) ? '' : 'disabled'}></label>
          <div class="waybill-inline-actions"><button id="panelParcelCountBtn" class="btn" type="button" ${canChangeParcelCount(row.order_id) ? '' : 'disabled'}>Update Parcel Count</button></div>
        </div>
        <div class="simple-lines">${parcels.map(p => `<div class="simple-line"><strong>${TF.esc(p.shipment_id)}</strong><span>Parcel ${p.parcel_number} · ${TF.esc(queueLabels[p.status] || p.status)}</span></div>`).join('')}</div>
      </section>

      <section class="waybill-section">
        <div class="dialog-section-head"><div><h4>Current action</h4><p class="muted">Each step records the logged-in staff member and timestamp.</p></div></div>
        <div class="form-grid">${action}</div>
      </section>

      <section class="waybill-section">
        <div class="dialog-section-head"><div><h4>Optional barcode / waybill file</h4><p class="muted">This file is never required to move the parcel forward.</p></div></div>
        <input id="panelWaybillFile" type="file" accept="image/*,application/pdf">
        <div class="waybill-inline-actions">
          <button id="panelUploadFileBtn" class="btn" type="button">Upload File</button>
          ${row.waybill_storage_path ? '<button id="panelOpenFileBtn" class="btn" type="button">Open Existing File</button>' : ''}
        </div>
      </section>

      ${invoiceMissing(row) ? `<section class="waybill-section"><div class="notice warn">This shipped order still has no invoice confirmation.</div><button id="panelInvoiceBtn" class="btn primary" type="button">Mark Invoice Sent</button></section>` : ''}

      <section class="waybill-section">
        <div class="dialog-section-head"><div><h4>Activity</h4><p class="muted">Latest fulfillment actions for this order.</p></div></div>
        <div class="timeline">${events.map(e => `<div class="timeline-item"><span></span><div><strong>${TF.esc(String(e.action || '').replaceAll('_',' '))}</strong><small>${TF.formatDateTime(e.created_at)} · ${TF.esc(e.actor_name || 'System')}</small>${e.previous_status !== e.new_status ? `<p>${TF.esc(e.previous_status || '—')} → ${TF.esc(e.new_status || '—')}</p>` : ''}</div></div>`).join('') || '<div class="empty">No fulfillment activity yet.</div>'}</div>
      </section>

      <div class="waybill-inline-actions"><a class="btn" href="./orderpage.html?open=${encodeURIComponent(row.order_id)}">Open Order</a></div>
    `;

    TF.$('panelParcelCountBtn')?.addEventListener('click', () => updateParcelCount(row));
    TF.$('panelWaybillBtn')?.addEventListener('click', () => shipmentAction(row,'waybill',{jt:TF.$('panelJtOrder').value,account:TF.$('panelJtAccount').value}).catch(e=>TF.fail(e,'Waybill update failed')));
    TF.$('panelPickupBtn')?.addEventListener('click', () => {
      if (confirm('Confirm this parcel was physically handed to J&T?')) shipmentAction(row,'pickup');
    });
    TF.$('panelShipBtn')?.addEventListener('click', () => shipmentAction(row,'ship',{tracking:TF.$('panelTracking').value}));
    TF.$('panelCopyTracking')?.addEventListener('click', () => TF.copyText(row.tracking_number || '','Tracking copied'));
    TF.$('panelUploadFileBtn')?.addEventListener('click', () => uploadParcelFile(row));
    TF.$('panelOpenFileBtn')?.addEventListener('click', async () => {
      const url = await signedFileUrl(row.waybill_storage_path);
      if (url) window.open(url,'_blank','noopener');
    });
    TF.$('panelInvoiceBtn')?.addEventListener('click', () => markInvoice(row.order_id));
  }

  async function shipmentAction(row, action, values={}) {
    const args = {
      p_order_id: row.order_id,
      p_action: action,
      p_shipment_row_id: row.id,
      p_jt_order_number: values.jt || null,
      p_tracking_number: values.tracking || null,
      p_hold_reason: null
    };
    if (action === 'ship' && !String(values.tracking || '').trim()) {
      TF.toast('Enter the actual J&T tracking number first',true); return;
    }
    if(action==='waybill'&&!values.account)throw Error('Select the actual J&T booking account first.');
    const result = action==='waybill'?await TF.state.supa.rpc('shipment_followup_action_v1',{p_order_id:row.order_id,p_shipment_id:row.id,p_action:'waybill',p_account:values.account,p_booking:values.jt||null}):await TF.state.supa.rpc('fulfillment_action_v2',args);
    if (result.error) throw result.error;
    TF.toast(action === 'waybill' ? 'Waybill created' : action === 'pickup' ? 'Pickup confirmed' : 'Tracking saved and parcel shipped');
    await load();
  }

  async function updateParcelCount(row) {
    const count = Number(TF.$('panelParcelCount').value || 0);
    if (!Number.isInteger(count) || count < 1 || count > 20) { TF.toast('Parcel count must be 1 to 20',true); return; }
    if (!confirm(`Set ${row.order_number} to ${count} parcel${count === 1 ? '' : 's'}?`)) return;
    const result = await TF.state.supa.rpc('fulfillment_set_parcel_count_v2',{p_order_id:row.order_id,p_count:count});
    if (result.error) throw result.error;
    TF.toast('Parcel count updated');
    await load();
  }

  async function uploadParcelFile(row) {
    const file = TF.$('panelWaybillFile')?.files?.[0];
    if (!file) { TF.toast('Choose a file first',true); return; }
    const safe = file.name.replace(/[^a-zA-Z0-9._-]/g,'-');
    const path = `${TF.state.session.user.id}/shipments/${row.id}/${TF.today()}-${crypto.randomUUID()}-${safe}`;
    const upload = await TF.state.supa.storage.from('waybills').upload(path,file,{contentType:file.type || 'application/octet-stream',upsert:false});
    if (upload.error) throw upload.error;
    const save = await TF.state.supa.rpc('fulfillment_attach_waybill_v2',{p_shipment_row_id:row.id,p_storage_path:path});
    if (save.error) throw save.error;
    TF.toast('Waybill file uploaded');
    await load();
  }

  async function markInvoice(orderId) {
    const result = await TF.state.supa.rpc('fulfillment_action_v2',{
      p_order_id:orderId,p_action:'invoice_sent',p_shipment_row_id:null,
      p_jt_order_number:null,p_tracking_number:null,p_hold_reason:null
    });
    if (result.error) throw result.error;
    TF.toast('Invoice marked sent');
    await load();
  }

  function selectedRows() {
    return shipments.filter(row => selected.has(row.id));
  }

  async function bulkAction(action) {
    const eligible = selectedRows().filter(row =>
      action === 'waybill' ? row.status === 'needs_waybill' :
      action === 'pickup' ? row.status === 'awaiting_pickup' : false
    );
    if (!eligible.length) { TF.toast('No eligible selected parcels',true); return; }
    if (!confirm(`${action === 'waybill' ? 'Mark waybill created for' : 'Confirm physical pickup for'} ${eligible.length} selected parcel(s)?`)) return;
    let result;
    if(action==='waybill'){const account=selectedBookingAccount();if(eligible.length>100)throw Error('Select up to 100 parcels per account.');const label=bookingAccounts.find(a=>a.id===account)?.label;if(!confirm('Confirm all selected parcels were booked in '+label+'?'))return;result=await TF.state.supa.rpc('shipment_followup_waybill_batch_v1',{p_ids:eligible.map(r=>r.id),p_account:account});}
    else result=await TF.state.supa.rpc('fulfillment_bulk_action_v2',{p_shipment_ids:eligible.map(r=>r.id),p_action:action});
    if (result.error) throw result.error;
    selected.clear();
    TF.toast(`${eligible.length} parcel(s) updated`);
    await load();
  }

  async function bulkTracking() {
    const rows = selectedRows().filter(row => row.status === 'awaiting_tracking');
    const payload = rows.map(row => ({
      shipment_id:row.id,
      tracking_number:document.querySelector(`[data-tracking-input="${row.id}"]`)?.value.trim() || ''
    })).filter(row => row.tracking_number);
    if (!payload.length) { TF.toast('Select Awaiting Tracking parcels and enter tracking numbers',true); return; }
    if (!confirm(`Save tracking and mark ${payload.length} parcel(s) shipped?`)) return;
    const result = await TF.state.supa.rpc('fulfillment_bulk_tracking_v2',{p_rows:payload});
    if (result.error) throw result.error;
    selected.clear();
    TF.toast(`${payload.length} tracking number(s) saved`);
    await load();
  }

  async function bulkInvoice() {
    const orderIds = [...new Set(selectedRows().filter(invoiceMissing).map(row => row.order_id))];
    if (!orderIds.length) { TF.toast('No selected shipped orders need invoice confirmation',true); return; }
    if (!confirm(`Mark invoice sent for ${orderIds.length} order(s)?`)) return;
    const result = await TF.state.supa.rpc('fulfillment_bulk_invoice_v2',{p_order_ids:orderIds});
    if (result.error) throw result.error;
    selected.clear();
    TF.toast(`${orderIds.length} invoice(s) marked sent`);
    await load();
  }

  async function fetchAll() {
    const all = [];
    for (let from=0; from<100000; from+=1000) {
      const result = await TF.state.supa.from('v_current_fulfillment_shipments_v1').select('*')
        .order('order_date',{ascending:true}).order('parcel_number',{ascending:true}).range(from,from+999);
      if (result.error) throw result.error;
      const page = result.data || [];
      all.push(...page);
      if (page.length < 1000) break;
    }
    return all;
  }

  async function load() {
    shipments = await fetchAll();
    for (const id of [...selected]) if (!shipments.some(row => row.id === id)) selected.delete(id);
    refreshCounts();
    renderTable();
  }

  function bind() {
    TF.$('shipmentSearch').addEventListener('input',renderTable);
    ['shipmentQueue','shipmentDateStart','shipmentDateEnd','shipmentSort'].forEach(id => TF.$(id).addEventListener('change',renderTable));
    TF.$('shipmentClear').addEventListener('click',() => {
      TF.$('shipmentSearch').value='';
      TF.$('shipmentQueue').value='all';
      TF.$('shipmentDateStart').value='';
      TF.$('shipmentDateEnd').value='';
      TF.$('shipmentSort').value='oldest';
      selected.clear();
      renderTable();
    });
    document.querySelectorAll('[data-shipment-queue]').forEach(card => card.addEventListener('click',() => {
      TF.$('shipmentQueue').value=card.dataset.shipmentQueue || 'all';
      renderTable();
    }));
    TF.$('shipmentTable').addEventListener('click',(event) => {
      const check=event.target.closest('[data-select-shipment]');
      if (check) {
        check.checked ? selected.add(check.dataset.selectShipment) : selected.delete(check.dataset.selectShipment);
        return;
      }

      const next=event.target.closest('[data-shipment-next]');
      if (next) {
        const row=shipments.find(item=>item.id===next.dataset.id);
        if (!row) return;
        const action=next.dataset.shipmentNext;
        (async()=>{
          if(action==='waybill') {
            const jt=prompt('J&T order number (optional):',row.jt_order_number||'');
            if(jt===null) return;
            await shipmentAction(row,'waybill',{jt,account:selectedBookingAccount()});
          }
          if(action==='pickup') {
            if(confirm('Confirm this physical parcel was handed to J&T?')) await shipmentAction(row,'pickup');
          }
          if(action==='ship') {
            const tracking=next.closest('[data-shipment-row]')?.querySelector('[data-tracking-input]')?.value.trim()||'';
            await shipmentAction(row,'ship',{tracking});
          }
          if(action==='invoice') await markInvoice(row.order_id);
        })().catch(e=>TF.fail(e,'Shipment update failed'));
        return;
      }

      const open=event.target.closest('[data-open-shipment]');
      if (open) {
        selectedId=open.dataset.openShipment;
        const panel=TF.$('shipmentPanel');
        panel?.classList.remove('hidden');
        renderPanel().catch(e=>TF.fail(e,'Shipment panel failed'));
      }
    });
    TF.$('bulkWaybillBtn').addEventListener('click',()=>bulkAction('waybill').catch(e=>TF.fail(e,'Bulk waybill failed')));
    TF.$('bulkPickupBtn').addEventListener('click',()=>bulkAction('pickup').catch(e=>TF.fail(e,'Bulk pickup failed')));
    TF.$('bulkTrackingBtn').addEventListener('click',()=>bulkTracking().catch(e=>TF.fail(e,'Bulk tracking failed')));
    TF.$('bulkInvoiceBtn').addEventListener('click',()=>bulkInvoice().catch(e=>TF.fail(e,'Bulk invoice failed')));
    window.addEventListener('twofly:refresh',()=>load().catch(e=>TF.fail(e,'Shipment refresh failed')));
    setInterval(()=>{ if(!document.hidden) load().catch(e=>console.warn('Shipment auto-refresh failed',e)); },60000);
  }

  TF.ready.then(async()=>{bind();await Promise.all([loadBookingAccounts(),load()]);}).catch(error=>TF.fail(error,'Shipment Management failed'));
})();