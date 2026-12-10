(() => {
  'use strict';
  const TF=window.TwoFly;
  const base='https://twofly-dispatch-photos.gshoeswho.workers.dev';
  const labels={packed:'Packed',waybill:'Waybill attached',shipped:'Handed to courier',pending:'Missing items',followup:'Follow-up shipped',resolved:'Resolved'};
  const stages={original:'Parcel proof',parcel:'Parcel proof',waybill:'Waybill proof',additional:'Additional proof',followup:'Follow-up proof'};
  let orderId=null,generation=0,urls=[],timer,observer,section,content,message,busy=false;
  async function request(path,options={}) {
    const result=await TF.state.supa.auth.getSession();
    if(result.error||!result.data.session)throw new Error('Sign in to Numbers again.');
    const response=await fetch(base+'/integrated/bridge'+path,{...options,
      headers:{Authorization:'Bearer '+result.data.session.access_token,...options.headers}});
    if(!response.ok){const d=await response.json().catch(()=>({}));throw new Error(d.error||'Dispatch is unavailable. Try again.');}
    return response;
  }
  function release(){observer?.disconnect();urls.forEach(URL.revokeObjectURL);urls=[];}
  function close(){generation++;orderId=null;clearInterval(timer);release();content?.replaceChildren();}
  function ensureSection(){
    if(section)return;
    section=document.createElement('section');section.className='dialog-section dispatch-proof-section';
    section.innerHTML='<div class="dialog-section-head"><div><h4>Dispatch photos &amp; shipment updates</h4><p class="muted">Proof uploaded by the shop and shipment team.</p></div><button type="button" class="btn" data-proof-refresh>Refresh photos</button></div><p role="status" data-proof-message></p><div data-proof-content></div>';
    const items=TF.$('detailItems')?.closest('section');
    if(items)items.after(section);else TF.$('orderDialog').querySelector('section').append(section);
    content=section.querySelector('[data-proof-content]');message=section.querySelector('[data-proof-message]');
    section.querySelector('[data-proof-refresh]').onclick=()=>load(true);
    TF.$('orderDialog').addEventListener('close',close);
  }
  async function load(force=false){
    if(!orderId||busy||!TF.$('orderDialog').open)return;
    const current=orderId,run=generation;busy=true;
    if(force)message.textContent='Loading Dispatch proof…';
    try{
      const response=await request('/proofs?order_id='+encodeURIComponent(current));
      const data=await response.json();
      if(run!==generation||current!==orderId)return;
      const signature=JSON.stringify(data.records);
      message.textContent='';
      if(!force&&content.dataset.signature===signature)return;
      release();content.dataset.signature=signature;
      if(!data.records.length){content.innerHTML='<div class="empty">No linked shipment photos yet. Select this order in Dispatch to upload proof.</div>';return;}
      content.innerHTML=data.records.map(r=>`<article class="dispatch-proof-record">
        <div class="dispatch-proof-title"><strong>${r.kind==='missing'?'Orders with missing items':'Shipment'} · ${TF.esc(labels[r.status]||r.status)}</strong><span>${TF.esc(r.tracking||'Tracking not added yet')}</span></div>
        ${r.missing?`<p>${TF.esc(r.missing)}</p>`:''}
        <div class="dispatch-proof-grid">${r.photos.map(p=>`<figure><a data-proof-path="${TF.esc(p.path)}" target="_blank" rel="noopener"><span>Loading photo…</span></a><figcaption>${TF.esc(r.kind==='missing'&&p.stage==='original'?'Missing-item proof':stages[p.stage]||'Proof')}<br>${TF.esc(p.staff||'')} · ${TF.esc(TF.formatDateTime(p.at||r.created_at))}</figcaption></figure>`).join('')}</div>
        <details><summary>Shipment activity</summary>${r.history.slice().reverse().map(h=>`<p><strong>${TF.esc(h.action)}</strong><br><small>${TF.esc(h.staff)} · ${TF.esc(TF.formatDateTime(h.at))}</small>${h.notes?'<br>'+TF.esc(h.notes):''}</p>`).join('')}</details>
      </article>`).join('');
      const queue=[];let active=0;
      const next=()=>{while(active<3&&queue.length&&run===generation){const link=queue.shift();active++;loadPhoto(link,run).finally(()=>{active--;next();});}};
      observer=new IntersectionObserver(entries=>entries.forEach(entry=>{if(entry.isIntersecting){observer?.unobserve(entry.target);queue.push(entry.target);next();}}),{root:TF.$('orderDialog'),rootMargin:'180px'});
      content.querySelectorAll('[data-proof-path]').forEach(el=>observer.observe(el));
    }catch(e){if(run===generation)message.textContent=e.message;}
    finally{busy=false;if(run!==generation&&orderId&&TF.$('orderDialog').open)load(true);}
  }
  async function loadPhoto(link,run){
    try{
      const response=await request('/photo?path='+encodeURIComponent(link.dataset.proofPath));
      const blob=await response.blob();
      if(run!==generation||!link.isConnected)return;
      const url=URL.createObjectURL(blob);urls.push(url);link.href=url;
      const img=document.createElement('img');img.src=url;img.alt='Shipment proof — open full photo';link.replaceChildren(img);
    }catch(e){if(run===generation&&link.isConnected){link.removeAttribute('href');link.textContent=e.message;}}
  }
  window.NumbersDispatch={show(id){
    ensureSection();generation++;release();orderId=id;content.replaceChildren();delete content.dataset.signature;
    message.textContent='Loading Dispatch proof…';load(true);clearInterval(timer);
    timer=setInterval(()=>{if(document.visibilityState==='visible')load();},20000);
  }};
  TF.ready.then(async()=>{
    if(!TF.state.session)return;
    const holder=document.querySelector('.top-actions');if(!holder)return;
    const dispatchLink=document.createElement('a');dispatchLink.className='btn';dispatchLink.href='https://2flydispatch.netlify.app';dispatchLink.target='_blank';dispatchLink.rel='noopener';dispatchLink.textContent='Open Dispatch';holder.append(dispatchLink);
    const button=document.createElement('button');button.type='button';button.className='btn';button.textContent='Dispatch connection';
    if(TF.isManagement())holder.append(button);
    async function check(){
      try{const result=await (await request('/status')).json();button.textContent=result.connected?'Dispatch connected':'Connect Dispatch';button.dataset.connected=String(result.connected);}
      catch{button.textContent='Check Dispatch connection';button.dataset.connected='false';}
    }
    button.onclick=async()=>{
      button.disabled=true;
      try{
        await request('/connect',{method:'POST'});
        button.textContent='Dispatch connected';button.dataset.connected='true';
        TF.toast('Dispatch can now search Numbers orders.');
      }catch(e){TF.fail(e,'Dispatch connection');}
      finally{button.disabled=false;}
    };
    if(TF.can('edit_orders') || TF.isManagement()){
      const details=document.createElement('details'), summary=document.createElement('summary'),list=document.createElement('div');
      summary.className='btn';summary.textContent='Packed proof';details.append(summary,list);holder.append(details);
      let loading=false,previous=null;
      async function refresh(){
        if(loading||document.hidden)return;loading=true;
        try{
          const rows=new Map();let offset=0,more;
          do{const d=await (await request('/packed-alerts?offset='+offset)).json();
            for(const o of d.orders)rows.set(o.id,o);offset+=50;more=d.more;
          }while(more);
          summary.textContent='Packed proof · '+rows.size;
          if(previous && [...rows.keys()].some(id=>!previous.has(id)))TF.toast('New packed parcel proof — open Packed proof to review.');
          previous=new Set(rows.keys());list.replaceChildren();
          if(!rows.size)list.textContent='No packed orders waiting for review.';
          for(const o of rows.values()){const item=document.createElement('p'),a=document.createElement('a');a.href='./orderpage.html?open='+encodeURIComponent(o.id);a.textContent=o.order_number+' · '+o.customer_name+' — View proof';item.append(a);list.append(item);}
        }catch{summary.textContent='Packed proof · unavailable';}finally{loading=false;}
      }
      refresh();setInterval(refresh,60000);document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
    }
    if(TF.isManagement())await check();
  }).catch(()=>{});
})();
