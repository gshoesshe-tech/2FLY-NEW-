(() => {
  'use strict';
  const TF=window.TwoFly;
  let legacy=[];
  let carried=[];
  let activeTab='review';
  let visibleLimit=100;
  const selected=new Set();

  const inactiveStatuses=new Set(['cancelled','refunded','delivered','shipped']);

  async function fetchAll(table){
    const all=[];
    const size=1000;
    for(let from=0;from<50000;from+=size){
      const result=await TF.state.supa.from(table).select('*')
        .order('created_at',{ascending:false})
        .range(from,from+size-1);
      if(result.error) throw result.error;
      const rows=result.data||[];
      all.push(...rows);
      if(rows.length<size) break;
    }
    return all;
  }

  function isReview(row){
    return !inactiveStatuses.has(String(row.status||''));
  }

  function statusText(row){
    return TF.statusLabel(row.status||'');
  }

  function paymentText(row){
    if(TF.num(row.pending_payment_count)>0) return 'For Verification';
    return TF.statusLabel(row.payment_status||'unpaid');
  }

  function fulfillmentText(value){
    if(value==='jnt') return 'J&T';
    if(value==='lalamove') return 'Lalamove';
    if(value==='walk_in') return 'Walk-in / Pickup';
    return 'Not Selected';
  }

  function currentRows(){
    return activeTab==='carried' ? carried : legacy;
  }

  function filtered(){
    const q=TF.$('legacySearch').value.trim().toLowerCase();
    const status=TF.$('legacyStatus').value;
    const sort=TF.$('legacySort').value;
    let rows=currentRows().filter(row=>{
      if(activeTab==='review' && !isReview(row)) return false;
      if(status!=='all'){
        if(status==='cancelled'){
          if(!['cancelled','refunded'].includes(row.status)) return false;
        }else if(row.status!==status) return false;
      }
      const text=[
        row.order_number,row.customer_name,row.phone,row.tracking_number,
        row.fulfillment_method,row.status,row.payment_status
      ].join(' ').toLowerCase();
      if(q && !text.includes(q)) return false;
      return true;
    });
    rows.sort((a,b)=>{
      const av=String(a.created_at||a.order_date||'');
      const bv=String(b.created_at||b.order_date||'');
      return sort==='oldest'?av.localeCompare(bv):bv.localeCompare(av);
    });
    return rows;
  }

  function stateBadge(row){
    const tone=['shipped','delivered'].includes(row.status)?'ok':
      ['cancelled','refunded'].includes(row.status)?'danger':
      ['draft','payment_review','ready_to_ship','packing'].includes(row.status)?'warn':'';
    return `<span class="pill ${tone}">${TF.esc(statusText(row))}</span>`;
  }

  function checkbox(row){
    return `<input type="checkbox" data-legacy-select="${row.id}" ${selected.has(row.id)?'checked':''} aria-label="Select order">`;
  }

  function rowAction(row){
    if(activeTab==='carried'){
      return `<button class="btn small" type="button" data-return-legacy="${row.id}">Return to Legacy</button>`;
    }
    return `<button class="btn small primary" type="button" data-carry-over="${row.id}">Carry Over</button>`;
  }

  function tableRow(row){
    return `<tr>
      <td>${checkbox(row)}</td>
      <td><strong>${TF.esc(row.order_number||'—')}</strong><small>${TF.formatDate(row.order_date)}</small></td>
      <td><strong>${TF.esc(row.customer_name||'—')}</strong><small>${TF.esc(row.phone||'')}</small></td>
      <td>${TF.num(row.total_quantity).toLocaleString()} pcs</td>
      <td>${stateBadge(row)}</td>
      <td><span class="legacy-payment">${TF.esc(paymentText(row))}</span></td>
      <td>${TF.esc(fulfillmentText(row.fulfillment_method))}</td>
      <td><code>${TF.esc(row.tracking_number||'—')}</code></td>
      <td>${rowAction(row)}</td>
    </tr>`;
  }

  function mobileCard(row){
    return `<article class="legacy-mobile-card">
      <div class="legacy-mobile-head"><label>${checkbox(row)}<span>${TF.esc(row.order_number||'—')}</span></label>${stateBadge(row)}</div>
      <small>${TF.formatDate(row.order_date)}</small>
      <div class="legacy-mobile-customer"><strong>${TF.esc(row.customer_name||'—')}</strong><span>${TF.esc(row.phone||'')}</span></div>
      <div class="legacy-mobile-grid">
        <div><span>Qty</span><strong>${TF.num(row.total_quantity).toLocaleString()} pcs</strong></div>
        <div><span>Payment</span><strong>${TF.esc(paymentText(row))}</strong></div>
        <div><span>Courier</span><strong>${TF.esc(fulfillmentText(row.fulfillment_method))}</strong></div>
      </div>
      ${row.tracking_number?`<div class="legacy-tracking"><span>Tracking</span><strong>${TF.esc(row.tracking_number)}</strong></div>`:''}
      ${rowAction(row)}
    </article>`;
  }

  function renderBulk(){
    const bar=TF.$('legacyBulkBar');
    bar.classList.toggle('hidden',selected.size===0);
    TF.$('legacySelectedCount').textContent=`${selected.size} selected`;
    const carriedMode=activeTab==='carried';
    TF.$('legacyBulkAction').textContent=carriedMode?'Return Selected to Legacy':'Carry Over Selected';
    TF.$('legacyBulkHint').textContent=carriedMode
      ? 'Returning removes the manual carry-over and restores the automatic Legacy rule.'
      : 'Move only genuine unfinished orders into Current Ops.';
  }

  function render(){
    const rows=filtered();
    const shown=rows.slice(0,visibleLimit);
    const title=activeTab==='review'?'Legacy orders needing review':activeTab==='all'?'All legacy records':'Older orders carried into Current Ops';
    const subtitle=activeTab==='carried'
      ? 'These orders were manually brought forward after the clean start.'
      : activeTab==='review'
        ? 'Statuses may be stale. Leave them archived unless the order genuinely still needs work.'
        : 'Historical records remain searchable but do not affect staff queues.';
    TF.$('legacyListTitle').textContent=title;
    TF.$('legacyListSubtitle').textContent=subtitle;
    TF.$('legacyResultCount').textContent=`${rows.length.toLocaleString()} records`;

    TF.$('legacyList').innerHTML=`
      <div class="legacy-mobile-list">${shown.map(mobileCard).join('')||'<div class="empty">No records found.</div>'}</div>
      <div class="table-wrap legacy-table-wrap"><table class="legacy-table">
        <thead><tr><th></th><th>Order</th><th>Customer</th><th>Qty</th><th>Status</th><th>Payment</th><th>Fulfillment</th><th>Tracking</th><th>Action</th></tr></thead>
        <tbody>${shown.map(tableRow).join('')||'<tr><td colspan="9" class="empty">No records found.</td></tr>'}</tbody>
      </table></div>
      ${shown.length<rows.length?`<div class="legacy-more"><button class="btn" data-legacy-more type="button">Show 100 More</button><small>Showing ${shown.length.toLocaleString()} of ${rows.length.toLocaleString()}</small></div>`:''}
    `;
    renderBulk();
  }

  function renderCounts(){
    TF.$('legacyTotalCount').textContent=legacy.length.toLocaleString();
    TF.$('legacyReviewCount').textContent=legacy.filter(isReview).length.toLocaleString();
    TF.$('legacyReadyShipCount').textContent=legacy.filter(row=>row.status==='ready_to_ship').length.toLocaleString();
    TF.$('legacyCarryCount').textContent=carried.length.toLocaleString();
  }

  async function changeScope(ids,scope){
    if(!ids.length) return;
    const returning=scope==='auto';
    const message=returning
      ? `Return ${ids.length} selected order(s) to Legacy Archive?`
      : `Carry ${ids.length} selected order(s) into Current Ops? Only do this for orders that genuinely still need work.`;
    if(!confirm(message)) return;
    const reason=returning ? 'Returned to automatic clean-start scope' : 'Carried over after Dec 8 clean start';
    const result=await TF.state.supa.rpc('set_order_ops_scope_v1',{
      p_order_ids:ids,
      p_scope:scope,
      p_reason:reason
    });
    if(result.error) throw result.error;
    selected.clear();
    TF.toast(returning?'Returned to Legacy Archive':'Moved to Current Ops');
    await load();
  }

  async function load(){
    const [legacyRows,carriedRows]=await Promise.all([
      fetchAll('v_legacy_orders_v1'),
      fetchAll('v_carried_over_orders_v1')
    ]);
    legacy=legacyRows;
    carried=carriedRows;
    for(const id of [...selected]){
      const pool=activeTab==='carried'?carried:legacy;
      if(!pool.some(row=>row.id===id)) selected.delete(id);
    }
    renderCounts();
    render();
  }

  function reset(){
    visibleLimit=100;
    selected.clear();
    render();
  }

  function bind(){
    document.querySelectorAll('[data-legacy-tab]').forEach(button=>button.addEventListener('click',()=>{
      activeTab=button.dataset.legacyTab||'review';
      document.querySelectorAll('[data-legacy-tab]').forEach(b=>b.classList.toggle('active',b===button));
      reset();
    }));
    TF.$('legacySearch').addEventListener('input',reset);
    TF.$('legacyStatus').addEventListener('change',reset);
    TF.$('legacySort').addEventListener('change',reset);
    TF.$('legacyClear').addEventListener('click',()=>{
      TF.$('legacySearch').value='';
      TF.$('legacyStatus').value='all';
      TF.$('legacySort').value='newest';
      reset();
    });
    TF.$('legacyClearSelection').addEventListener('click',()=>{selected.clear();render();});
    TF.$('legacyBulkAction').addEventListener('click',()=>changeScope([...selected],activeTab==='carried'?'auto':'current').catch(e=>TF.fail(e,'Scope update failed')));
    TF.$('legacyList').addEventListener('change',event=>{
      const box=event.target.closest('[data-legacy-select]');
      if(!box) return;
      box.checked?selected.add(box.dataset.legacySelect):selected.delete(box.dataset.legacySelect);
      renderBulk();
    });
    TF.$('legacyList').addEventListener('click',event=>{
      const carry=event.target.closest('[data-carry-over]');
      if(carry) return changeScope([carry.dataset.carryOver],'current').catch(e=>TF.fail(e,'Carry over failed'));
      const back=event.target.closest('[data-return-legacy]');
      if(back) return changeScope([back.dataset.returnLegacy],'auto').catch(e=>TF.fail(e,'Return to Legacy failed'));
      if(event.target.closest('[data-legacy-more]')){visibleLimit+=100;render();}
    });
    window.addEventListener('twofly:refresh',()=>load().catch(e=>TF.fail(e,'Legacy refresh failed')));
  }

  TF.ready.then(async()=>{
    if(!TF.isManagement()) return;
    bind();
    await load();
  }).catch(e=>TF.fail(e,'Legacy Archive failed'));
})();