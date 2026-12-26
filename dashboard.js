(() => {
  'use strict';
  const TF = window.TwoFly;
  let orders = [];
  let currentIds = new Set();
  let operationalOrders = [];
  let financeReady = false, opsReady = false, loading = false;
  let payments = [];
  let allocations = [];
  let items = [];
  let fulfillmentStates = [];
  let fulfillmentShipments = [];
  let fulfillmentEvents = [];
  let orderActivity = [];

  let dispatchDoneIds=new Set();
  function statusGroup(order) {
    if (['cancelled', 'refunded'].includes(order.status)) return 'cancelled';
    if (order.status === 'delivered'||dispatchDoneIds.has(order.id)) return 'delivered';
    if (order.status === 'shipped') return 'shipped';
    if (['draft', 'payment_review'].includes(order.status)) return 'pending';
    return 'processing';
  }

  function filteredByStatus(rows) {
    const value = TF.$('dashboardStatus').value;
    return rows.filter(order=>statusGroup(order)!=='cancelled' && (value==='all'||statusGroup(order)===value));
  }

  function selectedRange() {
    const preset = TF.$('dashboardPreset').value;
    if (preset === 'custom') return { start: TF.$('dashboardStart').value, end: TF.$('dashboardEnd').value };
    return TF.presetRange(preset);
  }

  function orderDateForBasis(order, basis) {
    if (basis === 'order') return order.order_date;
    if (basis === 'shipped') return order.shipped_at;
    if (basis === 'delivered') return order.delivered_at;
    return '';
  }

  function orderProductValue(order) {
    const totalDue = TF.num(order.total_due);
    const shippingDue = TF.num(order.shipping_fee_due);
    return Math.max(0, totalDue - shippingDue);
  }

  function buildSelection() {
    const basis = TF.$('dashboardDateBasis').value;
    const { start, end } = selectedRange();
    const verifiedPayments = payments.filter((payment) => payment.status === 'verified');
    const paymentIdsInRange = new Set(verifiedPayments.filter((payment) => TF.dateInRange(payment.payment_date, start, end)).map((payment) => payment.id));
    const orderIdsPaidInRange = new Set(verifiedPayments.filter((payment) => paymentIdsInRange.has(payment.id)).map((payment) => payment.order_id));

    let selectedOrders = basis === 'payment'
      ? orders.filter((order) => orderIdsPaidInRange.has(order.id))
      : orders.filter((order) => TF.dateInRange(orderDateForBasis(order, basis), start, end));
    selectedOrders = filteredByStatus(selectedOrders);
    const orderIds = new Set(selectedOrders.map((order) => order.id));

    const selectedPayments = basis === 'payment'
      ? verifiedPayments.filter((payment) => paymentIdsInRange.has(payment.id) && orderIds.has(payment.order_id))
      : verifiedPayments.filter((payment) => orderIds.has(payment.order_id));
    const selectedPaymentIds = new Set(selectedPayments.map((payment) => payment.id));
    const selectedAllocations = allocations.filter((allocation) => selectedPaymentIds.has(allocation.payment_id));
    const selectedItems = items.filter((item) => orderIds.has(item.order_id));

    return { basis, start, end, selectedOrders, selectedPayments, selectedAllocations, selectedItems };
  }

  function productSalesForSelection(selection) {
    if (selection.basis === 'payment') {
      return selection.selectedAllocations
        .filter((row) => row.allocation_type === 'product')
        .reduce((sum, row) => sum + TF.num(row.amount), 0);
    }
    return selection.selectedOrders.reduce((sum, order) => sum + orderProductValue(order), 0);
  }

  function shippingForSelection(selection) {
    return selection.selectedAllocations
      .filter((row) => row.allocation_type === 'jnt_shipping')
      .reduce((sum, row) => sum + TF.num(row.amount), 0);
  }

  function renderKpis(selection) {
    const cash = selection.selectedPayments.reduce((sum, payment) => sum + TF.num(payment.amount), 0);
    const product = productSalesForSelection(selection);
    const shipping = shippingForSelection(selection);
    const pieces = selection.selectedOrders.reduce((sum, order) => sum + TF.num(order.total_quantity), 0);
    const count = selection.selectedOrders.length;
    TF.$('kpiCash').textContent = TF.money(cash);
    TF.$('kpiProductSales').textContent = TF.money(product);
    TF.$('kpiShipping').textContent = TF.money(shipping);
    TF.$('kpiOrders').textContent = count.toLocaleString();
    TF.$('kpiPieces').textContent = pieces.toLocaleString();
    TF.$('kpiAverage').textContent = TF.money(count ? cash / count : 0);

    const productNote = TF.$('kpiProductSales')?.parentElement?.querySelector('small');
    if (productNote) productNote.textContent = selection.basis === 'payment' ? 'Verified product payment allocations' : 'Order value excluding shipping';
  }

  function groupDateForRecord(selection, order, payment) {
    if (selection.basis === 'payment') return payment?.payment_date || '';
    return TF.isoDate(orderDateForBasis(order, selection.basis));
  }

  function renderSalesByDay(selection) {
    const byDay = new Map();
    const orderMap = new Map(selection.selectedOrders.map((order) => [order.id, order]));
    const paymentMap = new Map(selection.selectedPayments.map((payment) => [payment.id, payment]));

    if (selection.basis === 'payment') {
      selection.selectedPayments.forEach((payment) => {
        const date = payment.payment_date;
        if (!byDay.has(date)) byDay.set(date, { date, orderIds: new Set(), pieces: 0, product: 0, shipping: 0, cash: 0 });
        const row = byDay.get(date);
        row.orderIds.add(payment.order_id);
        row.cash += TF.num(payment.amount);
      });
      selection.selectedAllocations.forEach((allocation) => {
        const payment = paymentMap.get(allocation.payment_id);
        if (!payment || !byDay.has(payment.payment_date)) return;
        const row = byDay.get(payment.payment_date);
        if (allocation.allocation_type === 'product') row.product += TF.num(allocation.amount);
        if (allocation.allocation_type === 'jnt_shipping') row.shipping += TF.num(allocation.amount);
      });
      byDay.forEach((row) => {
        row.pieces = [...row.orderIds].reduce((sum, id) => sum + TF.num(orderMap.get(id)?.total_quantity), 0);
      });
    } else {
      selection.selectedOrders.forEach((order) => {
        const date = groupDateForRecord(selection, order);
        if (!date) return;
        if (!byDay.has(date)) byDay.set(date, { date, orderIds: new Set(), pieces: 0, product: 0, shipping: 0, cash: 0 });
        const row = byDay.get(date);
        row.orderIds.add(order.id);
        row.pieces += TF.num(order.total_quantity);
        row.product += orderProductValue(order);
      });

      const dayByOrder = new Map();
      byDay.forEach((row, date) => row.orderIds.forEach((id) => dayByOrder.set(id, date)));

      selection.selectedPayments.forEach((payment) => {
        const date = dayByOrder.get(payment.order_id);
        if (date) byDay.get(date).cash += TF.num(payment.amount);
      });

      selection.selectedAllocations.forEach((allocation) => {
        const date = dayByOrder.get(allocation.order_id);
        if (!date) return;
        if (allocation.allocation_type === 'jnt_shipping') byDay.get(date).shipping += TF.num(allocation.amount);
      });
    }

    const rows = [...byDay.values()].sort((a, b) => b.date.localeCompare(a.date));
    TF.$('salesByDayTable').innerHTML = `<table><thead><tr><th>Date</th><th>Orders</th><th>Pieces</th><th>Product Sales</th><th>Shipping</th><th>Cash</th></tr></thead><tbody>${rows.map((row) => `<tr><td><strong>${TF.formatDate(row.date)}</strong></td><td>${row.orderIds.size}</td><td>${row.pieces.toLocaleString()}</td><td>${TF.money(row.product)}</td><td>${TF.money(row.shipping)}</td><td><strong>${TF.money(row.cash)}</strong></td></tr>`).join('') || '<tr><td colspan="6" class="empty">No records in this period.</td></tr>'}</tbody></table>`;
  }

  function renderStatus(selection) {
    const groups = [
      ['pending', 'Pending'], ['processing', 'Processing'], ['shipped', 'Shipped'], ['delivered', 'Delivered (incl. internal Dispatch)']
    ];
    const total = Math.max(selection.selectedOrders.length, 1);
    TF.$('statusBreakdown').innerHTML = groups.map(([key, label]) => {
      const count = selection.selectedOrders.filter((order) => statusGroup(order) === key).length;
      const percent = Math.round((count / total) * 100);
      return `<div class="status-break-row"><div><strong>${label}</strong><span>${count.toLocaleString()}</span></div><div class="progress"><i style="width:${percent}%"></i></div></div>`;
    }).join('');
  }

  function renderAccounts(selection) {
    const totals = new Map();
    selection.selectedPayments.forEach((payment) => {
      const name = payment.cash_accounts?.name || 'Unknown account';
      const current = totals.get(name) || { count: 0, amount: 0 };
      current.count += 1;
      current.amount += TF.num(payment.amount);
      totals.set(name, current);
    });
    const rows = [...totals.entries()].sort((a, b) => b[1].amount - a[1].amount);
    TF.$('paymentsByAccount').innerHTML = `<table><thead><tr><th>Account</th><th>Payments</th><th>Total</th></tr></thead><tbody>${rows.map(([name, row]) => `<tr><td><strong>${TF.esc(name)}</strong></td><td>${row.count}</td><td><strong>${TF.money(row.amount)}</strong></td></tr>`).join('') || '<tr><td colspan="3" class="empty">No verified payments in this period.</td></tr>'}</tbody></table>`;
  }

  function renderCategories(selection) {
    const totals = new Map();
    selection.selectedItems.forEach((item) => {
      const category = TF.state.categoryById.get(item.category_id);
      const name = category?.name || 'Unknown category';
      const current = totals.get(name) || { pieces: 0 };
      current.pieces += TF.num(item.quantity);
      totals.set(name, current);
    });
    const rows = [...totals.entries()].sort((a, b) => b[1].pieces - a[1].pieces);
    TF.$('categoryBreakdown').innerHTML = `<table><thead><tr><th>Category</th><th>Pieces</th></tr></thead><tbody>${rows.map(([name, row]) => `<tr><td><strong>${TF.esc(name)}</strong></td><td>${row.pieces.toLocaleString()}</td></tr>`).join('') || '<tr><td colspan="2" class="empty">No category records in this period.</td></tr>'}</tbody></table>`;
  }

  function fulfillmentRangeMatch(value, selection) {
    return TF.dateInRange(value, selection.start, selection.end);
  }

  function durationLabel(hours) {
    if (!Number.isFinite(hours) || hours <= 0) return '—';
    if (hours < 24) return `${Math.round(hours)}h`;
    return `${(hours / 24).toFixed(1)}d`;
  }

  function refreshStaffFilter() {
    const select=TF.$('dashboardStaff');
    if(!select) return;
    const current=select.value||'all';
    const names=new Set();
    
    fulfillmentEvents.forEach(row=>{if(currentIds.has(row.order_id)&&row.actor_name)names.add(row.actor_name);});
    orderActivity.forEach(row=>{const name=row.full_name||row.email;if(currentIds.has(row.order_id)&&name)names.add(name);});
    select.innerHTML='<option value="all">All Staff</option>'+[...names].sort().map(name=>`<option value="${TF.esc(name)}">${TF.esc(name)}</option>`).join('');
    if(current==='all'||names.has(current))select.value=current;
  }

  function renderFulfillment(selection) {
    if(!TF.$('opsNewOrders')) return;
    const stateMap=new Map(fulfillmentStates.map(row=>[row.order_id,row]));
    const orderRows=selection.selectedOrders.filter(order=>!['cancelled','refunded'].includes(order.status));
    const orderIds=new Set(orderRows.map(order=>order.id));
    const shipments=fulfillmentShipments.filter(row=>orderIds.has(row.order_id));
    const today=TF.today();

    const newOrders=orderRows.length;
    const notListed=orderRows.filter(order =>
      !dispatchDoneIds.has(order.id) && ['confirmed','ready_to_pack'].includes(order.status) &&
      !stateMap.get(order.id)?.listed_at &&
      !stateMap.get(order.id)?.on_hold
    ).length;
    const awaitingPacking=orderRows.filter(order =>
      !dispatchDoneIds.has(order.id) && ['confirmed','ready_to_pack'].includes(order.status) &&
      Boolean(stateMap.get(order.id)?.listed_at) &&
      !stateMap.get(order.id)?.on_hold
    ).length;
    const packing=orderRows.filter(order=>!dispatchDoneIds.has(order.id)&&order.status==='packing').length;
    const packedToday=new Set(shipments.filter(row=>TF.isoDate(row.created_at)===today).map(row=>row.order_id)).size;
    const needsWaybill=shipments.filter(row=>row.status==='needs_waybill').length;
    const awaitingPickup=shipments.filter(row=>row.status==='awaiting_pickup').length;
    const awaitingTracking=shipments.filter(row=>row.status==='awaiting_tracking').length;
    const shippedToday=shipments.filter(row=>TF.isoDate(row.shipped_at)===today).length;
    const invoiceMissing=new Set(shipments.filter(row =>
      !row.historical_import && ['shipped','delivered'].includes(String(row.order_status||'')) && !row.invoice_sent_at
    ).map(row=>row.order_id)).size;
    const overdue=orderRows.filter(order =>
      !dispatchDoneIds.has(order.id) && !['shipped','delivered'].includes(order.status) && TF.daysBetween(order.order_date||order.created_at)>=3
    ).length;

    const durations=orderRows.filter(order=>order.shipped_at&&order.order_date).map(order=>{
      const start=new Date(`${TF.isoDate(order.order_date)}T00:00:00`);
      const end=new Date(order.shipped_at);
      return (end-start)/3600000;
    }).filter(hours=>Number.isFinite(hours)&&hours>=0);
    const avg=durations.length?durations.reduce((s,h)=>s+h,0)/durations.length:0;

    TF.$('opsNewOrders').textContent=newOrders.toLocaleString();
    TF.$('opsNotListed').textContent=notListed.toLocaleString();
    TF.$('opsAwaitingPacking').textContent=awaitingPacking.toLocaleString();
    TF.$('opsPacking').textContent=packing.toLocaleString();
    TF.$('opsPackedToday').textContent=packedToday.toLocaleString();
    TF.$('opsNeedsWaybill').textContent=needsWaybill.toLocaleString();
    TF.$('opsAwaitingPickup').textContent=awaitingPickup.toLocaleString();
    TF.$('opsAwaitingTracking').textContent=awaitingTracking.toLocaleString();
    TF.$('opsShippedToday').textContent=shippedToday.toLocaleString();
    TF.$('opsInvoiceMissing').textContent=invoiceMissing.toLocaleString();
    TF.$('opsOverdue').textContent=overdue.toLocaleString();
    TF.$('opsAvgProcessing').textContent=durationLabel(avg);

    const bottlenecks=[
      ['Not Listed',notListed,'./orderpage.html?scope=new&filter=unlisted'],
      ['Awaiting Packing',awaitingPacking,'./orderpage.html?scope=new&filter=listed'],
      ['Being Packed',packing,'./orderpage.html?scope=new&filter=packing'],
      ['Needs Waybill',needsWaybill,'./orderpage.html?scope=new&filter=needs_waybill'],
      ['Awaiting Pickup',awaitingPickup,'./waybill.html'],
      ['Awaiting Tracking',awaitingTracking,'./waybill.html'],
      ['Invoice Not Sent',invoiceMissing,'./waybill.html'],
      ['Overdue Orders',overdue,'./orderpage.html?scope=new']
    ].sort((a,b)=>b[1]-a[1]);
    const max=Math.max(...bottlenecks.map(row=>row[1]),1);
    TF.$('fulfillmentBottlenecks').innerHTML=bottlenecks.map(([name,count,href])=>
      `<a class="status-break-row" href="${href}"><div><strong>${TF.esc(name)}</strong><span>${count.toLocaleString()}</span></div><div class="progress"><i style="width:${Math.round(count/max*100)}%"></i></div></a>`
    ).join('');

    renderFulfillmentStaff(selection);
  }

  function renderFulfillmentStaff(selection) {
    const staffFilter=TF.$('dashboardStaff')?.value||'all';
    const byStaff=new Map();
    const ensure=name=>{
      const key=name||'System';
      if(!byStaff.has(key))byStaff.set(key,{listed:0,packing:0,packed:0,waybill:0,pickup:0,tracking:0,invoices:0,total:0});
      return byStaff.get(key);
    };

    const selectedOrderIds=new Set(selection.selectedOrders.map(order=>order.id));
    fulfillmentEvents.filter(row=>selectedOrderIds.has(row.order_id)&&fulfillmentRangeMatch(row.created_at,selection)).forEach(row=>{
      const name=row.actor_name||'System';
      if(staffFilter!=='all'&&name!==staffFilter)return;
      const s=ensure(name);
      if(row.action==='listed_in_notebook')s.listed++;
      if(row.action==='waybill_created')s.waybill++;
      if(row.action==='pickup_confirmed')s.pickup++;
      if(row.action==='tracking_saved_and_shipped')s.tracking++;
      if(row.action==='invoice_sent')s.invoices++;
      s.total++;
    });

    orderActivity.filter(row=>selectedOrderIds.has(row.order_id)&&fulfillmentRangeMatch(row.created_at,selection)).forEach(row=>{
      const name=row.full_name||row.email||'System';
      if(staffFilter!=='all'&&name!==staffFilter)return;
      const s=ensure(name);
      if(row.new_status==='packing')s.packing++;
      if(row.new_status==='ready_to_ship')s.packed++;
      if(row.new_status==='packing'||row.new_status==='ready_to_ship')s.total++;
    });

    const rows=[...byStaff.entries()].sort((a,b)=>b[1].total-a[1].total);
    TF.$('fulfillmentStaffTable').innerHTML=`<table><thead><tr><th>Staff</th><th>Listed</th><th>Started Packing</th><th>Packed</th><th>Waybills</th><th>Pickups</th><th>Tracking</th><th>Invoices</th><th>Total Actions</th></tr></thead><tbody>${
      rows.map(([name,row])=>`<tr><td><strong>${TF.esc(name)}</strong></td><td>${row.listed}</td><td>${row.packing}</td><td>${row.packed}</td><td>${row.waybill}</td><td>${row.pickup}</td><td>${row.tracking}</td><td>${row.invoices}</td><td><strong>${row.total}</strong></td></tr>`).join('')||
      '<tr><td colspan="9" class="empty">No fulfillment activity in this period.</td></tr>'
    }</tbody></table>`;
  }

  function renderDataCoverage() {
    const el = TF.$('dashboardDataCoverage');
    if (!el) return;
    const dates = orders.filter(o=>statusGroup(o)!=="cancelled").map((order) => TF.isoDate(order.order_date)).filter(Boolean).sort();
    if (!dates.length) {
      el.innerHTML = '<strong>Data coverage:</strong> No order dates loaded.';
      return;
    }
    const newest = dates[dates.length - 1];
    const oldest = dates[0];
    el.innerHTML = `<strong>Data coverage:</strong> ${dates.length.toLocaleString()} orders loaded • ${TF.formatDate(oldest)} → ${TF.formatDate(newest)}. Use All Dates or a custom range to review older months.`;
  }

  function updateFilterUi() {
    const custom = TF.$('dashboardPreset').value === 'custom';
    TF.$('dashboardStartWrap').classList.toggle('hidden', !custom);
    TF.$('dashboardEndWrap').classList.toggle('hidden', !custom);
  }

  function render() {
    const selection = buildSelection();
    const basisLabels = { order: 'Order Date', payment: 'Payment Date', shipped: 'Shipped Date', delivered: 'Delivered Date' };
    const rangeText = selection.start || selection.end ? `${TF.formatDate(selection.start)} to ${TF.formatDate(selection.end)}` : 'All dates';
    TF.$('dashboardBasisNote').textContent = `Based on ${basisLabels[selection.basis]} • ${rangeText}`;
    TF.$('salesByDayNote').textContent = `Grouped by ${basisLabels[selection.basis]}.`;
    if (financeReady) {
      renderKpis(selection);
      renderSalesByDay(selection);
      renderStatus(selection);
      renderAccounts(selection);
      renderCategories(selection);
      renderDataCoverage();
    }
    if (opsReady) {
      const selectedOrders = selection.basis === 'payment'
        ? (financeReady ? selection.selectedOrders.filter(o=>currentIds.has(o.id)) : [])
        : filteredByStatus(operationalOrders.filter(o=>TF.dateInRange(orderDateForBasis(o,selection.basis),selection.start,selection.end)));
      if (selection.basis !== 'payment' || financeReady) renderFulfillment({...selection,selectedOrders});
      else markUnavailable('ops','Payment-date view requires financial data. Refresh to retry.');
    }
  }

  async function fetchAll(table, columns, orderBy = []) {
    const pageSize = 1000;
    const all = [];
    for (let from = 0; from < 200000; from += pageSize) {
      let query = TF.state.supa.from(table).select(columns);
      for (const rule of orderBy) query = query.order(rule.column, { ascending: rule.ascending });
      const result = await query.range(from, from + pageSize - 1);
      if (result.error) throw new Error(table+': '+result.error.message);
      const page = result.data || [];
      all.push(...page);
      if (page.length < pageSize) break;
    }
    return all;
  }

  const orderColumns = 'id,order_date,created_at,shipped_at,delivered_at,status,total_due,shipping_fee_due';
  const orderSort = [{column:'id',ascending:true}];
  async function fetchScoped(table, columns, ids, sort, key='order_id') {
    const rows=[];
    for(let i=0;i<ids.length;i+=100) {
      const batch=ids.slice(i,i+100);
      for(let offset=0;;offset+=1000) {
        let q=TF.state.supa.from(table).select(columns).in(key,batch);
        for(const rule of sort) q=q.order(rule.column,{ascending:rule.ascending});
        const result=await q.range(offset,offset+999);
        if(result.error) throw new Error(table+': '+result.error.message);
        const page=result.data||[];
        rows.push(...page);
        if(page.length<1000)break;
      }
    }
    return rows;
  }
  function markUnavailable(group,message) {
    const prefix=group==='finance'?'kpi':'ops';
    document.querySelectorAll('strong[id^="'+prefix+'"]').forEach(el=>el.textContent='—');
    const ids=group==='finance'?['salesByDayTable','statusBreakdown','paymentsByAccount','categoryBreakdown']:['fulfillmentStaffTable','fulfillmentBottlenecks'];
    ids.forEach(id=>{const el=TF.$(id);if(el)el.textContent=message;});
    const notice=TF.$(group==='finance'?'dashboardDataCoverage':'dashboardOpsCoverage');
    if(notice)notice.textContent=message;
  }
  async function loadFinance() {
    const [orderRows,paymentRows,allocationRows,itemRows]=await Promise.all([
      fetchAll('orders',orderColumns,orderSort),
      fetchAll('payments','id,order_id,payment_date,amount,status,cash_account_id,cash_accounts(name)',orderSort),
      fetchAll('payment_allocations','payment_id,order_id,allocation_type,amount',[{column:'payment_id',ascending:true},{column:'order_id',ascending:true}]),
      fetchAll('order_items','order_id,category_id,quantity,line_total,line_number',[{column:'order_id',ascending:true},{column:'line_number',ascending:true},{column:'id',ascending:true}])
    ]);
    const quantities=new Map();
    itemRows.forEach(row=>quantities.set(row.order_id,(quantities.get(row.order_id)||0)+TF.num(row.quantity)));
    orders=orderRows.map(o=>({...o,total_quantity:quantities.get(o.id)||0}));
    payments=paymentRows;allocations=allocationRows;items=itemRows;
    financeReady=true;
  }
  async function loadOps() {
    const scope=await fetchAll('v_order_ops_scope_v1','order_id,ops_scope',[{column:'order_id',ascending:true}]);
    const ids=scope.filter(row=>row.ops_scope==='current').map(row=>row.order_id);
    const [orderRows,stateRows,shipmentRows,eventRows,activityRows]=await Promise.all([
      fetchScoped('orders',orderColumns,ids,orderSort,'id'),
      fetchScoped('fulfillment_order_state_v2','order_id,listed_at,on_hold,invoice_sent_at',ids,[{column:'order_id',ascending:true}]),
      fetchScoped('fulfillment_shipments_v2','id,order_id,status,historical_import,created_at,shipped_at',ids,orderSort),
      fetchScoped('fulfillment_events_v2','id,order_id,actor_name,action,created_at',ids,orderSort),
      fetchScoped('v_order_activity_v14','id,order_id,new_status,created_at,full_name,email',ids,orderSort)
    ]);
    dispatchDoneIds=new Set(eventRows.filter(row=>row.action==='internal_delivered_dispatch').map(row=>row.order_id));
    currentIds=new Set(ids);
    operationalOrders=orderRows;
    const orderMap=new Map(orderRows.map(row=>[row.id,row]));
    const stateMap=new Map(stateRows.map(row=>[row.order_id,row]));
    fulfillmentStates=stateRows;
    fulfillmentShipments=shipmentRows.map(row=>({...row,order_status:orderMap.get(row.order_id)?.status,invoice_sent_at:stateMap.get(row.order_id)?.invoice_sent_at}));
    fulfillmentEvents=eventRows;orderActivity=activityRows;
    opsReady=true;
    refreshStaffFilter();
    const notice=TF.$('dashboardOpsCoverage');
    if(notice)notice.textContent='Current Ops: '+ids.length.toLocaleString()+' orders loaded.';
  }
  async function load() {
    if(loading)return;
    loading=true;financeReady=false;opsReady=false;
    markUnavailable('finance','Loading historical business performance…');
    markUnavailable('ops','Loading Current Ops…');
    try {
      await Promise.allSettled([
        loadFinance().then(render).catch(error=>{financeReady=false;markUnavailable('finance','Financial data unavailable. Click Refresh to retry.');TF.fail(error,'Financial dashboard failed');}),
        loadOps().then(render).catch(error=>{opsReady=false;markUnavailable('ops','Current Ops unavailable. Click Refresh to retry.');TF.fail(error,'Operations dashboard failed');})
      ]);
    } finally {loading=false;}
  }

  TF.ready.then(async () => {
    // Defense in depth: common.js already redirects non-management users,
    // but do not start any financial dashboard queries for staff while navigation changes.
    if (!TF.isManagement()) return;
    updateFilterUi();
    TF.$('dashboardPreset').addEventListener('change', () => { updateFilterUi(); if (TF.$('dashboardPreset').value !== 'custom') render(); });
    TF.$('dashboardDateBasis').addEventListener('change', render);
    TF.$('dashboardStatus').addEventListener('change', render);
    TF.$('dashboardStaff').addEventListener('change', render);
    TF.$('dashboardStart').addEventListener('change', render);
    TF.$('dashboardEnd').addEventListener('change', render);
    TF.$('applyDashboardFilter').addEventListener('click', render);
    window.addEventListener('twofly:refresh', () => load().catch((error) => TF.fail(error, 'Dashboard failed')));
    await load();
  }).catch((error) => TF.fail(error, 'Dashboard failed'));
})();
