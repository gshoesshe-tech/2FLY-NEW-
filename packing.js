(() => {
  'use strict';
  const TF = window.TwoFly;
  let orders = [];
  let packingOwners = new Map();
  let listing = new Map();

  function isPaid(order) {
    return ['paid', 'overpaid'].includes(String(order.payment_status || '').toLowerCase()) && TF.num(order.pending_payment_count) <= 0;
  }

  function hasFulfillment(order) {
    return ['jnt', 'lalamove', 'walk_in'].includes(String(order.fulfillment_method || '').toLowerCase());
  }

  function fulfillmentText(order) {
    if (order.fulfillment_method === 'jnt') return 'J&T';
    if (order.fulfillment_method === 'lalamove') return 'Lalamove';
    if (order.fulfillment_method === 'walk_in') return 'Walk-in / Pickup';
    return 'Not selected';
  }

  function queueStage(order) {
    return order.status === 'packing' ? 'packing' : listing.get(order.id)?.listed_at ? 'needs' : 'unlisted';
  }

  function ageBase(order) {
    return TF.isoDate(order.order_date || order.created_at);
  }

  function isLateInput(order) {
    const orderDate = TF.isoDate(order.order_date);
    const enteredDate = TF.isoDate(order.created_at);
    return Boolean(orderDate && enteredDate && enteredDate > orderDate);
  }

  function ageDays(order) {
    return TF.daysBetween(ageBase(order));
  }

  function isOverdue(order) {
    const days = ageDays(order);
    return days >= 3;
  }

  function ageLabel(order) {
    const days = ageDays(order);
    if (days === 0) return 'Order date today';
    if (days === 1) return '1 day old';
    return `${days} days old`;
  }

  function ageTone(order) {
    if (isOverdue(order)) return 'overdue';
    if (ageDays(order) >= 1) return 'waiting';
    return 'today';
  }

  function filteredRows() {
    const search = TF.$('packingSearch').value.trim().toLowerCase();
    const dateStart = TF.$('packingDateStart')?.value || '';
    const dateEnd = TF.$('packingDateEnd')?.value || '';
    const assigned = TF.$('packingAssigned')?.value || 'all';
    const stage = TF.$('packingStage').value;
    const fulfillment = TF.$('packingFulfillment').value;
    const sort = TF.$('packingSort').value;
    const rows = orders.filter((order) => {
      if (stage !== 'all' && queueStage(order) !== stage) return false;
      if (fulfillment !== 'all' && String(order.fulfillment_method || 'unselected') !== fulfillment) return false;
      if (search && ![order.order_number, order.customer_name, order.phone, order.facebook_profile].some((value) => String(value || '').toLowerCase().includes(search))) return false;
      if (!TF.dateInRange(order.order_date, dateStart, dateEnd)) return false;
      if (assigned !== 'all') {
        const owner = packingOwners.get(order.id)?.name || '';
        const listedBy = listing.get(order.id)?.listed_name || '';
        if (owner !== assigned && listedBy !== assigned) return false;
      }
      return true;
    });
    rows.sort((a, b) => {
      const av = ageBase(a) || '';
      const bv = ageBase(b) || '';
      if (sort === 'newest') return bv.localeCompare(av) || String(b.created_at || '').localeCompare(String(a.created_at || ''));
      return av.localeCompare(bv) || String(a.created_at || '').localeCompare(String(b.created_at || ''));
    });
    return rows;
  }

  function renderCounts() {
    const needs = orders.filter((order) => queueStage(order) === 'needs').length;
    const active = orders.filter((order) => queueStage(order) === 'packing').length;
    const overdue = orders.filter(isOverdue).length;
    TF.$('packingUnlistedCount').textContent = orders.filter(order => queueStage(order) === 'unlisted').length.toLocaleString();
    TF.$('packingNeedsCount').textContent = needs.toLocaleString();
    TF.$('packingActiveCount').textContent = active.toLocaleString();
    TF.$('packingOverdueCount').textContent = overdue.toLocaleString();
    const navBadge = document.querySelector('[data-packing-nav-count]');
    if (navBadge) navBadge.textContent = orders.length.toLocaleString();
  }

  function actionHtml(order) {
    if (order.status === 'packing') {
      const owner = packingOwners.get(order.id);
      return `<div class="packing-action-stack">${owner ? `<span class="packing-owner">Packing by ${TF.esc(owner.name)}</span>` : ''}<button class="btn primary small" data-packing-action="packed" data-id="${order.id}">Mark Packed</button><a class="btn small" href="./orderpage.html?open=${encodeURIComponent(order.id)}">View</a></div>`;
    }
    if (queueStage(order) === 'unlisted') {
      return `<div class="packing-action-stack"><button class="btn primary small" data-packing-action="list" data-id="${order.id}">Already Listed in Notebook</button><a class="btn small" href="./orderpage.html?open=${encodeURIComponent(order.id)}">View</a></div>`;
    }
    if (!hasFulfillment(order)) {
      return `<div class="packing-action-stack"><a class="btn primary small" href="./orderpage.html?open=${encodeURIComponent(order.id)}">Set Fulfillment</a><span class="muted">Required before packing starts</span></div>`;
    }
    return `<div class="packing-action-stack"><button class="btn primary small" data-packing-action="start" data-id="${order.id}">Start Packing</button><a class="btn small" href="./orderpage.html?open=${encodeURIComponent(order.id)}">View</a></div>`;
  }

  function render() {
    renderCounts();
    const rows = filteredRows();
    TF.$('packingResultCount').textContent = `${rows.length.toLocaleString()} order${rows.length === 1 ? '' : 's'} in this view.`;
    TF.$('packingTable').innerHTML = `<table class="packing-table"><thead><tr><th>Order</th><th>Customer</th><th>Fulfillment</th><th>Pieces</th><th>Stage</th><th>Age</th><th>Action</th></tr></thead><tbody>${rows.map((order) => {
      const stage = queueStage(order);
      const owner = packingOwners.get(order.id);
      return `<tr class="${isOverdue(order) ? 'packing-row-overdue' : ''}">
        <td data-label="Order"><strong>${TF.esc(order.order_number)}</strong><small>Order date: ${TF.formatDate(order.order_date)}</small></td>
        <td data-label="Customer"><strong>${TF.esc(order.customer_name || '—')}</strong><small>${TF.esc(order.phone || '')}</small></td>
        <td data-label="Fulfillment">${TF.esc(fulfillmentText(order))}</td>
        <td data-label="Pieces"><strong>${TF.num(order.total_quantity).toLocaleString()}</strong></td>
        <td data-label="Stage"><span class="packing-stage ${stage === 'packing' ? 'active' : 'needs'}">${stage === 'packing' ? 'PACKING' : stage === 'unlisted' ? 'NOT LISTED' : 'LISTED / NEEDS PACKING'}</span>${isLateInput(order) ? '<small class="packing-late-input">LATE INPUT · prioritize original order date</small>' : ''}${listing.get(order.id)?.listed_at ? `<small>Listed by ${TF.esc(listing.get(order.id).listed_name || 'Staff')} · ${TF.esc(TF.formatDateTime(listing.get(order.id).listed_at))}</small>` : ''}${owner && stage === 'packing' ? `<small>Packing by ${TF.esc(owner.name)}</small>` : ''}</td>
        <td data-label="Age"><span class="packing-age ${ageTone(order)}">${TF.esc(ageLabel(order))}</span><small>${TF.formatDate(ageBase(order))}</small></td>
        <td data-label="Action">${actionHtml(order)}</td>
      </tr>`;
    }).join('') || '<tr><td colspan="7" class="empty ok-empty">Packing queue is clear.</td></tr>'}</tbody></table>`;
  }

  async function loadPackingOwners() {
    packingOwners = new Map();
    const ids = orders.filter((order) => order.status === 'packing').map((order) => order.id);
    for (let i = 0; i < ids.length; i += 100) {
      const result = await TF.state.supa
        .from('v_order_activity_v14')
        .select('order_id,new_status,created_at,full_name,email')
        .in('order_id', ids.slice(i, i + 100))
        .eq('new_status', 'packing')
        .order('created_at', { ascending: false });
      if (result.error) {
        console.warn('Could not load packing staff names:', result.error);
        return;
      }
      (result.data || []).forEach((row) => {
        if (!packingOwners.has(row.order_id)) packingOwners.set(row.order_id, {
          name: row.full_name || row.email || 'Staff',
          at: row.created_at
        });
      });
    }
  }

  async function freshOrder(id) {
    const result = await TF.state.supa
      .from('v_daily_ops_orders_v16')
      .select('*')
      .eq('id', id)
      .single();
    if (result.error) throw result.error;
    return result.data;
  }

  async function updateStatus(order, status, note) {
    const result = await TF.state.supa.rpc('update_order_operations_v14', {
      p_order_id: order.id,
      p_status: status,
      p_fulfillment_method: order.fulfillment_method,
      p_tracking_number: order.fulfillment_method === 'jnt' ? (order.tracking_number || '') : '',
      p_actual_courier_cost: order.courier_cost_finalized ? order.actual_courier_cost : null,
      p_shipped_date: null,
      p_delivered_date: null,
      p_customer_update_note: order.customer_update_note || '',
      p_status_note: note
    });
    if (result.error) throw result.error;
  }

  async function startPacking(order, button) {
    TF.setLoading(button, true, 'Checking…');
    try {
      const current = await freshOrder(order.id);
      const listed = await TF.state.supa.from('fulfillment_order_state_v2').select('listed_at').eq('order_id',order.id).maybeSingle();
      if (listed.error) throw listed.error;
      if (!listed.data?.listed_at) throw new Error('Confirm Already Listed in Notebook first.');
      if (current.status === 'packing') throw new Error('Another staff member already started packing this order. Refresh the queue.');
      if (!['confirmed', 'ready_to_pack'].includes(current.status)) throw new Error('This order is no longer waiting for packing. Refresh the queue.');
      if (!isPaid(current)) throw new Error('Payment must be fully verified before packing starts.');
      if (TF.num(current.shortage_quantity) > 0) throw new Error('This order is still short on stock.');
      if (!hasFulfillment(current)) throw new Error('Set the fulfillment method first.');
      button.textContent = 'Starting…';
      const name = TF.state.profile?.full_name || TF.state.profile?.email || 'Staff';
      await updateStatus(current, 'packing', `Packing started by ${name}`);
      const confirmed = await freshOrder(order.id);
      if (confirmed.status !== 'packing') throw new Error('Packing did not start. Refresh and try again.');
      TF.toast(`${order.order_number} is now being packed`);
      await load();
    } finally {
      TF.setLoading(button, false);
    }
  }

  async function markPacked(order, button) {
    if (!confirm(`Mark ${order.order_number} as fully packed and Ready to Ship?`)) return;
    TF.setLoading(button, true, 'Checking…');
    try {
      const current = await freshOrder(order.id);
      if (current.status !== 'packing') throw new Error('This order is no longer in Packing. Refresh the queue.');
      button.textContent = 'Saving…';
      const name = TF.state.profile?.full_name || TF.state.profile?.email || 'Staff';
      await updateStatus(current, 'ready_to_ship', `Packing completed by ${name}; ready to ship`);
      const confirmed = await freshOrder(order.id);
      if (confirmed.status !== 'ready_to_ship') throw new Error('Ready-to-Ship update did not save. Refresh and try again.');
      if (confirmed.fulfillment_method === 'jnt') {
        const parcelResult = await TF.state.supa.rpc('fulfillment_set_parcel_count_v2', {
          p_order_id: confirmed.id,
          p_count: 1
        });
        if (parcelResult.error) throw parcelResult.error;
      }
      TF.toast(`${order.order_number} is Ready to Ship`);
      await load();
    } finally {
      TF.setLoading(button, false);
    }
  }

  async function handleAction(event) {
    const button = event.target.closest('[data-packing-action]');
    if (!button) return;
    const order = orders.find((row) => row.id === button.dataset.id);
    if (!order) return;
    try {
      if (button.dataset.packingAction === 'list') {
        if (!confirm('Confirm this order is written in the preparing notebook?')) return;
        TF.setLoading(button,true,'Saving…');
        try {
          const result = await TF.state.supa.rpc('fulfillment_action_v2',{p_order_id:order.id,p_action:'list'});
          if (result.error) throw result.error;
          TF.toast('Listed for preparation');
          await load();
        } finally { TF.setLoading(button,false); }
      }
      if (button.dataset.packingAction === 'start') await startPacking(order, button);
      if (button.dataset.packingAction === 'packed') await markPacked(order, button);
    } catch (error) {
      TF.fail(error, 'Packing update failed');
    }
  }

  async function fetchAllQueueRows() {
    const all = [];
    const pageSize = 1000;
    for (let from = 0; from < 50000; from += pageSize) {
      const result = await TF.state.supa
        .from('v_daily_ops_orders_v16')
        .select('*')
        .in('status', ['confirmed', 'ready_to_pack', 'packing'])
        .order('order_date', { ascending: true })
        .range(from, from + pageSize - 1);
      if (result.error) throw result.error;
      const page = result.data || [];
      all.push(...page);
      if (page.length < pageSize) break;
    }
    return all;
  }

  async function load() {
    const rows = await fetchAllQueueRows();
    orders = rows.filter((order) =>
      order.status === 'packing' ||
      (['confirmed', 'ready_to_pack'].includes(order.status) && isPaid(order) && TF.num(order.shortage_quantity) <= 0)
    );
    const nextListing = new Map();
    for(let i=0;i<orders.length;i+=100){
      const result=await TF.state.supa.from('fulfillment_order_state_v2').select('order_id,listed_at,listed_name,on_hold,hold_reason').in('order_id',orders.slice(i,i+100).map(o=>o.id));
      if(result.error) throw result.error;
      for(const row of result.data||[]) nextListing.set(row.order_id,row);
    }
    listing=nextListing;
    orders = orders.filter((order) => !listing.get(order.id)?.on_hold);
    await loadPackingOwners();
    refreshAssignedOptions();
    render();
  }

  function refreshAssignedOptions() {
    const select = TF.$('packingAssigned');
    if (!select) return;
    const current = select.value || 'all';
    const names = new Set();
    listing.forEach((row) => { if (row?.listed_name) names.add(row.listed_name); });
    packingOwners.forEach((row) => { if (row?.name) names.add(row.name); });
    select.innerHTML = '<option value="all">All Staff</option>' + [...names].sort().map((name) => `<option value="${TF.esc(name)}">${TF.esc(name)}</option>`).join('');
    if ([...names].includes(current)) select.value = current;
  }

  TF.ready.then(async () => {
    ['packingSearch'].forEach((id) => TF.$(id).addEventListener('input', render));
    ['packingStage', 'packingFulfillment', 'packingSort', 'packingDateStart', 'packingDateEnd', 'packingAssigned'].forEach((id) => TF.$(id)?.addEventListener('change', render));
    TF.$('packingClear').addEventListener('click', () => {
      TF.$('packingSearch').value = '';
      TF.$('packingStage').value = 'all';
      TF.$('packingFulfillment').value = 'all';
      TF.$('packingSort').value = 'oldest';
      if (TF.$('packingDateStart')) TF.$('packingDateStart').value = '';
      if (TF.$('packingDateEnd')) TF.$('packingDateEnd').value = '';
      if (TF.$('packingAssigned')) TF.$('packingAssigned').value = 'all';
      render();
    });
    TF.$('packingTable').addEventListener('click', handleAction);
    document.querySelectorAll('[data-packing-stage-card]').forEach((card) => card.addEventListener('click', () => {
      TF.$('packingStage').value = card.dataset.packingStageCard || 'all';
      render();
    }));
    window.addEventListener('twofly:refresh', () => load().catch((error) => TF.fail(error, 'Packing Queue failed')));
    setInterval(() => { if (!document.hidden) load().catch((error) => console.warn('Packing Queue auto-refresh failed:', error)); }, 60000);
    await load();
  }).catch((error) => TF.fail(error, 'Packing Queue failed'));
})();
