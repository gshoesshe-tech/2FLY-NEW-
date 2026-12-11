(() => {
  'use strict';
  const TF=window.TwoFly;
  let payments=[],orderMap=new Map(),matches=new Map(),loadVersion=0;
  const matchLabels={exact:'Exact match · ready for review',amount_review:'Amount mismatch',account_review:'Reference found under another account',date_review:'Payment date mismatch',duplicate_review:'Possible duplicate reference',outgoing:'Outgoing transaction · not eligible',not_found:'Transaction not found',awaiting_statement:'Awaiting updated statement',reference_review:'Check reference number',unavailable:'Statement match unavailable'};
  const selectedPayments=new Set();

  async function proofUrl(path){
    if(!path) return '';
    const result=await TF.state.supa.storage.from('payment-proofs').createSignedUrl(path,3600);
    if(result.error) return '';
    return result.data?.signedUrl||'';
  }

  async function loadOrders(ids){
    const map=new Map();
    for(let i=0;i<ids.length;i+=150){
      const batch=ids.slice(i,i+150);
      const [result,verified]=await Promise.all([
        TF.state.supa.from('orders').select('id,order_number,customer_name,phone,total_due,payment_status,created_at').in('id',batch),
        TF.state.supa.from('payments').select('order_id,amount').eq('status','verified').in('order_id',batch)
      ]);
      if(result.error||verified.error)throw result.error||verified.error;
      const sums=new Map();
      for(const p of verified.data||[])sums.set(p.order_id,(sums.get(p.order_id)||0)+TF.num(p.amount));
      for(const row of result.data||[]){const paid=sums.get(row.id)||0;map.set(row.id,{...row,verified_total_paid:paid,remaining_balance:Math.max(0,TF.num(row.total_due)-paid)});}
    }
    return map;
  }

  function filterRows(){
    const account=TF.$('paymentAccountFilter').value;
    const search=TF.$('paymentSearch').value.trim().toLowerCase();
    const sort=TF.$('paymentSort').value;
    const rows=payments.filter(row=>{
      if(row.status!=='submitted') return false;
      const wanted=TF.$('statementMatchFilter')?.value||'all',match=matches.get(row.payment_id)?.status||'unavailable';
      if(wanted==='review'&&['exact','awaiting_statement'].includes(match))return false;
      if(wanted!=='all'&&wanted!=='review'&&wanted!==match)return false;
      if(account!=='all' && String(row.cash_account_name||'')!==account) return false;
      const order=orderMap.get(row.order_id)||{};
      const text=[order.order_number,order.customer_name,order.phone,row.reference_number,row.cash_account_name].join(' ').toLowerCase();
      if(search && !text.includes(search)) return false;
      return true;
    });
    rows.sort((a,b)=>{
      if(sort==='newest') return String(b.submitted_at||'').localeCompare(String(a.submitted_at||''));
      if(sort==='largest') return TF.num(b.amount)-TF.num(a.amount);
      return String(a.submitted_at||'').localeCompare(String(b.submitted_at||''));
    });
    return rows;
  }

  function refreshFilters(){
    const names=[...new Set(payments.filter(p=>p.status==='submitted').map(p=>p.cash_account_name).filter(Boolean))].sort();
    const select=TF.$('paymentAccountFilter');
    const keep=select.value||'all';
    select.innerHTML='<option value="all">All Accounts</option>'+names.map(name=>`<option value="${TF.esc(name)}">${TF.esc(name)}</option>`).join('');
    if(keep==='all'||names.includes(keep)) select.value=keep;
    TF.$('payAccountCount').textContent=names.length.toLocaleString();
    const quick=TF.$('paymentAccountQuick');
    if(quick){
      quick.innerHTML='<button type="button" data-account-quick="all" class="'+(select.value==='all'?'active':'')+'">All</button>'+
        names.map(name=>'<button type="button" data-account-quick="'+TF.esc(name)+'" class="'+(select.value===name?'active':'')+'">'+TF.esc(name)+'</button>').join('');
    }
  }

  function updateBulkBar(){
    const bar=TF.$('paymentBulkBar');
    if(!bar) return;
    const accountSelected=TF.$('paymentAccountFilter')?.value!=='all';
    const visibleCount=filterRows().length;
    bar.classList.toggle('hidden',!accountSelected||visibleCount===0);
    TF.$('paymentSelectedCount').textContent=`${selectedPayments.size} selected · ${visibleCount} visible`;
  }

  async function render(){
    const rows=filterRows();
    TF.$('paymentResultCount').textContent=`${rows.length.toLocaleString()} payment${rows.length===1?'':'s'} waiting · ${rows.filter(r=>matches.get(r.payment_id)?.status==='exact').length} exact matches`;
    TF.$('payWaitingCount').textContent=payments.filter(p=>p.status==='submitted').length.toLocaleString();
    TF.$('payWaitingAmount').textContent=TF.money(payments.filter(p=>p.status==='submitted').reduce((s,p)=>s+TF.num(p.amount),0));
    const oldest=payments.filter(p=>p.status==='submitted').sort((a,b)=>String(a.submitted_at||'').localeCompare(String(b.submitted_at||'')))[0];
    TF.$('payOldestWaiting').textContent=oldest?TF.formatDateTime(oldest.submitted_at):'—';

    const cards=[];
    for(const row of rows){
      const order=orderMap.get(row.order_id)||{};
      const match=matches.get(row.payment_id)||{status:'unavailable'};
      const exact=match.status==='exact';
      const paid=TF.num(order.verified_total_paid);
      const total=TF.num(order.total_due);
      const progress=total>0?Math.max(0,Math.min(100,Math.round((paid/total)*100))):(paid>0?100:0);
      cards.push(`<article class="payment-review-card ${selectedPayments.has(row.payment_id)?'selected':''}">
        
        <div class="payment-review-head">
          <div><strong>${TF.money(row.amount)}</strong><span class="pill warn">For Verification</span></div>
          <small>${TF.formatDateTime(row.submitted_at)}</small>
        </div>
        <div class="payment-review-order">
          <strong>${TF.esc(order.order_number||'Order')}</strong>
          <span>${TF.esc(order.customer_name||'—')} · ${TF.esc(order.phone||'')}</span>
        </div>
        <div class="payment-order-progress">
          <div><span>Total</span><strong>${TF.money(total)}</strong></div>
          <div><span>Paid</span><strong class="text-ok">${TF.money(paid)}</strong></div>
          <div><span>Balance</span><strong class="${TF.num(order.remaining_balance)>0?'text-danger':''}">${TF.money(order.remaining_balance||0)}</strong></div>
          <div class="payment-progress-track"><i style="width:${progress}%"></i><span>${progress}% Paid</span></div>
        </div>
        <div class="payment-submission-grid">
          <div><span>Receiving account</span><strong>${TF.esc(row.cash_account_name||'Unknown')}</strong></div>
          <div><span>Payment date</span><strong>${TF.formatDate(row.payment_date)}</strong></div>
          <div><span>Reference</span><strong>${TF.esc(row.reference_number||'—')}</strong></div>
          <div><span>This payment</span><strong>${TF.money(row.amount)}</strong></div>
        </div>
        ${row.notes?`<p class="payment-submission-note">${TF.esc(row.notes)}</p>`:''}
        <div class="notice ${exact?'ok':'warn'}"><strong>${TF.esc(matchLabels[match.status]||'Needs review')}</strong>${match.transaction_at?'<p>Statement: '+TF.esc(match.transaction_at.replace('T',' '))+' · '+TF.money(match.amount)+' · ref '+TF.esc(match.reference||'')+'</p>':''}<small>${exact?'Compare with the submitted payment, then confirm individually.':'Do not reject just because a statement match is unavailable. Verify manually if needed.'}</small></div>
        <div class="payment-review-actions">
          ${row.proof_storage_path?`<button class="btn" type="button" data-proof-id="${row.payment_id}">View Proof</button>`:'<span class="muted">Proof unavailable</span>'}
          <a class="btn" href="./orderpage.html?open=${encodeURIComponent(row.order_id)}&focus=payment">Open Order</a>
          <button class="btn danger" type="button" data-payment-review="reject" data-id="${row.payment_id}">Reject</button>
          <button class="btn primary" type="button" data-payment-review="${exact?'statement_confirm':'confirm'}" data-id="${row.payment_id}">${exact?'Confirm Matched Payment':'Manual Confirm'}</button>
        </div>
      </article>`);
    }
    TF.$('paymentVerificationList').innerHTML=cards.join('')||'<div class="empty">No payments are waiting for verification.</div>';
    updateBulkBar();
  }

  async function confirmSelected(){
    const account=TF.$('paymentAccountFilter').value;
    if(account==='all') return TF.toast('Select the GCash receiving account first',true);
    const rows=payments.filter(row=>selectedPayments.has(row.payment_id)&&row.status==='submitted');
    if(!rows.length) return TF.toast('Select at least one payment',true);
    if(rows.some(row=>String(row.cash_account_name||'')!==account)) return TF.toast('Selected payments must match the chosen GCash account',true);
    const total=rows.reduce((sum,row)=>sum+TF.num(row.amount),0);
    if(!confirm(`Confirm ${rows.length} selected payment(s) totaling ${TF.money(total)} are visible in ${account}?`)) return;

    const button=TF.$('confirmSelectedPayments');
    TF.setLoading(button,true,'Confirming…');
    const errors=[];
    try{
      for(const row of rows){
        const result=await TF.state.supa.rpc('review_submitted_payment_v16',{
          p_payment_id:row.payment_id,
          p_decision:'confirm',
          p_rejection_reason:null
        });
        if(result.error) errors.push(`${row.payment_id}: ${result.error.message}`);
      }
      selectedPayments.clear();
      await load();
      if(errors.length) TF.toast(`${rows.length-errors.length} confirmed; ${errors.length} failed`,true);
      else TF.toast(`${rows.length} payment(s) confirmed`);
    } finally {
      TF.setLoading(button,false);
    }
  }

  async function review(button){
    const id=button.dataset.id;
    const decision=button.dataset.paymentReview;
    let reason=null;
    if(decision==='reject'){
      reason=prompt('Why is this payment being rejected?');
      if(reason===null) return;
      if(!reason.trim()){TF.toast('Rejection reason is required',true);return;}
    }else if(!confirm(decision==='statement_confirm'?'Confirm this exact statement match and apply payment to the order?':'Confirm ONLY after independently checking this payment in the actual receiving account. Continue?')) return;

    TF.setLoading(button,true,decision==='reject'?'Rejecting…':'Confirming…');
    try{
      const result=decision==='statement_confirm'?await TF.state.supa.rpc('statement_confirm_v1',{p_payment:id}):await TF.state.supa.rpc('review_submitted_payment_v16',{p_payment_id:id,p_decision:decision,p_rejection_reason:reason});
      if(result.error) throw result.error;
      TF.toast(decision==='reject'?'Payment rejected':'Payment verified');
      await load();
    }finally{TF.setLoading(button,false);}
  }

  async function load(){
    const version=++loadVersion, rows=[];
    for(let offset=0;;offset+=500){
      const result=await TF.state.supa.from('v_payment_verification_queue_v16').select('payment_id,order_id,amount,payment_date,payment_method,cash_account_id,cash_account_name,reference_number,proof_storage_path,notes,status,submitted_at,can_current_user_review').eq('status','submitted').eq('can_current_user_review',true).order('submitted_at',{ascending:true}).order('payment_id',{ascending:true}).range(offset,offset+499);
      if(result.error)throw result.error;
      rows.push(...(result.data||[]));if((result.data||[]).length<500)break;
    }
    const nextMatches=new Map();
    const matchLoad=(async()=>{for(let i=0;i<rows.length;i+=250){
      const result=await TF.state.supa.rpc('statement_matches_v1',{p_ids:rows.slice(i,i+250).map(p=>p.payment_id)});
      if(result.error){console.warn('Statement matching unavailable',result.error.message);break;}
      for(const r of result.data||[])nextMatches.set(r.payment_id,r.result);
    }})();
    const [nextOrders]=await Promise.all([loadOrders([...new Set(rows.map(p=>p.order_id).filter(Boolean))]),matchLoad]);
    if(version!==loadVersion)return;
    payments=rows;matches=nextMatches;orderMap=nextOrders;
    for(const id of [...selectedPayments]) if(!payments.some(row=>row.payment_id===id&&row.status==='submitted')) selectedPayments.delete(id);
    refreshFilters();
    await render();
  }

  function bind(){
    TF.$('paymentAccountFilter').addEventListener('change',()=>{
      selectedPayments.clear();
      refreshFilters();
      render().catch(e=>TF.fail(e,'Payment view failed'));
    });
    TF.$('paymentSearch').addEventListener('input',()=>render().catch(e=>TF.fail(e,'Payment view failed')));
    TF.$('paymentSort').addEventListener('change',()=>render().catch(e=>TF.fail(e,'Payment view failed')));
    TF.$('statementMatchFilter')?.addEventListener('change',()=>render().catch(e=>TF.fail(e,'Payment view failed')));
    TF.$('paymentClear').addEventListener('click',()=>{
      TF.$('paymentAccountFilter').value='all';TF.$('paymentSearch').value='';TF.$('paymentSort').value='oldest';if(TF.$('statementMatchFilter'))TF.$('statementMatchFilter').value='all';
      render().catch(e=>TF.fail(e,'Payment view failed'));
    });
    TF.$('paymentVerificationList').addEventListener('click',event=>{
      const proof=event.target.closest('[data-proof-id]');
      if(proof){const row=payments.find(r=>r.payment_id===proof.dataset.proofId);const tab=window.open('about:blank','_blank');if(tab)tab.opener=null;proofUrl(row?.proof_storage_path).then(url=>{if(!url){tab?.close();TF.toast('Proof unavailable',true);}else if(tab)tab.location.href=url;else window.location.href=url;}).catch(e=>{tab?.close();TF.fail(e,'Proof unavailable');});return;}
      const select=event.target.closest('[data-select-payment]');
      if(select){
        select.checked?selectedPayments.add(select.dataset.selectPayment):selectedPayments.delete(select.dataset.selectPayment);
        updateBulkBar();
        select.closest('.payment-review-card')?.classList.toggle('selected',select.checked);
        return;
      }
      const button=event.target.closest('[data-payment-review]');
      if(button) review(button).catch(e=>TF.fail(e,'Payment review failed'));
    });
    TF.$('paymentAccountQuick')?.addEventListener('click',event=>{
      const button=event.target.closest('[data-account-quick]');
      if(!button) return;
      TF.$('paymentAccountFilter').value=button.dataset.accountQuick;
      selectedPayments.clear();
      refreshFilters();
      render().catch(e=>TF.fail(e,'Payment view failed'));
    });
    TF.$('selectVisiblePayments')?.addEventListener('click',()=>{
      const account=TF.$('paymentAccountFilter').value;
      if(account==='all') return TF.toast('Choose Mona, Lorna, Myra, Marian, or another receiving account first',true);
      filterRows().forEach(row=>selectedPayments.add(row.payment_id));
      render().catch(e=>TF.fail(e,'Payment selection failed'));
    });
    TF.$('clearPaymentSelection')?.addEventListener('click',()=>{
      selectedPayments.clear();
      render().catch(e=>TF.fail(e,'Payment view failed'));
    });
    TF.$('confirmSelectedPayments')?.addEventListener('click',()=>confirmSelected().catch(e=>TF.fail(e,'Bulk payment confirmation failed')));
    window.addEventListener('twofly:refresh',()=>load().catch(e=>TF.fail(e,'Payment refresh failed')));
    setInterval(()=>{if(!document.hidden)load().catch(e=>console.warn('Payment auto-refresh failed',e));},45000);
  }

  TF.ready.then(async()=>{bind();await load();}).catch(e=>TF.fail(e,'Payment Verification failed'));
})();