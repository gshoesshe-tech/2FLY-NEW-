(() => {
  'use strict';
  const TF=window.TwoFly;

  let activeTab='prepare';
  let states=[];
  let orders=[];
  let shipments=[];
  let packedActivity=new Map();
  let orderMap=new Map();
  let stateMap=new Map();
  let shipmentMap=new Map();

  async function fetchAllStates(){
    const all=[];
    const size=1000;
    for(let from=0;from<50000;from+=size){
      const result=await TF.state.supa
        .from('fulfillment_order_state_v2')
        .select('order_id,listed_at,listed_name,on_hold,hold_reason,invoice_sent_at,invoice_sent_name,delayed,late_input')
        .not('listed_at','is',null)
        .order('listed_at',{ascending:false})
        .range(from,from+size-1);
      if(result.error) throw result.error;
      const page=result.data||[];
      all.push(...page);
      if(page.length<size) break;
    }
    return all;
  }

  async function fetchStateRows(ids){
    const all=[];
    for(let i=0;i<ids.length;i+=150){
      const result=await TF.state.supa
        .from('fulfillment_order_state_v2')
        .select('order_id,listed_at,listed_name,on_hold,hold_reason,invoice_sent_at,invoice_sent_name,delayed,late_input')
        .in('order_id',ids.slice(i,i+150));
      if(result.error) throw result.error;
      all.push(...(result.data||[]));
    }
    return all;
  }

  async function fetchOrders(ids){
    const all=[];
    for(let i=0;i<ids.length;i+=150){
      const result=await TF.state.supa
        .from('v_daily_ops_orders_v16')
        .select('id,order_number,customer_name,phone,address,order_date,fulfillment_method,status,payment_status,pending_payment_count,total_quantity,tracking_number,ready_to_ship_at,shipped_at,delivered_at,last_status_at')
        .in('id',ids.slice(i,i+150));
      if(result.error) throw result.error;
      all.push(...(result.data||[]));
    }
    return all;
  }

  async function fetchShippingOrders(){
    const all=[];
    const size=1000;
    for(let from=0;from<50000;from+=size){
      const result=await TF.state.supa
        .from('v_daily_ops_orders_v16')
        .select('id,order_number,customer_name,phone,address,order_date,fulfillment_method,status,payment_status,pending_payment_count,total_quantity,tracking_number,ready_to_ship_at,shipped_at,delivered_at,last_status_at')
        .in('status',['ready_to_ship','shipped','delivered'])
        .order('last_status_at',{ascending:false})
        .range(from,from+size-1);
      if(result.error) throw result.error;
      const page=result.data||[];
      all.push(...page);
      if(page.length<size) break;
    }
    return all;
  }

  async function fetchShipments(ids){
    const all=[];
    for(let i=0;i<ids.length;i+=100){
      const result=await TF.state.supa
        .from('fulfillment_shipments_v2')
        .select('id,order_id,parcel_number,shipment_id,status,jt_order_number,tracking_number,waybill_at,waybill_name,pickup_at,pickup_name,shipped_at,shipped_name,delivered_at,delivered_name,created_at,updated_at')
        .in('order_id',ids.slice(i,i+100))
        .order('parcel_number',{ascending:true});
      if(result.error) throw result.error;
      all.push(...(result.data||[]));
    }
    return all;
  }

  async function fetchPackedActivity(ids){
    const map=new Map();
    for(let i=0;i<ids.length;i+=100){
      const result=await TF.state.supa
        .from('v_order_activity_v14')
        .select('order_id,new_status,created_at,full_name,email')
        .in('order_id',ids.slice(i,i+100))
        .eq('new_status','ready_to_ship')
        .order('created_at',{ascending:false});
      if(result.error){
        console.warn('Packed staff history unavailable',result.error);
        continue;
      }
      for(const row of result.data||[]){
        if(!map.has(row.order_id)) map.set(row.order_id,{
          at:row.created_at,
          name:row.full_name||row.email||'Staff'
        });
      }
    }
    return map;
  }

  function groupShipments(){
    shipmentMap=new Map();
    for(const row of shipments){
      if(!shipmentMap.has(row.order_id)) shipmentMap.set(row.order_id,[]);
      shipmentMap.get(row.order_id).push(row);
    }
    shipmentMap.forEach(rows=>rows.sort((a,b)=>a.parcel_number-b.parcel_number));
  }

  function fulfillmentLabel(value){
    if(value==='jnt') return 'J&T';
    if(value==='lalamove') return 'Lalamove';
    if(value==='walk_in') return 'Walk-in / Pickup';
    return 'Not Selected';
  }

  function isPaid(order){
    return ['paid','overpaid'].includes(String(order?.payment_status||'')) && TF.num(order?.pending_payment_count)<=0;
  }

  function prepareStatus(order,state){
    if(['cancelled','refunded'].includes(order.status)) return {key:'cancelled',label:'Cancelled'};
    if(state?.on_hold) return {key:'hold',label:'Needs Attention'};
    if(['ready_to_ship','shipped','delivered'].includes(order.status)) return {key:'packed',label:'Packed'};
    if(order.status==='packing') return {key:'packing',label:'Packing'};
    if(!isPaid(order) || !['confirmed','ready_to_pack'].includes(order.status)) return {key:'waiting',label:'Waiting Payment'};
    return {key:'ready',label:'Ready to Pack'};
  }

  const parcelRank={needs_waybill:1,awaiting_pickup:2,awaiting_tracking:3,shipped:4,delivered:5};

  function shippingStatus(order,rows){
    if(['cancelled','refunded'].includes(order.status)) return {key:'cancelled',label:'Cancelled'};
    if(order.status==='delivered') return {key:'delivered',label:'Delivered'};
    if(order.fulfillment_method==='jnt'){
      if(!rows.length) return {key:'waybill',label:'Needs Waybill'};
      const lowest=rows.slice().sort((a,b)=>(parcelRank[a.status]||99)-(parcelRank[b.status]||99))[0];
      const labels={
        needs_waybill:'Needs Waybill',
        awaiting_pickup:'Awaiting Pickup',
        awaiting_tracking:'Awaiting Tracking',
        shipped:'Shipped',
        delivered:'Delivered'
      };
      return {key:lowest.status,label:labels[lowest.status]||lowest.status};
    }
    if(order.status==='shipped') return {key:'shipped',label:'Shipped'};
    if(order.fulfillment_method==='lalamove') return {key:'pickup',label:'Ready for Booking / Pickup'};
    if(order.fulfillment_method==='walk_in') return {key:'pickup',label:'Ready for Pickup'};
    return {key:'packed',label:'Packed'};
  }

  function trackingSummary(order,rows){
    const values=rows.map(row=>row.tracking_number||row.jt_order_number||row.shipment_id).filter(Boolean);
    if(values.length) return values.join(' · ');
    return order.tracking_number||'—';
  }

  function packedInfo(order){
    const activity=packedActivity.get(order.id);
    return {
      at:order.ready_to_ship_at||activity?.at||order.last_status_at||'',
      name:activity?.name||'—'
    };
  }

  function recordDate(order,state){
    if(activeTab==='prepare') return state.listed_at||'';
    return packedInfo(order).at||'';
  }

  function filteredRecords(){
    const q=TF.$('notebookSearch').value.trim().toLowerCase();
    const preset=TF.$('notebookDatePreset').value;
    const fulfillment=TF.$('notebookFulfillment').value;
    const sort=TF.$('notebookSort').value;
    const range=TF.presetRange(preset);

    let rows;
    if(activeTab==='prepare'){
      rows=states.map(state=>{
        const order=orderMap.get(state.order_id);
        if(!order) return null;
        return {state,order,parcels:shipmentMap.get(order.id)||[]};
      }).filter(Boolean);
    }else{
      rows=orders
        .filter(order=>Boolean(order.ready_to_ship_at)||['ready_to_ship','shipped','delivered'].includes(order.status))
        .map(order=>({
          state:stateMap.get(order.id)||{order_id:order.id,listed_at:null,listed_name:'—',invoice_sent_at:null,invoice_sent_name:null,delayed:false,late_input:false},
          order,
          parcels:shipmentMap.get(order.id)||[]
        }));
    }

    rows=rows.filter(({state,order,parcels})=>{
      const date=recordDate(order,state);
      if(range.start && !TF.dateInRange(date,range.start,range.end)) return false;
      if(fulfillment!=='all' && String(order.fulfillment_method||'unselected')!==fulfillment) return false;
      const haystack=[
        order.order_number,order.customer_name,order.phone,order.address,
        fulfillmentLabel(order.fulfillment_method),trackingSummary(order,parcels),
        state.listed_name,packedInfo(order).name
      ].join(' ').toLowerCase();
      if(q && !haystack.includes(q)) return false;
      return true;
    });

    rows.sort((a,b)=>{
      const av=recordDate(a.order,a.state)||'';
      const bv=recordDate(b.order,b.state)||'';
      return sort==='oldest'?av.localeCompare(bv):bv.localeCompare(av);
    });
    return rows;
  }

  function badge(status){
    return `<span class="notebook-status ${TF.esc(status.key)}">${TF.esc(status.label)}</span>`;
  }

  function flagHtml(state){
    const flags=[];
    if(state.delayed) flags.push('<span class="notebook-flag delayed">Delayed</span>');
    if(state.late_input) flags.push('<span class="notebook-flag late">Late Input</span>');
    return flags.join('');
  }

  function prepareRow(row){
    const {state,order}=row;
    const status=prepareStatus(order,state);
    return `<tr>
      <td>${TF.formatDateTime(state.listed_at)}</td>
      <td><a href="./orderpage.html?open=${encodeURIComponent(order.id)}"><strong>${TF.esc(order.order_number)}</strong></a></td>
      <td><strong>${TF.esc(order.customer_name||'—')}</strong><small>${TF.esc(order.phone||'')}</small></td>
      <td>${TF.num(order.total_quantity).toLocaleString()} pcs</td>
      <td>${badge(status)} ${flagHtml(state)}</td>
      <td>${TF.esc(state.listed_name||'—')}</td>
      <td>${TF.esc(fulfillmentLabel(order.fulfillment_method))}</td>
      <td><a class="btn small" href="./orderpage.html?open=${encodeURIComponent(order.id)}">Open Order</a></td>
    </tr>`;
  }

  function prepareCard(row){
    const {state,order}=row;
    const status=prepareStatus(order,state);
    return `<article class="notebook-mobile-card">
      <div class="notebook-mobile-head"><div><strong>${TF.esc(order.order_number)}</strong><small>${TF.formatDateTime(state.listed_at)}</small></div>${badge(status)}</div>
      <div class="notebook-mobile-customer"><strong>${TF.esc(order.customer_name||'—')}</strong><span>${TF.esc(order.phone||'')}</span></div>
      <div class="notebook-mobile-grid">
        <div><span>Qty</span><strong>${TF.num(order.total_quantity).toLocaleString()} pcs</strong></div>
        <div><span>Listed By</span><strong>${TF.esc(state.listed_name||'—')}</strong></div>
        <div><span>Courier</span><strong>${TF.esc(fulfillmentLabel(order.fulfillment_method))}</strong></div>
      </div>
      <div class="notebook-card-flags">${flagHtml(state)}</div>
      <a class="btn primary" href="./orderpage.html?open=${encodeURIComponent(order.id)}">Open Order</a>
    </article>`;
  }

  function shippingRow(row){
    const {state,order,parcels}=row;
    const status=shippingStatus(order,parcels);
    const packed=packedInfo(order);
    const invoice=state.invoice_sent_at
      ? `<span class="notebook-status delivered">Sent · ${TF.esc(state.invoice_sent_name||'Staff')}</span>`
      : '<span class="notebook-status waiting">Not Sent</span>';
    const action=order.fulfillment_method==='jnt'
      ? `<a class="btn small" href="./waybill.html?order=${encodeURIComponent(order.id)}">Open Shipment</a>`
      : `<a class="btn small" href="./orderpage.html?open=${encodeURIComponent(order.id)}">Open Order</a>`;
    return `<tr>
      <td>${TF.formatDateTime(packed.at)}</td>
      <td><a href="./orderpage.html?open=${encodeURIComponent(order.id)}"><strong>${TF.esc(order.order_number)}</strong></a></td>
      <td><strong>${TF.esc(order.customer_name||'—')}</strong><small>${TF.esc(order.phone||'')}</small></td>
      <td>${TF.esc(fulfillmentLabel(order.fulfillment_method))}</td>
      <td><span class="notebook-tracking">${TF.esc(trackingSummary(order,parcels))}</span></td>
      <td>${invoice}</td>
      <td>${badge(status)}</td>
      <td>${TF.esc(packed.name)}</td>
      <td>${action}</td>
    </tr>`;
  }

  function shippingCard(row){
    const {state,order,parcels}=row;
    const status=shippingStatus(order,parcels);
    const packed=packedInfo(order);
    const action=order.fulfillment_method==='jnt'
      ? `<a class="btn primary" href="./waybill.html?order=${encodeURIComponent(order.id)}">Open Shipment</a>`
      : `<a class="btn primary" href="./orderpage.html?open=${encodeURIComponent(order.id)}">Open Order</a>`;
    return `<article class="notebook-mobile-card">
      <div class="notebook-mobile-head"><div><strong>${TF.esc(order.order_number)}</strong><small>Packed ${TF.formatDateTime(packed.at)}</small></div>${badge(status)}</div>
      <div class="notebook-mobile-customer"><strong>${TF.esc(order.customer_name||'—')}</strong><span>${TF.esc(order.phone||'')}</span></div>
      <div class="notebook-mobile-grid">
        <div><span>Courier</span><strong>${TF.esc(fulfillmentLabel(order.fulfillment_method))}</strong></div>
        <div><span>Packed By</span><strong>${TF.esc(packed.name)}</strong></div>
        <div><span>Invoice</span><strong>${state.invoice_sent_at?'Sent':'Not Sent'}</strong></div>
      </div>
      <div class="notebook-mobile-tracking"><span>Waybill / Tracking</span><strong>${TF.esc(trackingSummary(order,parcels))}</strong></div>
      ${action}
    </article>`;
  }

  function render(){
    const rows=filteredRecords();
    TF.$('prepareNotebookPanel').classList.toggle('hidden',activeTab!=='prepare');
    TF.$('shippingNotebookPanel').classList.toggle('hidden',activeTab!=='shipping');
    document.querySelectorAll('[data-notebook-tab]').forEach(button=>button.classList.toggle('active',button.dataset.notebookTab===activeTab));

    if(activeTab==='prepare'){
      TF.$('prepareResultCount').textContent=`${rows.length.toLocaleString()} records`;
      TF.$('prepareNotebookList').innerHTML=`
        <div class="notebook-mobile-list">${rows.map(prepareCard).join('')||'<div class="empty">No prepare records found.</div>'}</div>
        <div class="table-wrap notebook-table-wrap"><table class="notebook-table">
          <thead><tr><th>Date Listed</th><th>Order #</th><th>Customer</th><th>Qty</th><th>Status</th><th>Listed By</th><th>Fulfillment</th><th>Action</th></tr></thead>
          <tbody>${rows.map(prepareRow).join('')||'<tr><td colspan="8" class="empty">No prepare records found.</td></tr>'}</tbody>
        </table></div>`;
    }else{
      TF.$('shippingResultCount').textContent=`${rows.length.toLocaleString()} records`;
      TF.$('shippingNotebookList').innerHTML=`
        <div class="notebook-mobile-list">${rows.map(shippingCard).join('')||'<div class="empty">No shipping records found.</div>'}</div>
        <div class="table-wrap notebook-table-wrap"><table class="notebook-table shipping">
          <thead><tr><th>Packed Date</th><th>Order #</th><th>Customer</th><th>Courier</th><th>Waybill / Tracking</th><th>Invoice</th><th>Shipping Status</th><th>Packed By</th><th>Action</th></tr></thead>
          <tbody>${rows.map(shippingRow).join('')||'<tr><td colspan="9" class="empty">No shipping records found.</td></tr>'}</tbody>
        </table></div>`;
    }
  }

  function manilaDateTimeDate(value){
    if(!value) return '';
    try{
      const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(value));
      const get=type=>parts.find(p=>p.type===type)?.value||'';
      return `${get('year')}-${get('month')}-${get('day')}`;
    }catch{return TF.isoDate(value);}
  }

  function renderCounts(){
    const today=TF.today();
    TF.$('notebookListedToday').textContent=states.filter(s=>manilaDateTimeDate(s.listed_at)===today).length.toLocaleString();

    const shippingRows=orders
      .filter(order=>Boolean(order.ready_to_ship_at)||['ready_to_ship','shipped','delivered'].includes(order.status))
      .map(order=>({
        state:stateMap.get(order.id)||{order_id:order.id,invoice_sent_at:null,invoice_sent_name:null},
        order,
        parcels:shipmentMap.get(order.id)||[]
      }));

    TF.$('notebookPackedToday').textContent=shippingRows.filter(({order})=>manilaDateTimeDate(packedInfo(order).at)===today).length.toLocaleString();
    TF.$('notebookWaybillCount').textContent=shippingRows.filter(({order,parcels})=>
      order.fulfillment_method==='jnt' && shippingStatus(order,parcels).key==='needs_waybill'
    ).length.toLocaleString();

    const shippedToday=new Set();
    for(const {order,parcels} of shippingRows){
      if(parcels.some(p=>manilaDateTimeDate(p.shipped_at)===today)) shippedToday.add(order.id);
      else if(manilaDateTimeDate(order.shipped_at)===today) shippedToday.add(order.id);
    }
    TF.$('notebookShippedToday').textContent=shippedToday.size.toLocaleString();
    TF.$('prepareTabCount').textContent=states.length.toLocaleString();
    TF.$('shippingTabCount').textContent=shippingRows.length.toLocaleString();
  }

  async function load(){
    const [listedStates,shippingOrders]=await Promise.all([
      fetchAllStates(),
      fetchShippingOrders()
    ]);
    states=listedStates;
    const listedIds=states.map(row=>row.order_id);
    const shippingIds=shippingOrders.map(order=>order.id);
    const [listedOrders,shippingStates]=await Promise.all([
      fetchOrders(listedIds),
      fetchStateRows(shippingIds)
    ]);
    stateMap=new Map([...states,...shippingStates].map(state=>[state.order_id,state]));

    const merged=new Map();
    for(const order of [...listedOrders,...shippingOrders]) merged.set(order.id,order);
    orders=[...merged.values()];
    orderMap=merged;

    const packedIds=orders.filter(order=>Boolean(order.ready_to_ship_at)||['ready_to_ship','shipped','delivered'].includes(order.status)).map(order=>order.id);
    const [shipmentRows,activityMap]=await Promise.all([
      fetchShipments(packedIds),
      fetchPackedActivity(packedIds)
    ]);
    shipments=shipmentRows;
    packedActivity=activityMap;
    groupShipments();
    renderCounts();
    render();
  }

  function bind(){
    document.querySelectorAll('[data-notebook-tab]').forEach(button=>button.addEventListener('click',()=>{
      activeTab=button.dataset.notebookTab||'prepare';
      render();
    }));
    TF.$('notebookSearch').addEventListener('input',render);
    ['notebookDatePreset','notebookFulfillment','notebookSort'].forEach(id=>TF.$(id).addEventListener('change',render));
    TF.$('notebookClear').addEventListener('click',()=>{
      TF.$('notebookSearch').value='';
      TF.$('notebookDatePreset').value='all';
      TF.$('notebookFulfillment').value='all';
      TF.$('notebookSort').value='newest';
      render();
    });
    window.addEventListener('twofly:refresh',()=>load().catch(error=>TF.fail(error,'Notebook Records refresh failed')));
    setInterval(()=>{if(!document.hidden) load().catch(error=>console.warn('Notebook auto-refresh failed',error));},60000);
  }

  TF.ready.then(async()=>{
    bind();
    await load();
  }).catch(error=>TF.fail(error,'Notebook Records failed'));
})();