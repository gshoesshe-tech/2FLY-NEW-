(() => {
  'use strict';
  const TF=window.TwoFly;
  let payments=[],orderMap=new Map();

  async function proofUrl(path){
    if(!path) return '';
    const result=await TF.state.supa.storage.from('payment-proofs').createSignedUrl(path,3600);
    if(result.error) return '';
    return result.data?.signedUrl||'';
  }

  async function loadOrders(ids){
    const map=new Map();
    for(let i=0;i<ids.length;i+=150){
      const result=await TF.state.supa.from('v_daily_ops_orders_v16').select('id,order_number,customer_name,phone,total_due,verified_total_paid,remaining_balance,payment_status').in('id',ids.slice(i,i+150));
      if(result.error) throw result.error;
      (result.data||[]).forEach(row=>map.set(row.id,row));
    }
    return map;
  }

  function filterRows(){
    const account=TF.$('paymentAccountFilter').value;
    const search=TF.$('paymentSearch').value.trim().toLowerCase();
    const sort=TF.$('paymentSort').value;
    const rows=payments.filter(row=>{
      if(row.status!=='submitted') return false;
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
  }

  async function render(){
    const rows=filterRows();
    TF.$('paymentResultCount').textContent=`${rows.length.toLocaleString()} payment${rows.length===1?'':'s'} waiting`;
    TF.$('payWaitingCount').textContent=payments.filter(p=>p.status==='submitted').length.toLocaleString();
    TF.$('payWaitingAmount').textContent=TF.money(payments.filter(p=>p.status==='submitted').reduce((s,p)=>s+TF.num(p.amount),0));
    const oldest=payments.filter(p=>p.status==='submitted').sort((a,b)=>String(a.submitted_at||'').localeCompare(String(b.submitted_at||'')))[0];
    TF.$('payOldestWaiting').textContent=oldest?TF.formatDateTime(oldest.submitted_at):'—';

    const cards=[];
    for(const row of rows){
      const order=orderMap.get(row.order_id)||{};
      const proof=await proofUrl(row.proof_storage_path);
      cards.push(`<article class="payment-review-card">
        <div class="payment-review-head">
          <div><strong>${TF.money(row.amount)}</strong><span class="pill warn">For Verification</span></div>
          <small>${TF.formatDateTime(row.submitted_at)}</small>
        </div>
        <div class="payment-review-order">
          <strong>${TF.esc(order.order_number||'Order')}</strong>
          <span>${TF.esc(order.customer_name||'—')} · ${TF.esc(order.phone||'')}</span>
        </div>
        <div class="payment-submission-grid">
          <div><span>Receiving account</span><strong>${TF.esc(row.cash_account_name||'Unknown')}</strong></div>
          <div><span>Payment date</span><strong>${TF.formatDate(row.payment_date)}</strong></div>
          <div><span>Reference</span><strong>${TF.esc(row.reference_number||'—')}</strong></div>
          <div><span>Remaining order balance</span><strong>${TF.money(order.remaining_balance||0)}</strong></div>
        </div>
        ${row.notes?`<p class="payment-submission-note">${TF.esc(row.notes)}</p>`:''}
        <div class="payment-review-actions">
          ${proof?`<a class="btn" target="_blank" rel="noopener" href="${TF.esc(proof)}">View Proof</a>`:'<span class="muted">Proof unavailable</span>'}
          <a class="btn" href="./orderpage.html?open=${encodeURIComponent(row.order_id)}&focus=payment">Open Order</a>
          <button class="btn danger" type="button" data-payment-review="reject" data-id="${row.payment_id}">Reject</button>
          <button class="btn primary" type="button" data-payment-review="confirm" data-id="${row.payment_id}">Confirm Payment</button>
        </div>
      </article>`);
    }
    TF.$('paymentVerificationList').innerHTML=cards.join('')||'<div class="empty">No payments are waiting for verification.</div>';
  }

  async function review(button){
    const id=button.dataset.id;
    const decision=button.dataset.paymentReview;
    let reason=null;
    if(decision==='reject'){
      reason=prompt('Why is this payment being rejected?');
      if(reason===null) return;
      if(!reason.trim()){TF.toast('Rejection reason is required',true);return;}
    }else if(!confirm('Confirm this payment is visible in the selected receiving account?')) return;

    TF.setLoading(button,true,decision==='confirm'?'Confirming…':'Rejecting…');
    try{
      const result=await TF.state.supa.rpc('review_submitted_payment_v16',{
        p_payment_id:id,
        p_decision:decision,
        p_rejection_reason:reason
      });
      if(result.error) throw result.error;
      TF.toast(decision==='confirm'?'Payment verified':'Payment rejected');
      await load();
    }finally{TF.setLoading(button,false);}
  }

  async function load(){
    const result=await TF.state.supa.from('v_payment_verification_queue_v16').select('*').eq('status','submitted').order('submitted_at',{ascending:true});
    if(result.error) throw result.error;
    payments=result.data||[];
    orderMap=await loadOrders([...new Set(payments.map(p=>p.order_id).filter(Boolean))]);
    refreshFilters();
    await render();
  }

  function bind(){
    TF.$('paymentAccountFilter').addEventListener('change',()=>render().catch(e=>TF.fail(e,'Payment view failed')));
    TF.$('paymentSearch').addEventListener('input',()=>render().catch(e=>TF.fail(e,'Payment view failed')));
    TF.$('paymentSort').addEventListener('change',()=>render().catch(e=>TF.fail(e,'Payment view failed')));
    TF.$('paymentClear').addEventListener('click',()=>{
      TF.$('paymentAccountFilter').value='all';TF.$('paymentSearch').value='';TF.$('paymentSort').value='oldest';
      render().catch(e=>TF.fail(e,'Payment view failed'));
    });
    TF.$('paymentVerificationList').addEventListener('click',event=>{
      const button=event.target.closest('[data-payment-review]');
      if(button) review(button).catch(e=>TF.fail(e,'Payment review failed'));
    });
    window.addEventListener('twofly:refresh',()=>load().catch(e=>TF.fail(e,'Payment refresh failed')));
    setInterval(()=>{if(!document.hidden)load().catch(e=>console.warn('Payment auto-refresh failed',e));},45000);
  }

  TF.ready.then(async()=>{bind();await load();}).catch(e=>TF.fail(e,'Payment Verification failed'));
})();