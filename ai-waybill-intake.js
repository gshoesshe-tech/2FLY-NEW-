(() => {
'use strict';
const TF=window.TwoFly,$=TF.$,esc=TF.esc;
let rows=[],accounts=[],busy=false,seq=0,worker=null;
const rpc=async(name,args={})=>{const r=await TF.state.supa.rpc(name,args);if(r.error)throw r.error;return r.data;};
const valid=v=>/^\d{19}$/.test(String(v||'').trim());
const norm=v=>String(v||'').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
function extract(text){const vals=new Set();for(const line of String(text||'').split(/\r?\n/)){const s=line.trim();if(/^[\d -]+$/.test(s)){const v=s.replace(/[ -]/g,'');if(valid(v))vals.add(v);}}return [...vals];}
function recipient(text){const lines=String(text||'').split(/\r?\n/).map(x=>x.trim()).filter(Boolean);return lines.find(s=>/^[\p{L}][\p{L} .'-]{2,100}$/u.test(s)&&s.split(/\s+/).length>=2&&!/^(please|view|service|courier|during|doorstep)\b/i.test(s))||'';}
function makeRow(file){return {id:++seq,file,url:file?URL.createObjectURL(file):'',name:'',booking:'',destination:'',candidates:[],choice:'',selected:false,state:'review',message:'Review recipient and booking number.'};}
function eligible(c,r){if(!c)return false;if(c.jt_order_number===r.booking&&c.parcel_status!=='needs_waybill')return true;return c.payment_ready&&!c.on_hold&&(!c.current_ops||c.listed)&&['confirmed','ready_to_pack','packing','ready_to_ship'].includes(c.status)&&(!c.shipment_id||c.parcel_status==='needs_waybill')&&(!c.jt_order_number||c.jt_order_number===r.booking);}
function choiceKey(c){return c.order_id+'|'+(c.shipment_id||'');}
function chosen(r){return r.candidates.find(c=>choiceKey(c)===r.choice);}
function ready(r){return r.state!=='saved'&&r.state!=='saving'&&valid(r.booking)&&eligible(chosen(r),r);}
function duplicates(r){return rows.some(x=>x!==r&&valid(x.booking)&&x.booking===r.booking);}
function counts(){const open=rows.filter(r=>r.state!=='saved');$('wiTotal').textContent=rows.length;$('wiReady').textContent=open.filter(r=>ready(r)&&!duplicates(r)).length;$('wiReview').textContent=open.filter(r=>!ready(r)||duplicates(r)).length;$('wiDone').textContent=rows.length-open.length;}
function reason(c,r){if(c.jt_order_number===r.booking&&c.parcel_status!=='needs_waybill')return 'already booked';if(c.on_hold)return 'on hold';if(!c.payment_ready)return 'payment not verified';if(c.current_ops&&!c.listed)return 'notebook step required';if(!eligible(c,r))return 'not eligible for new booking';return 'eligible';}
function render(){
 counts();$('wiRows').innerHTML=rows.map(r=>'<article class="card" style="margin-bottom:12px"><div class="card-body" data-wi-row="'+r.id+'"><div style="display:flex;gap:12px;align-items:start;flex-wrap:wrap">'+(r.url?'<a href="'+esc(r.url)+'" target="_blank" rel="noopener"><img src="'+esc(r.url)+'" alt="Waybill screenshot" style="width:180px;max-width:100%;border-radius:8px"></a>':'')+'<div style="flex:1;min-width:230px"><strong>'+esc(r.file?.name||'Manual booking')+'</strong><p class="muted">'+esc(r.message)+(duplicates(r)?' · Duplicate in this batch; remove one before saving.':'')+'</p><div class="form-grid cols-2"><label>Recipient / order number<input data-field="name" value="'+esc(r.name)+'" '+(r.state==='saved'?'disabled':'')+'></label><label>Exact booking barcode<input data-field="booking" inputmode="numeric" value="'+esc(r.booking)+'" '+(r.state==='saved'?'disabled':'')+'></label></div><p class="muted">Destination: '+esc(r.destination||'Check original screenshot')+'</p>'+
 (r.state==='saved'?'<p class="notice ok">Saved successfully. Pickup and tracking remain separate.</p>':'<button class="btn" data-act="search">Find matching orders</button> <button class="btn" data-act="remove">Remove</button><label>Choose correct order / parcel<select data-field="choice"><option value="">Select after reviewing screenshot</option>'+r.candidates.map(c=>'<option value="'+esc(choiceKey(c))+'" '+(r.choice===choiceKey(c)?'selected':'')+'>'+esc(c.order_number+' · '+c.customer_name+' · '+c.order_date+' · '+(c.parcel_number?'Parcel '+c.parcel_number:'New parcel')+' · '+reason(c,r))+'</option>').join('')+'</select></label>'+
 (chosen(r)?'<p class="muted">'+esc(chosen(r).address||'No address recorded')+' · '+esc(chosen(r).status)+'</p>':'')+'<label style="display:flex;align-items:center;gap:8px"><input style="width:auto" type="checkbox" data-field="selected" '+(r.selected?'checked':'')+' '+(ready(r)&&!duplicates(r)?'':'disabled')+'>Include in confirmation</label><button class="btn primary" data-act="confirm" '+(ready(r)&&!duplicates(r)?'':'disabled')+'>Confirm This Waybill</button>')+'</div></div></div></article>').join('')||'<p>No screenshots read yet.</p>';
 for(const el of document.querySelectorAll('#wiRows button,#wiRows input,#wiRows select'))if(busy)el.disabled=true;
}
async function search(r){
 r.selected=false;r.choice='';r.candidates=[];
 if(!r.name.trim()&&!valid(r.booking)){r.message='Enter a recipient or valid booking number.';return;}
 const list=await rpc('ai_waybill_search_v1',{p_name:r.name.trim(),p_booking:valid(r.booking)?r.booking:''});
 r.candidates=list||[];
 const byRef=r.candidates.filter(c=>c.jt_order_number===r.booking&&valid(r.booking));
 const exact=r.candidates.filter(c=>c.exact_name);
 const match=byRef.length===1?byRef[0]:byRef.length===0&&exact.length===1&&r.candidates.length<51?exact[0]:null;
 if(match&&eligible(match,r)){r.choice=choiceKey(match);r.message='Suggested match. Check the recipient, address, date and parcel before confirming.';}
 else r.message=r.candidates.length?'Review available orders. Multiple or blocked matches require manual selection.':'No matching order found. Correct the name or search by order number.';
}
async function loadWorker(){
 if(worker)return worker;
 if(!window.Tesseract){await new Promise((resolve,reject)=>{const s=document.createElement('script');s.src='https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/tesseract.min.js';s.onload=resolve;s.onerror=()=>reject(Error('OCR library unavailable. Use manual entry.'));document.head.append(s);});}
 worker=await window.Tesseract.createWorker('eng');return worker;
}
async function crop(bitmap,x,y,w,h){
 const c=document.createElement('canvas'),scale=Math.min(3,Math.max(1,1200/(bitmap.width*w)));
 c.width=Math.ceil(bitmap.width*w*scale);c.height=Math.ceil(bitmap.height*h*scale);
 c.getContext('2d').drawImage(bitmap,bitmap.width*x,bitmap.height*y,bitmap.width*w,bitmap.height*h,0,0,c.width,c.height);return c;
}
async function read(r){
 let bm;try{
 bm=await createImageBitmap(r.file);
 if(bm.width*bm.height>40000000)throw Error('Image too large; use a smaller screenshot');
 let codes=[];
 if('BarcodeDetector' in window){try{const detector=new BarcodeDetector({formats:['code_128','code_39','itf']});codes=[...new Set((await detector.detect(bm)).map(b=>b.rawValue).filter(valid))];}catch{}}
 const w=await loadWorker();
 const full=(await w.recognize(bm)).data.text;
 const cropRef=await crop(bm,.18,.18,.65,.40);
 const cropName=await crop(bm,.55,0,.45,.23);
 const nameText=(await w.recognize(cropName)).data.text;
 const values=[...new Set([...extract(full),...extract((await w.recognize(cropRef)).data.text)])];
 const union=[...new Set([...codes,...values])];
 r.booking=union.length===1?union[0]:'';
 const lines=nameText.split(/\r?\n/).map(v=>v.trim()).filter(Boolean);
 r.name=recipient(nameText);
 r.destination=lines.find(v=>v!==r.name&&/^[\p{L} .'-]{3,80}$/u.test(v))||'';
 if(!r.booking)r.message=union.length?'Conflicting barcode/OCR values; enter exact printed number.':'Booking unreadable; enter exact printed number.';
 await search(r);
 if(!r.booking)r.message+=' Check booking barcode manually.';
 }catch(e){r.message='Image read incomplete: '+(e.message||e)+'. Enter details manually.';}finally{bm?.close?.();}
}
async function run(fn){if(busy)return;busy=true;for(const id of ['wiRead','wiManual','wiBatch','wiFiles','wiAccount','wiAttest'])$(id).disabled=true;render();try{await fn();}catch(e){TF.fail(e,'AI Waybill Intake');}finally{busy=false;for(const id of ['wiRead','wiManual','wiBatch','wiFiles','wiAccount','wiAttest'])$(id).disabled=false;render();}}
async function confirmRows(list){
 const account=$('wiAccount').value;
 if(!accounts.some(a=>a.id===account&&a.active))throw Error('Select the actual J&T booking account.');
 if(!$('wiAttest').checked)throw Error('Confirm physical packing and actual waybill creation first.');
 if(!list.length)throw Error('Select reviewed waybills first.');
 if(list.some(r=>!ready(r)||duplicates(r)))throw Error('Resolve invalid or duplicate booking rows before confirmation.');
 if(!confirm('Confirm '+list.length+' reviewed waybill(s) for '+accounts.find(a=>a.id===account).label+'? Pickup will not be confirmed.'))return;
 for(const r of list){const c=chosen(r);r.state='saving';r.message='Saving…';render();try{
 const result=await rpc('ai_waybill_confirm_v1',{p_order_id:c.order_id,p_shipment_id:c.shipment_id,p_account:account,p_booking:r.booking,p_attest:true});
 r.state='saved';r.selected=false;r.message=result.already_recorded?'Already recorded — no packing steps repeated.':'Waybill saved — awaiting pickup.';
 }catch(e){r.state='review';r.selected=false;r.message='Not saved: '+(e.message||e);}}
 $('wiAttest').checked=false;$('wiProgress').textContent='Confirmation complete. Review any failed rows.';
}
TF.ready.then(async()=>{
 accounts=await rpc('shipment_followup_accounts_v1')||[];
 $('wiAccount').innerHTML='<option value="">Select actual booking account</option>'+accounts.filter(a=>a.active).map(a=>'<option value="'+esc(a.id)+'">'+esc(a.label)+'</option>').join('');
 $('wiAccount').onchange=()=>{$('wiAttest').checked=false;rows.forEach(r=>r.selected=false);render();};
 $('wiRead').onclick=()=>run(async()=>{const files=[...$('wiFiles').files];if(!files.length)throw Error('Select screenshots first.');if(files.length+rows.filter(r=>r.state!=='saved').length>50)throw Error('Maximum 50 unsaved screenshots per batch.');for(const f of files){if(!f.type.startsWith('image/')||f.size>15*1024*1024)throw Error('Use image files under 15 MB each.');}
 $('wiAttest').checked=false;
 for(let i=0;i<files.length;i++){const r=makeRow(files[i]);rows.push(r);$('wiProgress').textContent='Reading '+(i+1)+' / '+files.length;await read(r);render();}
 $('wiProgress').textContent='Reading complete. Review each match.';$('wiFiles').value='';
 });
 $('wiManual').onclick=()=>{if(rows.filter(r=>r.state!=='saved').length>=50)return TF.toast('Maximum 50 unsaved rows',true);rows.push(makeRow());$('wiAttest').checked=false;render();};
 $('wiRows').addEventListener('input',e=>{const r=rows.find(x=>x.id===Number(e.target.closest('[data-wi-row]')?.dataset.wiRow));if(!r||busy)return;const f=e.target.dataset.field;if(f==='name'||f==='booking'){r[f]=e.target.value;r.choice='';r.selected=false;r.candidates=[];r.message='Search again after editing.';$('wiAttest').checked=false;const root=e.target.closest('[data-wi-row]');root.querySelector('[data-field=choice]').innerHTML='<option value="">Search again</option>';root.querySelector('[data-field=selected]').checked=false;root.querySelector('[data-field=selected]').disabled=true;root.querySelector('[data-act=confirm]').disabled=true;counts();}});
 $('wiRows').addEventListener('change',e=>{const r=rows.find(x=>x.id===Number(e.target.closest('[data-wi-row]')?.dataset.wiRow));if(!r||busy)return;if(e.target.dataset.field==='choice'){r.choice=e.target.value;r.selected=false;$('wiAttest').checked=false;render();}if(e.target.dataset.field==='selected'){r.selected=e.target.checked;}});
 $('wiRows').addEventListener('click',e=>{const b=e.target.closest('[data-act]');const r=rows.find(x=>x.id===Number(b?.closest('[data-wi-row]')?.dataset.wiRow));if(!b||!r||busy)return;const a=b.dataset.act;if(a==='remove'){if(r.url)URL.revokeObjectURL(r.url);rows=rows.filter(x=>x!==r);$('wiAttest').checked=false;render();}if(a==='search')run(()=>search(r));if(a==='confirm')run(()=>confirmRows([r]));});
 $('wiBatch').onclick=()=>run(()=>confirmRows(rows.filter(r=>r.selected)));
 window.addEventListener('pagehide',()=>{for(const r of rows)if(r.url)URL.revokeObjectURL(r.url);worker?.terminate();});
 render();
}).catch(e=>TF.fail(e,'AI Waybill Intake unavailable'));
})();