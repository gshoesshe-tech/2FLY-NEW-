(() => {
  'use strict';
  const TF=window.TwoFly;
  let legacy=[];
  let carried=[];
  let activeTab='review';
  let visibleLimit=100;
  const selected=new Set();
  let busy=false;
  let loading=false, loaded=false;
  const correctionStatuses=['shipped','delivered','cancelled'];

  const inactiveStatuses=new Set(['cancelled','refunded','delivered','shipped']);

  async function fetchAll(table,sort='created_at',columns='*',filter=null){
    const all=[];
    const size=250;
    for(let from=0;from<50000;from+=size){
      let query=TF.state.supa.from(table).select(columns).order(sort,{ascending:false});
      if(filter)query=query.eq(filter[0],filter[1]);
      const result=await query.range(from,from+size-1);
      if(result.error) throw new Error(table+': '+result.error.message);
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
    const c=row.correction;
    const note=c&&c.corrected_status&&c.original_status===row.original_status
      ? '<small>Corrected • '+TF.esc(c.actor_name)+' • '+TF.esc(TF.formatDate(c.corrected_at))+'</small>' : '';
    return '<span class="pill '+tone+'">'+TF.esc(statusText(row))+'</span>'+note;
  }

  function checkbox(row){
    return `<input type="checkbox" data-legacy-select="${row.id}" ${selected.has(row.id)?'checked':''} aria-label="Select order">`;
  }

  function rowAction(row){
    if(activeTab==='carried'){
      return `<button class="btn small" type="button" data-return-legacy="${row.id}">Return to Legacy</button>`;
    }
    const corrected=row.correction && row.correction.corrected_status && row.correction.original_status===row.original_status;
    const actions=corrected
      ? '<button class="btn small" type="button" data-undo-correction="'+row.id+'">Undo Correction</button>'
      : '<button class="btn small primary" type="button" data-carry-over="'+row.id+'">Carry Over</button>';
    return actions+' <button class="btn small" type="button" data-correct="'+row.id+'">Quick Update</button> <button class="btn small" type="button" data-history="'+row.id+'">History</button>';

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
    TF.$('legacyCorrectionControls').classList.toggle('hidden',carriedMode);
    TF.$('legacyBulkAction').disabled=busy||(!carriedMode&&legacy.some(r=>selected.has(r.id)&&r.correction?.corrected_status&&r.correction.original_status===r.original_status));
    TF.$('legacyBulkCorrect').disabled=busy;
    TF.$('legacyBulkUndo').disabled=busy;
    TF.$('legacyBulkAction').textContent=carriedMode?'Return Selected to Legacy':'Carry Over Selected';
    TF.$('legacyBulkHint').textContent=carriedMode
      ? 'Returning removes the manual carry-over and restores the automatic Legacy rule.'
      : 'Move only genuine unfinished orders into Current Ops.';
  }

  function render(){
    if(!loaded)return;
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
        <thead><tr><th><input type="checkbox" data-select-visible aria-label="Select visible orders" ${shown.length&&shown.every(r=>selected.has(r.id))?'checked':''}></th><th>Order</th><th>Customer</th><th>Qty</th><th>Status</th><th>Payment</th><th>Fulfillment</th><th>Tracking</th><th>Action</th></tr></thead>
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
    if(!ids.length || busy || !loaded) return;
    if(scope==='current' && legacy.some(r=>ids.includes(r.id)&&r.correction?.corrected_status&&r.correction.original_status===r.original_status)) throw new Error('Undo historical corrections before carrying these orders over.');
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
    if(loading)return;
    loading=true;loaded=false;selected.clear();renderBulk();
    const counters=['legacyTotalCount','legacyReviewCount','legacyReadyShipCount','legacyCarryCount','legacyResultCount'];
    counters.forEach(id=>TF.$(id).textContent='—');
    TF.$('legacyList').textContent='Loading archived orders…';
    try{
      const columns='id,order_number,order_date,created_at,customer_name,phone,status,payment_status,fulfillment_method,tracking_number';
      const [orderRows,scopeRows,itemRows,pendingRows,corrections]=await Promise.all([
        fetchAll('orders','id',columns),
        fetchAll('v_order_ops_scope_v1','order_id','order_id,ops_scope,scope_source,created_at,cutover_at'),
        fetchAll('order_items','id','id,order_id,quantity'),
        fetchAll('payments','id','id,order_id',['status','submitted']),
        fetchAll('v_legacy_status_latest_v1','id')
      ]);
      const scope=new Map(scopeRows.map(r=>[r.order_id,r]));
      if(orderRows.some(r=>!scope.has(r.id)))throw new Error('Order scope coverage incomplete. Refresh to retry.');
      const quantities=new Map(), pending=new Map(), map=new Map(corrections.map(c=>[c.order_id,c]));
      itemRows.forEach(r=>quantities.set(r.order_id,(quantities.get(r.order_id)||0)+TF.num(r.quantity)));
      pendingRows.forEach(r=>pending.set(r.order_id,(pending.get(r.order_id)||0)+1));
      const rows=orderRows.map(row=>({...row,total_quantity:quantities.get(row.id)||0,pending_payment_count:pending.get(row.id)||0}));
      legacy=rows.filter(r=>scope.get(r.id).ops_scope==='legacy').map(row=>{
        const correction=map.get(row.id);
        return {...row,original_status:row.status,correction,status:correction?.corrected_status&&correction.original_status===row.status?correction.corrected_status:row.status};
      });
      carried=rows.filter(r=>{
        const sc=scope.get(r.id);
        return sc.ops_scope==='current'&&sc.scope_source==='manual'&&new Date(sc.created_at)<new Date(sc.cutover_at);
      });
      loaded=true;renderCounts();render();
    }catch(error){
      TF.$('legacyList').textContent='Archive could not load. Click Refresh to retry. No records were changed.';
      throw error;
    }finally{loading=false;}
  }

  async function correct(ids,status){
    if(busy||!loaded||activeTab==='carried'||!ids.length)return;
    if(ids.length>100)throw new Error('Select at most 100 orders per update.');
    const rows=ids.map(id=>legacy.find(r=>r.id===id));
    if(rows.some(r=>!r))throw new Error('Refresh the archive first.');
    if(status!==null&&!correctionStatuses.includes(status))throw new Error('Choose a valid status.');
    if(status===null&&rows.some(r=>!r.correction?.corrected_status||r.correction.original_status!==r.original_status))throw new Error('Select only orders with an active correction to undo.');
    const label=status===null?'Undo historical correction':'Mark as '+TF.statusLabel(status);
    const reason=prompt(label+' for '+ids.length+' order(s). Enter confirmation source / reason (e.g. courier tracking confirmed):');
    if(reason===null)return;
    if(!reason.trim()||reason.trim().length>500)throw new Error('Enter a reason of 1–500 characters.');
    if(!confirm(label+' for '+ids.length+' order(s)? This changes the archive display only; payments, shipment dates and Current Ops are unchanged.'))return;
    busy=true;renderBulk();
    try{
      const result=await TF.state.supa.rpc('correct_legacy_status_v1',{p_orders:rows.map(r=>({id:r.id,revision:r.correction?.id??null,original_status:r.original_status})),p_status:status,p_reason:reason.trim()});
      if(result.error)throw result.error;
      selected.clear();
      TF.toast(result.data+' historical correction(s) saved');
      await load();
    }finally{busy=false;renderBulk();}
  }

  async function history(id){
    const result=await TF.state.supa.from('legacy_status_audit_v1').select('previous_status,corrected_status,original_status,reason,actor_name,corrected_at').eq('order_id',id).order('id',{ascending:false}).limit(100);
    if(result.error)throw result.error;
    const rows=result.data||[];
    const dialog=TF.$('legacyHistoryDialog');
    TF.$('legacyHistoryContent').textContent=rows.length?rows.map(r=>TF.formatDate(r.corrected_at)+' • '+r.actor_name+'\n'+TF.statusLabel(r.previous_status)+' → '+(r.corrected_status?TF.statusLabel(r.corrected_status):'Original: '+TF.statusLabel(r.original_status))+'\n'+r.reason).join('\n\n'):'No corrections recorded.';
    dialog.showModal();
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
    TF.$('legacyBulkCorrect').addEventListener('click',()=>correct([...selected],TF.$('legacyCorrectionStatus').value).catch(e=>TF.fail(e,'Correction failed')));
    TF.$('legacyBulkUndo').addEventListener('click',()=>correct([...selected],null).catch(e=>TF.fail(e,'Undo failed')));
    TF.$('legacyHistoryClose').addEventListener('click',()=>TF.$('legacyHistoryDialog').close());
    TF.$('legacyClearSelection').addEventListener('click',()=>{selected.clear();render();});
    TF.$('legacyBulkAction').addEventListener('click',()=>changeScope([...selected],activeTab==='carried'?'auto':'current').catch(e=>TF.fail(e,'Scope update failed')));
    TF.$('legacyList').addEventListener('change',event=>{
      if(event.target.closest('[data-select-visible]')){
        const checked=event.target.checked;
        filtered().slice(0,visibleLimit).forEach(r=>checked?selected.add(r.id):selected.delete(r.id));
        render();return;
      }
      const box=event.target.closest('[data-legacy-select]');
      if(!box) return;
      box.checked?selected.add(box.dataset.legacySelect):selected.delete(box.dataset.legacySelect);
      render();
    });
    TF.$('legacyList').addEventListener('click',event=>{
      const quick=event.target.closest('[data-correct]');
      if(quick){
        const status=prompt('Historical status: enter shipped, delivered or cancelled','delivered');
        if(status!==null)return correct([quick.dataset.correct],status.trim().toLowerCase()).catch(e=>TF.fail(e,'Correction failed'));
        return;
      }
      const undo=event.target.closest('[data-undo-correction]');
      if(undo)return correct([undo.dataset.undoCorrection],null).catch(e=>TF.fail(e,'Undo failed'));
      const hist=event.target.closest('[data-history]');
      if(hist)return history(hist.dataset.history).catch(e=>TF.fail(e,'History failed'));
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