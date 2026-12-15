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
    if (listing.get(order.id)?.on_hold) return 'hold';
    if (order.status === 'packing') return 'packing';
    if (!listing.get(order.id)?.listed_at) return 'unlisted';
    if (!isPaid(order) || !['confirmed','ready_to_pack'].includes(order.status)) return 'waiting_payment';
    return 'needs';
  }

  function ageBase(order) {
    return TF.isoDate(order.order_date || order.created_at);
  }

  function isLateInput(order) {
    return Boolean(listing.get(order.id)?.late_input);
  }

  function isDelayed(order) { return Boolean(listing.get(order.id)?.delayed); }
  function priority(order) { return (isDelayed(order)?2:0)+(isLateInput(order)?1:0); }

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
      const ranked=priority(b)-priority(a);
      if(sort!=='newest'&&ranked)return ranked;
      const av = ageBase(a) || '';
      const bv = ageBase(b) || '';
      if (sort === 'newest') return bv.localeCompare(av) || String(b.created_at || '').localeCompare(String(a.created_at || ''));
      return av.localeCompare(bv) || String(a.created_at || '').localeCompare(String(b.created_at || ''));
    });
    return rows;
  }

  function renderCounts() {
    const waitingPayment = orders.filter((order) => queueStage(order) === 'waiting_payment').length;
    const needs = orders.filter((order) => queueStage(order) === 'needs').length;
    const active = orders.filter((order) => queueStage(order) === 'packing').length;
    const overdue = orders.filter(isOverdue).length;
    TF.$('packingUnlistedCount').textContent = orders.filter(order => queueStage(order) === 'unlisted').length.toLocaleString();
    if (TF.$('packingWaitingPaymentCount')) TF.$('packingWaitingPaymentCount').textContent = waitingPayment.toLocaleString();
    TF.$('packingNeedsCount').textContent = needs.toLocaleString();
    TF.$('packingActiveCount').textContent = active.toLocaleString();
    TF.$('packingOverdueCount').textContent = overdue.toLocaleString();
    if (TF.$('packingHoldCount')) TF.$('packingHoldCount').textContent = orders.filter(order => queueStage(order) === 'hold').length.toLocaleString();
    if (TF.$('packingTotalCount')) TF.$('packingTotalCount').textContent = orders.length.toLocaleString();
    const navBadge = document.querySelector('[data-packing-nav-count]');
    if (navBadge) navBadge.textContent = orders.length.toLocaleString();
  }

  function actionHtml(order) {
    const stage = queueStage(order);
    if (stage === 'hold') {
      return `<button class="packing-card-action hold-action" data-packing-action="releaseHold" data-id="${order.id}">⌑ Release Hold</button>
        <small class="packing-action-help">Release hold to return this order to the packing workflow.</small>`;
    }
    if (stage === 'waiting_payment') {
      return `<div class="packing-waiting-payment">
        <strong>Waiting Payment Verification</strong>
        <small>Already listed in notebook. Start Packing will unlock automatically once payment is fully verified.</small>
      </div>`;
    }
    if (stage === 'packing') {
      const owner = packingOwners.get(order.id);
      return `${owner ? `<span class="packing-owner">Packing by ${TF.esc(owner.name)}</span>` : ''}
        <button class="packing-card-action" data-packing-action="packed" data-id="${order.id}">✓ Mark Packed</button>
        <small class="packing-action-help">Click once the parcel is fully prepared, sealed, and labeled.</small>`;
    }
    if (stage === 'unlisted') {
      return `<button class="packing-card-action" data-packing-action="list" data-id="${order.id}">▣ Listed in Notebook</button>
        <small class="packing-action-help">Click once after writing this order in the preparing notebook.</small>`;
    }
    if (!hasFulfillment(order)) {
      return `<a class="packing-card-action link-primary" href="./orderpage.html?open=${encodeURIComponent(order.id)}">Set Fulfillment</a>
        <small class="packing-action-help">Fulfillment is required before packing starts.</small>`;
    }
    return `<button class="packing-card-action" data-packing-action="start" data-id="${order.id}">◇ Start Packing</button>
      <small class="packing-action-help">Click to begin packing this order.</small>`;
  }

  function orderCard(order) {
    const stage=queueStage(order);
    return `<article class="packing-order-card ${isOverdue(order)?'is-overdue':''}">
      <div class="packing-card-head">
        <div><strong>${TF.esc(order.order_number)}</strong><small>${TF.formatDate(order.order_date)}</small></div>
        <span class="packing-method ${order.fulfillment_method||'unselected'}">${TF.esc(fulfillmentText(order))}</span>
      </div>
      <div class="packing-card-customer"><strong>♙ ${TF.esc(order.customer_name||'—')}</strong><span>⌕ ${TF.esc(order.phone||'')}</span></div>
      <div class="packing-card-meta">
        <strong>◇ ${TF.num(order.total_quantity).toLocaleString()} pcs</strong>
        <span>${TF.esc(ageLabel(order))}</span>
      </div>
      ${isDelayed(order)?'<span class="packing-manual-flag">Delayed</span>':''}${isLateInput(order)?'<span class="packing-manual-flag">Late Input</span>':''}
      <div class="packing-card-actions">${actionHtml(order)}</div>
      <a class="packing-card-view" href="./orderpage.html?open=${encodeURIComponent(order.id)}">View order details</a>
    </article>`;
  }

  function renderColumn(stage,title,subtitle,rows,tone) {
    return `<section class="packing-board-column ${tone}">
      <header class="packing-column-head"><div><h4>${title}</h4><p>${subtitle}</p></div><span>${rows.length}</span></header>
      <div class="packing-column-list">${rows.map(orderCard).join('') || '<div class="packing-column-empty">No orders here.</div>'}</div>
    </section>`;
  }

  function render() {
    renderCounts();
    const rows = filteredRows();
    TF.$('packingResultCount').textContent = `${rows.length.toLocaleString()} order${rows.length === 1 ? '' : 's'} in this view.`;
    const groups={
      unlisted:rows.filter(o=>queueStage(o)==='unlisted'),
      waiting_payment:rows.filter(o=>queueStage(o)==='waiting_payment'),
      needs:rows.filter(o=>queueStage(o)==='needs'),
      packing:rows.filter(o=>queueStage(o)==='packing'),
      hold:rows.filter(o=>queueStage(o)==='hold')
    };
    const selectedStage=TF.$('packingStage').value;
    const columns={
      unlisted:renderColumn('unlisted','Not Listed','Can be listed even if payment is still pending.',groups.unlisted,'neutral'),
      waiting_payment:renderColumn('waiting_payment','Waiting Payment','Already listed. Waiting for full payment verification before packing.',groups.waiting_payment,'waiting'),
      needs:renderColumn('needs','Ready to Pack','Fully paid, listed, and ready for packing.',groups.needs,'ready'),
      packing:renderColumn('packing','Packing','Currently being packed. Mark packed when done.',groups.packing,'active'),
      hold:renderColumn('hold','Needs Attention','Orders on hold or needing review.',groups.hold,'danger')
    };
    TF.$('packingTable').innerHTML = selectedStage==='all'
      ? columns.unlisted+columns.waiting_payment+columns.needs+columns.packing+columns.hold
      : (columns[selectedStage]||'');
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
    const result=await TF.state.supa.rpc('list_orders_split_v1',{p_scope:'current',p_offset:0,p_limit:1,p_order_id:id});
    if(result.error)throw result.error;
    const fresh=result.data?.[0];
    if(!fresh||fresh.ops_scope!=='current')throw Error('Order is no longer in New Operation');
    return fresh;
  }

  async function refreshOne(id) {
    try {
      const [fresh, state, activity]=await Promise.all([freshOrder(id),TF.state.supa.from('fulfillment_order_state_v2').select('order_id,listed_at,listed_name,on_hold,hold_reason,late_input,late_input_reason,delayed,delayed_reason').eq('order_id',id).maybeSingle(),TF.state.supa.from('v_order_activity_v14').select('full_name,email,created_at').eq('order_id',id).eq('new_status','packing').order('created_at',{ascending:false}).limit(1)]);
      if(state.error||activity.error)throw state.error||activity.error;
      orders=orders.filter(o=>o.id!==id);
      if(fresh.status==='packing'||['draft','payment_review'].includes(fresh.status)||(['confirmed','ready_to_pack'].includes(fresh.status)&&(!isPaid(fresh)||TF.num(fresh.shortage_quantity)<=0)))orders.push(fresh);
      if(state.data)listing.set(id,state.data);else listing.delete(id);
      const actor=activity.data?.[0];if(actor)packingOwners.set(id,{name:actor.full_name||actor.email||'Staff',at:actor.created_at});else packingOwners.delete(id);
      refreshAssignedOptions();render();
    } catch(error) { console.warn('Single-order refresh failed; refreshing queue',error);await load(); }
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
      await refreshOne(order.id);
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
      await refreshOne(order.id);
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
      await refreshOne(order.id);
        } finally { TF.setLoading(button,false); }
      }
      if (button.dataset.packingAction === 'start') await startPacking(order, button);
      if (button.dataset.packingAction === 'packed') await markPacked(order, button);
      if (button.dataset.packingAction === 'releaseHold') {
        TF.setLoading(button,true,'Releasing…');
        try {
          const result=await TF.state.supa.rpc('fulfillment_action_v2',{p_order_id:order.id,p_action:'release_hold'});
          if(result.error) throw result.error;
          TF.toast('Hold released');
      await refreshOne(order.id);
        } finally { TF.setLoading(button,false); }
      }
    } catch (error) {
      TF.fail(error, 'Packing update failed');
    }
  }

  async function fetchAllQueueRows() {
    const all = [];
    const pageSize = 1000;
    for (let from = 0; from < 50000; from += pageSize) {
      const result = await TF.state.supa
        .from('v_current_ops_orders_v1')
        .select('*')
        .in('status', ['draft', 'payment_review', 'confirmed', 'ready_to_pack', 'packing'])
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
      ['draft','payment_review'].includes(order.status) ||
      (['confirmed','ready_to_pack'].includes(order.status) && (!isPaid(order) || TF.num(order.shortage_quantity) <= 0))
    );
    const nextListing = new Map();
    for(let i=0;i<orders.length;i+=100){
      const result=await TF.state.supa.from('fulfillment_order_state_v2').select('order_id,listed_at,listed_name,on_hold,hold_reason,late_input,late_input_reason,delayed,delayed_reason').in('order_id',orders.slice(i,i+100).map(o=>o.id));
      if(result.error) throw result.error;
      for(const row of result.data||[]) nextListing.set(row.order_id,row);
    }
    listing=nextListing;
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
