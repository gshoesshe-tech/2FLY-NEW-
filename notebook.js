(() => {
  'use strict';
  const TF=window.TwoFly;

  let records=[];
  let activeTab='prepare';
  let visibleLimit=100;

  async function fetchAllRecords(){
    const all=[];
    const size=1000;
    for(let from=0;from<50000;from+=size){
      const result=await TF.state.supa
        .from('v_current_notebook_records_v1')
        .select('*')
        .order('last_status_at',{ascending:false,nullsFirst:false})
        .range(from,from+size-1);
      if(result.error) throw result.error;
      const page=result.data||[];
      all.push(...page);
      if(page.length<size) break;
    }
    return all;
  }

  function fulfillmentLabel(value){
    if(value==='jnt') return 'J&T';
    if(value==='lalamove') return 'Lalamove';
    if(value==='walk_in') return 'Walk-in / Pickup';
    return 'Not Selected';
  }

  function isPaid(row){
    return ['paid','overpaid'].includes(String(row.payment_status||'')) && TF.num(row.pending_payment_count)<=0;
  }

  function prepareStatus(row){
    if(['cancelled','refunded'].includes(row.order_status)) return {key:'cancelled',label:'Cancelled'};
    if(row.on_hold) return {key:'hold',label:'Needs Attention'};
    if(['ready_to_ship','shipped','delivered'].includes(row.order_status)) return {key:'packed',label:'Packed'};
    if(row.order_status==='packing') return {key:'packing',label:'Packing'};
    if(!isPaid(row) || !['confirmed','ready_to_pack'].includes(row.order_status)) return {key:'waiting',label:'Waiting Payment'};
    return {key:'ready',label:'Ready to Pack'};
  }

  function shippingStatus(row){
    const key=String(row.shipment_status||'');
    const labels={
      needs_waybill:'Needs Waybill',
      awaiting_pickup:'Awaiting Pickup',
      awaiting_tracking:'Awaiting Tracking',
      shipped:'Shipped',
      delivered:'Delivered'
    };
    if(key) return {key,label:labels[key]||key.replaceAll('_',' ')};
    if(row.order_status==='delivered') return {key:'delivered',label:'Delivered'};
    if(row.order_status==='shipped') return {key:'shipped',label:'Shipped'};
    if(row.fulfillment_method==='lalamove') return {key:'pickup',label:'Ready for Booking / Pickup'};
    if(row.fulfillment_method==='walk_in') return {key:'pickup',label:'Ready for Pickup'};
    if(row.fulfillment_method==='jnt') return {key:'needs_waybill',label:'Needs Waybill'};
    return {key:'packed',label:'Packed'};
  }

  function trackingSummary(row){
    return row.tracking_summary||row.order_tracking_number||row.shipment_ids||'—';
  }

  function invoiceState(row){
    if(row.invoice_sent_at) return {key:'sent',label:`Sent · ${row.invoice_sent_name||'Staff'}`};
    if(!row.listed_at) return {key:'unknown',label:'Not Recorded'};
    return {key:'pending',label:'Not Sent'};
  }

  function recordDate(row){
    return activeTab==='prepare' ? row.listed_at : row.packed_at;
  }

  function filteredRecords(){
    const query=TF.$('notebookSearch').value.trim().toLowerCase();
    const preset=TF.$('notebookDatePreset').value;
    const fulfillment=TF.$('notebookFulfillment').value;
    const sort=TF.$('notebookSort').value;
    const range=TF.presetRange(preset);

    const rows=records.filter(row=>activeTab==='prepare'?row.prepare_record:row.shipping_record).filter(row=>{
      const date=recordDate(row);
      if(range.start && !TF.dateInRange(date,range.start,range.end)) return false;
      if(fulfillment!=='all' && String(row.fulfillment_method||'unselected')!==fulfillment) return false;
      const haystack=[
        row.order_number,row.customer_name,row.phone,row.address,
        fulfillmentLabel(row.fulfillment_method),trackingSummary(row),
        row.listed_name,row.packed_name,row.shipment_ids
      ].join(' ').toLowerCase();
      if(query && !haystack.includes(query)) return false;
      return true;
    });

    rows.sort((a,b)=>{
      const av=recordDate(a)||'';
      const bv=recordDate(b)||'';
      return sort==='oldest'?av.localeCompare(bv):bv.localeCompare(av);
    });
    return rows;
  }

  function badge(status){
    return `<span class="notebook-status ${TF.esc(status.key)}">${TF.esc(status.label)}</span>`;
  }

  function flagHtml(row){
    const flags=[];
    if(row.delayed) flags.push('<span class="notebook-flag delayed">Delayed</span>');
    if(row.late_input) flags.push('<span class="notebook-flag late">Late Input</span>');
    return flags.join('');
  }

  function prepareRow(row){
    return `<tr>
      <td>${TF.formatDateTime(row.listed_at)}</td>
      <td><a href="./orderpage.html?open=${encodeURIComponent(row.order_id)}"><strong>${TF.esc(row.order_number)}</strong></a></td>
      <td><strong>${TF.esc(row.customer_name||'—')}</strong><small>${TF.esc(row.phone||'')}</small></td>
      <td>${TF.num(row.total_quantity).toLocaleString()} pcs</td>
      <td>${badge(prepareStatus(row))} ${flagHtml(row)}</td>
      <td>${TF.esc(row.listed_name||'—')}</td>
      <td>${TF.esc(fulfillmentLabel(row.fulfillment_method))}</td>
      <td><a class="btn small" href="./orderpage.html?open=${encodeURIComponent(row.order_id)}">Open Order</a></td>
    </tr>`;
  }

  function prepareCard(row){
    return `<article class="notebook-mobile-card">
      <div class="notebook-mobile-head"><div><strong>${TF.esc(row.order_number)}</strong><small>${TF.formatDateTime(row.listed_at)}</small></div>${badge(prepareStatus(row))}</div>
      <div class="notebook-mobile-customer"><strong>${TF.esc(row.customer_name||'—')}</strong><span>${TF.esc(row.phone||'')}</span></div>
      <div class="notebook-mobile-grid">
        <div><span>Qty</span><strong>${TF.num(row.total_quantity).toLocaleString()} pcs</strong></div>
        <div><span>Listed By</span><strong>${TF.esc(row.listed_name||'—')}</strong></div>
        <div><span>Courier</span><strong>${TF.esc(fulfillmentLabel(row.fulfillment_method))}</strong></div>
      </div>
      <div class="notebook-card-flags">${flagHtml(row)}</div>
      <a class="btn primary" href="./orderpage.html?open=${encodeURIComponent(row.order_id)}">Open Order</a>
    </article>`;
  }

  function shippingRow(row){
    const invoice=invoiceState(row);
    const invoiceHtml=invoice.key==='sent'
      ? `<span class="notebook-status delivered">${TF.esc(invoice.label)}</span>`
      : invoice.key==='unknown'
        ? '<span class="notebook-status">Not Recorded</span>'
        : '<span class="notebook-status waiting">Not Sent</span>';
    const action=row.fulfillment_method==='jnt'
      ? `<a class="btn small" href="./waybill.html?order=${encodeURIComponent(row.order_id)}">Open Shipment</a>`
      : `<a class="btn small" href="./orderpage.html?open=${encodeURIComponent(row.order_id)}">Open Order</a>`;
    return `<tr>
      <td>${TF.formatDateTime(row.packed_at)}</td>
      <td><a href="./orderpage.html?open=${encodeURIComponent(row.order_id)}"><strong>${TF.esc(row.order_number)}</strong></a></td>
      <td><strong>${TF.esc(row.customer_name||'—')}</strong><small>${TF.esc(row.phone||'')}</small></td>
      <td>${TF.esc(fulfillmentLabel(row.fulfillment_method))}</td>
      <td><span class="notebook-tracking">${TF.esc(trackingSummary(row))}</span></td>
      <td>${invoiceHtml}</td>
      <td>${badge(shippingStatus(row))}</td>
      <td>${TF.esc(row.packed_name||'Not Recorded')}</td>
      <td>${action}</td>
    </tr>`;
  }

  function shippingCard(row){
    const invoice=invoiceState(row);
    const action=row.fulfillment_method==='jnt'
      ? `<a class="btn primary" href="./waybill.html?order=${encodeURIComponent(row.order_id)}">Open Shipment</a>`
      : `<a class="btn primary" href="./orderpage.html?open=${encodeURIComponent(row.order_id)}">Open Order</a>`;
    return `<article class="notebook-mobile-card">
      <div class="notebook-mobile-head"><div><strong>${TF.esc(row.order_number)}</strong><small>Packed ${TF.formatDateTime(row.packed_at)}</small></div>${badge(shippingStatus(row))}</div>
      <div class="notebook-mobile-customer"><strong>${TF.esc(row.customer_name||'—')}</strong><span>${TF.esc(row.phone||'')}</span></div>
      <div class="notebook-mobile-grid">
        <div><span>Courier</span><strong>${TF.esc(fulfillmentLabel(row.fulfillment_method))}</strong></div>
        <div><span>Packed By</span><strong>${TF.esc(row.packed_name||'Not Recorded')}</strong></div>
        <div><span>Invoice</span><strong>${TF.esc(invoice.label)}</strong></div>
      </div>
      <div class="notebook-mobile-tracking"><span>Waybill / Tracking</span><strong>${TF.esc(trackingSummary(row))}</strong></div>
      ${action}
    </article>`;
  }

  function renderLoadMore(total,shown){
    if(shown>=total) return '';
    return `<div class="notebook-load-more"><button class="btn" type="button" data-notebook-more>Show 100 More</button><small>Showing ${shown.toLocaleString()} of ${total.toLocaleString()} records</small></div>`;
  }

  function render(){
    const rows=filteredRecords();
    const shownRows=rows.slice(0,visibleLimit);
    TF.$('prepareNotebookPanel').classList.toggle('hidden',activeTab!=='prepare');
    TF.$('shippingNotebookPanel').classList.toggle('hidden',activeTab!=='shipping');
    document.querySelectorAll('[data-notebook-tab]').forEach(button=>button.classList.toggle('active',button.dataset.notebookTab===activeTab));

    if(activeTab==='prepare'){
      TF.$('prepareResultCount').textContent=`${rows.length.toLocaleString()} records`;
      TF.$('prepareNotebookList').innerHTML=`
        <div class="notebook-mobile-list">${shownRows.map(prepareCard).join('')||'<div class="empty">No prepare records found.</div>'}</div>
        <div class="table-wrap notebook-table-wrap"><table class="notebook-table">
          <thead><tr><th>Date Listed</th><th>Order #</th><th>Customer</th><th>Qty</th><th>Status</th><th>Listed By</th><th>Fulfillment</th><th>Action</th></tr></thead>
          <tbody>${shownRows.map(prepareRow).join('')||'<tr><td colspan="8" class="empty">No prepare records found.</td></tr>'}</tbody>
        </table></div>
        ${renderLoadMore(rows.length,shownRows.length)}`;
    }else{
      TF.$('shippingResultCount').textContent=`${rows.length.toLocaleString()} records`;
      TF.$('shippingNotebookList').innerHTML=`
        <div class="notebook-mobile-list">${shownRows.map(shippingCard).join('')||'<div class="empty">No shipping records found.</div>'}</div>
        <div class="table-wrap notebook-table-wrap"><table class="notebook-table shipping">
          <thead><tr><th>Packed Date</th><th>Order #</th><th>Customer</th><th>Courier</th><th>Waybill / Tracking</th><th>Invoice</th><th>Shipping Status</th><th>Packed By</th><th>Action</th></tr></thead>
          <tbody>${shownRows.map(shippingRow).join('')||'<tr><td colspan="9" class="empty">No shipping records found.</td></tr>'}</tbody>
        </table></div>
        ${renderLoadMore(rows.length,shownRows.length)}`;
    }
  }

  function manilaDate(value){
    if(!value) return '';
    try{
      const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(value));
      const get=type=>parts.find(part=>part.type===type)?.value||'';
      return `${get('year')}-${get('month')}-${get('day')}`;
    }catch{return TF.isoDate(value);}
  }

  function renderCounts(){
    const today=TF.today();
    const prepare=records.filter(row=>row.prepare_record);
    const shipping=records.filter(row=>row.shipping_record);
    TF.$('notebookListedToday').textContent=prepare.filter(row=>manilaDate(row.listed_at)===today).length.toLocaleString();
    TF.$('notebookPackedToday').textContent=shipping.filter(row=>manilaDate(row.packed_at)===today).length.toLocaleString();
    TF.$('notebookWaybillCount').textContent=shipping.filter(row=>row.shipment_status==='needs_waybill').length.toLocaleString();
    TF.$('notebookShippedToday').textContent=shipping.filter(row=>manilaDate(row.shipment_shipped_at||row.order_shipped_at)===today).length.toLocaleString();
    TF.$('prepareTabCount').textContent=prepare.length.toLocaleString();
    TF.$('shippingTabCount').textContent=shipping.length.toLocaleString();
  }

  async function load(){
    records=await fetchAllRecords();
    renderCounts();
    render();
  }

  function resetAndRender(){
    visibleLimit=100;
    render();
  }

  function bind(){
    document.querySelectorAll('[data-notebook-tab]').forEach(button=>button.addEventListener('click',()=>{
      activeTab=button.dataset.notebookTab||'prepare';
      visibleLimit=100;
      render();
    }));
    TF.$('notebookSearch').addEventListener('input',resetAndRender);
    ['notebookDatePreset','notebookFulfillment','notebookSort'].forEach(id=>TF.$(id).addEventListener('change',resetAndRender));
    TF.$('notebookClear').addEventListener('click',()=>{
      TF.$('notebookSearch').value='';
      TF.$('notebookDatePreset').value='all';
      TF.$('notebookFulfillment').value='all';
      TF.$('notebookSort').value='newest';
      resetAndRender();
    });
    document.addEventListener('click',event=>{
      const button=event.target.closest('[data-notebook-more]');
      if(!button) return;
      visibleLimit+=100;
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