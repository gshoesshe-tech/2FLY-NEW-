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
 (r.state==='saved'?'<p class="notice ok">Saved successfully. Pickup and tracking remain separate.</p>':'<button class="btn" data-act="search">Find matching orders</button> '+(r.file?'<button class="btn" data-act="retry">Retry Image Read</button> ':'')+'<button class="btn" data-act="remove">Remove</button><label>Choose correct order / parcel<select data-field="choice"><option value="">Select after reviewing screenshot</option>'+r.candidates.map(c=>'<option value="'+esc(choiceKey(c))+'" '+(r.choice===choiceKey(c)?'selected':'')+'>'+esc(c.order_number+' · '+c.customer_name+' · '+c.order_date+' · '+(c.parcel_number?'Parcel '+c.parcel_number:'New parcel')+' · '+reason(c,r))+'</option>').join('')+'</select></label>'+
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
// ImageBitmap is for browser drawing, not a supported Tesseract image input.
// Normalize every full image and crop to a PNG Blob before OCR.
async function crop(bitmap,x,y,w,h){
 const c=document.createElement('canvas'),width=bitmap.width||bitmap.naturalWidth,height=bitmap.height||bitmap.naturalHeight;
 const scale=Math.min(3,Math.max(1,1600/(width*w)),2400/Math.max(width*w,height*h));
 c.width=Math.max(1,Math.ceil(width*w*scale));c.height=Math.max(1,Math.ceil(height*h*scale));
 const ctx=c.getContext('2d');if(!ctx)throw Error('Canvas unavailable');
 ctx.fillStyle='#fff';ctx.fillRect(0,0,c.width,c.height);
 ctx.drawImage(bitmap,width*x,height*y,width*w,height*h,0,0,c.width,c.height);
 return await new Promise((resolve,reject)=>c.toBlob(b=>b?resolve(b):reject(Error('Image conversion failed')),'image/png'));
}
async function decodeImage(file){
 if(typeof createImageBitmap==='function'){try{return await createImageBitmap(file);}catch{}}
 const url=URL.createObjectURL(file);
 try{return await new Promise((resolve,reject)=>{const img=new Image();img.onload=()=>resolve(img);img.onerror=()=>reject(Error('Image cannot be opened'));img.src=url;});}finally{URL.revokeObjectURL(url);}
}
async function read(r){
 let bm;const issues=[];let codes=[],values=[],nameText='',full='';
 try{
 bm=await decodeImage(r.file);
 if((bm.width||bm.naturalWidth)*(bm.height||bm.naturalHeight)>40000000)throw Error('Image too large; use a smaller screenshot');
 if('BarcodeDetector' in window){try{
  const formats=await BarcodeDetector.getSupportedFormats();
  const allowed=['code_128','code_39','itf'].filter(x=>formats.includes(x));
  if(allowed.length){const detector=new BarcodeDetector({formats:allowed});codes=[...new Set((await detector.detect(bm)).map(b=>b.rawValue).filter(valid))];}
 }catch{}}
 // A successful barcode scan survives even if the OCR worker fails.
 if(codes.length===1)r.booking=codes[0];
 const recognize=async(blob,psm)=>{
  const w=await loadWorker();
  await w.setParameters({tessedit_pageseg_mode:String(psm)});
  return (await w.recognize(blob))?.data?.text||'';
 };
 const attempt=async(label,fn)=>{try{return await fn();}catch(e){issues.push(label+': '+(e.message||e));return '';}};
 nameText=await attempt('Recipient',async()=>recognize(await crop(bm,.55,0,.45,.23),6));
 const lines=nameText.split(/\r?\n/).map(v=>v.trim()).filter(Boolean);
 const detectedName=recipient(nameText);
 if(detectedName)r.name=detectedName;
 r.destination=lines.find(v=>v!==detectedName&&/^[\p{L} .'-]{3,80}$/u.test(v))||r.destination;
 // Read only the printed barcode area first; full image is a fallback.
 const refText=await attempt('Booking number',async()=>recognize(await crop(bm,.18,.39,.65,.21),11));
 values=extract(refText);
 if(!codes.length&&!values.length){
  full=await attempt('Full image',async()=>recognize(await crop(bm,0,0,1,1),11));
  values=extract(full);
 }
 const union=[...new Set([...codes,...values])];
 if(union.length===1)r.booking=union[0];
 else if(union.length>1){r.booking='';issues.push('Conflicting barcode readings; enter the exact printed number');}
 if(!r.booking)issues.push('Booking number unreadable');
 if(!r.name)issues.push('Recipient unreadable');
 try{await search(r);}catch(e){issues.push('Order search: '+(e.message||e));}
 if(issues.length)r.message+=' · '+issues.join(' · ');
 }catch(e){r.message='Image read incomplete: '+(e.message||e)+'. Enter details manually or retry.';}
 finally{bm?.close?.();}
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
 $('wiRows').addEventListener('click',e=>{const b=e.target.closest('[data-act]');const r=rows.find(x=>x.id===Number(b?.closest('[data-wi-row]')?.dataset.wiRow));if(!b||!r||busy)return;const a=b.dataset.act;if(a==='remove'){if(r.url)URL.revokeObjectURL(r.url);rows=rows.filter(x=>x!==r);$('wiAttest').checked=false;render();}if(a==='search')run(()=>search(r));if(a==='retry')run(async()=>{r.name='';r.booking='';r.destination='';r.choice='';r.selected=false;r.candidates=[];$('wiAttest').checked=false;await read(r);});if(a==='confirm')run(()=>confirmRows([r]));});
 $('wiBatch').onclick=()=>run(()=>confirmRows(rows.filter(r=>r.selected)));
 window.addEventListener('pagehide',()=>{for(const r of rows)if(r.url)URL.revokeObjectURL(r.url);worker?.terminate();});
 render();
}).catch(e=>TF.fail(e,'AI Waybill Intake unavailable'));
})();