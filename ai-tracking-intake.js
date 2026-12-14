(() => {
'use strict';
const TF=window.TwoFly,$=TF.$,esc=TF.esc;
let rows=[],accounts=[],busy=false,seq=0,worker=null;
const rpc=async(name,args={})=>{const r=await TF.state.supa.rpc(name,args);if(r.error)throw r.error;return r.data;};
const norm=v=>String(v||'').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
const valid=v=>/^JT\d{12,16}$/.test(String(v||'').trim().toUpperCase());
function awbs(text){
 const found=new Set();
 for(const m of String(text||'').matchAll(/(?:^|[^A-Z0-9])(JT[ \t]*\d{12,16})(?![A-Z0-9])/gi)) {
  const a=m[1].replace(/[ \t]/g,'').toUpperCase();if(valid(a))found.add(a);
 }
 return [...found];
}
function courierStatus(text){
 const t=String(text||'');
 if(/\b(?:not delivered|undelivered|return(?:ed|ing)?(?: to sender)?|failed|cancelled|canceled|pending|awaiting pickup|to pick up|pickup failed)\b/i.test(t))return '';
 if(/\bdelivered\b/i.test(t))return 'delivered';
 if(/\bin\s*transit\b/i.test(t))return 'in_transit';
 return '';
}
// The name crop contains dark recipient text only; keep wrapped surnames even
// when the first line already has several words (e.g. "Jethrode E.").
function nameFromRight(text){
 const lines=String(text||'').split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
 const names=[];
 for(const line of lines){
  if(/\b(?:in\s*transit|delivered|AWB|review|goods|item name|estimated|pickup|sender|receiver|return|failed|cancelled)\b/i.test(line)||/\d/.test(line))continue;
  if(!/^[\p{L}][\p{L} .'-]{1,100}$/u.test(line))continue;
  if(/^[A-Z]+(?:-[A-Z]+)+$/.test(line))break;
  names.push(line);
  if(names.length===3)break;
 }
 return names.join(' ');
}
function extractAnchors(data){
 const out=[];
 for(const b of data?.blocks||[])for(const p of b.paragraphs||[])for(const l of p.lines||[]){
  for(const a of awbs(l.text))if(l.bbox&&Number.isFinite(l.bbox.y0))out.push({awb:a,y:l.bbox.y0,h:l.bbox.y1-l.bbox.y0});
 }
 return out.sort((a,b)=>a.y-b.y).filter((a,i,all)=>!i||a.awb!==all[i-1].awb||Math.abs(a.y-all[i-1].y)>30);
}
function textSegments(text){
 const result=[];let cur=null;
 for(const line of String(text||'').split(/\r?\n/)){
  const hits=awbs(line);
  if(hits.length){for(const a of hits){cur={awb:a,text:line};result.push(cur);}}
  else if(cur)cur.text+='\n'+line;
 }
 return result;
}
function rowFor(file,awb=''){return {id:++seq,file,url:file?URL.createObjectURL(file):'',awb,name:'',status:'',destination:'',candidates:[],choice:'',state:'review',selected:false,message:'Check recipient, AWB and actual courier status.'};}
function key(c){return c.order_id+'|'+(c.shipment_id||'');}
function chosen(r){return r.candidates.find(c=>key(c)===r.choice);}
function same(c,r){return !!c&&valid(r.awb)&&String(c.tracking||'').trim().toUpperCase()===r.awb.trim().toUpperCase();}
function already(c,r){return same(c,r)&&['shipped','delivered'].includes(c.parcel_status||c.status);}
function eligible(c,r){
 if(!c||already(c,r)||!c.payment_ready||c.on_hold||!['in_transit','delivered'].includes(r.status)||!valid(r.awb))return false;
 if(c.tracking&&!same(c,r))return false;
 if(['shipped','delivered'].includes(c.status))return c.shipment_id?['shipped','delivered'].includes(c.parcel_status):c.legacy;
 if(!['confirmed','ready_to_pack','packing','ready_to_ship','payment_review','draft','waiting_stock'].includes(c.status))return false;
 return !c.shipment_id||['needs_waybill','awaiting_pickup','awaiting_tracking','shipped','delivered'].includes(c.parcel_status);
}
function duplicate(r){return valid(r.awb)&&rows.some(x=>x.id<r.id&&x.awb.trim().toUpperCase()===r.awb.trim().toUpperCase());}
function conflict(r){const c=chosen(r);return !!c&&rows.some(x=>x!==r&&x.state!=='saved'&&!duplicate(x)&&valid(x.awb)&&x.awb.trim().toUpperCase()!==r.awb.trim().toUpperCase()&&chosen(x)&&key(chosen(x))===key(c)&&!already(chosen(x),x));}
function classify(r){
 if(r.state==='saved')return r.outcome==='existing'?'existing':'saved';
 if(r.state==='saving')return 'saving';
 if(duplicate(r))return 'duplicate';
 const c=chosen(r),refs=r.candidates.filter(x=>same(x,r));
 if(refs.length&&(refs.length!==1||!same(c,r)))return 'review';
 if(already(c,r))return 'existing';
 return eligible(c,r)&&!conflict(r)&&!r.failed?'ready':'review';
}
function ready(r){return classify(r)==='ready';}
const labels={ready:'Ready to update',existing:'Tracking already recorded',duplicate:'Duplicate AWB — skipped',review:'Needs review',saving:'Saving…',saved:'Updated successfully'};
function reason(c,r){if(already(c,r))return 'already recorded';if(c.tracking&&!same(c,r))return 'different tracking';if(c.on_hold)return 'on hold';if(!c.payment_ready)return 'payment not verified';if(!eligible(c,r))return 'review required';return 'eligible';}
function tally(){const t={ready:0,existing:0,duplicate:0,review:0,saving:0,saved:0};for(const r of rows)t[classify(r)]++;return t;}
function counts(){
 const t=tally();for(const [id,n] of [['tiTotal',rows.length],['tiReady',t.ready],['tiExisting',t.existing],['tiDuplicates',t.duplicate],['tiReview',t.review],['tiDone',t.saved]])$(id).textContent=n;
 for(const r of rows)if(!ready(r))r.selected=false;
 const count=rows.filter(r=>r.selected).length;$('tiConfirm').textContent='Confirm '+count+' Selected';$('tiConfirm').disabled=busy||!count;$('tiAll').disabled=busy||!t.ready;$('tiNone').disabled=busy||!count;
}
function summary(prefix){const t=tally();return prefix+' '+t.saved+' updated · '+t.existing+' already recorded · '+t.duplicate+' duplicates · '+t.review+' need review · '+t.ready+' ready.';}
function render(){
 counts();$('tiRows').innerHTML=rows.map(r=>{
 const k=classify(r),c=chosen(r),saved=r.state==='saved',skip=['existing','duplicate'].includes(k);
 const note=k==='duplicate'?'This exact AWB appeared earlier in the batch.':k==='existing'?'Exact tracking already recorded. No shipment update required.':conflict(r)?'Two different AWBs point to the same parcel. Choose the correct parcel for each.':r.message;
 return '<article class="card" style="margin-bottom:12px"><div class="card-body" data-ti-row="'+r.id+'"><div style="display:flex;gap:12px;align-items:start;flex-wrap:wrap">'+(r.url?'<a href="'+esc(r.url)+'" target="_blank" rel="noopener"><img src="'+esc(r.url)+'" alt="J&T screenshot" style="width:150px;max-width:100%;border-radius:8px"></a>':'')+'<div style="flex:1;min-width:230px"><strong>'+esc(r.file?.name||'Manual tracking')+'</strong><div class="notice '+(['ready','existing','saved'].includes(k)?'ok':'warn')+'" style="margin:8px 0"><strong>'+esc(labels[k])+'</strong><p>'+esc(note)+'</p></div><div class="form-grid cols-2"><label>Recipient / order number<input data-field="name" value="'+esc(r.name)+'" '+(saved?'disabled':'')+'></label><label>Exact AWB<input data-field="awb" value="'+esc(r.awb)+'" '+(saved?'disabled':'')+'></label><label>Actual courier status<select data-field="status" '+(saved?'disabled':'')+'><option value="">Unknown / review</option><option value="in_transit" '+(r.status==='in_transit'?'selected':'')+'>In Transit</option><option value="delivered" '+(r.status==='delivered'?'selected':'')+'>Delivered (record shipped only)</option></select></label><label>Destination read from image<input data-field="destination" value="'+esc(r.destination)+'" '+(saved?'disabled':'')+'></label></div>'+
 (saved?'<p class="muted">'+esc(c?.order_number||'')+' · Customer notification remains separate.</p>':'<div class="waybill-inline-actions"><button class="btn" data-act="search">Find matching orders</button><button class="btn" data-act="remove">Remove</button></div><label>Choose correct order / parcel<select data-field="choice"><option value="">Select after reviewing the screenshot</option>'+r.candidates.map(c=>'<option value="'+esc(key(c))+'" '+(r.choice===key(c)?'selected':'')+'>'+esc(c.order_number+' · '+c.customer_name+' · '+c.order_date+' · '+(c.parcel_number?'Parcel '+c.parcel_number:'Order record')+' · '+reason(c,r))+'</option>').join('')+'</select></label>'+
 (c?'<p class="muted">'+esc(c.address||'No address recorded')+' · '+esc(c.status)+' · '+esc(c.account_name||'Unknown account')+'</p>':'')+
 (skip?'':'<label style="display:flex;align-items:center;gap:8px"><input style="width:auto" type="checkbox" data-field="selected" '+(r.selected?'checked':'')+' '+(k==='ready'?'':'disabled')+'>Include in confirmation</label><button class="btn primary" data-act="confirm" '+(k==='ready'?'':'disabled')+'>Confirm This Tracking</button>'))+'</div></div></div></article>';
 }).join('')||'<p>No tracking screenshots read yet.</p>';
 for(const el of document.querySelectorAll('#tiRows button,#tiRows input,#tiRows select'))if(busy)el.disabled=true;
}
async function search(r){
 r.selected=false;r.choice='';r.candidates=[];r.failed=false;r.awb=r.awb.trim().toUpperCase();r.name=r.name.trim();
 if(!r.name&&!valid(r.awb)){r.message='Enter a recipient or valid AWB.';return;}
 r.candidates=await rpc('ai_tracking_search_v1',{p_name:r.name,p_awb:valid(r.awb)?r.awb:''})||[];
 const refs=r.candidates.filter(c=>same(c,r)),exact=r.candidates.filter(c=>c.exact_name);
 if(refs.length===1){
  const c=refs[0];
  if(r.name&&norm(r.name)!==norm(c.customer_name)&&norm(r.name)!==norm(c.order_number)){r.message='AWB exists but recipient differs. Review manually.';return;}
  r.choice=key(c);r.message=already(c,r)?'Exact AWB already recorded.':'Exact AWB found. Check courier status and parcel.';return;
 }
 if(!refs.length&&exact.length===1&&r.candidates.length<51&&eligible(exact[0],r)){
  r.choice=key(exact[0]);r.message='Suggested exact-name match. Verify destination, order date and parcel.';
 }else r.message=r.candidates.length?'Select the actual order and parcel after review.':'No matching order found. Correct recipient or search by order number.';
}
async function loadWorker(){
 if(worker)return worker;
 if(!window.Tesseract)await new Promise((resolve,reject)=>{const s=document.createElement('script');s.src='https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/tesseract.min.js';s.onload=resolve;s.onerror=()=>reject(Error('OCR library unavailable'));document.head.append(s);});
 worker=await window.Tesseract.createWorker('eng');return worker;
}
// LDPlayer captures sometimes show another window after a dark vertical toolbar.
// Limit all recognition to the primary (left) J&T list, not the neighboring window.
function panelRight(dark){
 let start=-1;
 const minRun=Math.max(3,Math.round(dark.length*.008));
 for(let x=Math.floor(dark.length*.55);x<dark.length;x++){
  if(dark[x]>=.72){if(start<0)start=x;if(x-start+1>=minRun)return start/dark.length;}
  else start=-1;
 }
 return 1;
}
function primaryPanel(img){
 const c=document.createElement('canvas'),iw=img.width||img.naturalWidth,ih=img.height||img.naturalHeight;
 c.width=Math.min(640,iw);c.height=Math.min(320,ih);
 const ctx=c.getContext('2d',{willReadFrequently:true});
 if(!ctx)return 1;
 ctx.drawImage(img,0,0,c.width,c.height);
 const d=ctx.getImageData(0,0,c.width,c.height).data, dark=[];
 for(let x=0;x<c.width;x++){let n=0;for(let y=0;y<c.height;y++){const j=(y*c.width+x)*4;if(Math.max(d[j],d[j+1],d[j+2])<105)n++;}dark.push(n/c.height);}
 return panelRight(dark);
}
async function crop(img,x,y,w,h,darkText=false){
 const c=document.createElement('canvas'),iw=img.width||img.naturalWidth,ih=img.height||img.naturalHeight;
 const scale=Math.min(3,Math.max(1,1600/(iw*w)),2600/Math.max(iw*w,ih*h));
 c.width=Math.max(1,Math.ceil(iw*w*scale));c.height=Math.max(1,Math.ceil(ih*h*scale));
 const ctx=c.getContext('2d',{willReadFrequently:darkText});if(!ctx)throw Error('Canvas unavailable');
 ctx.fillStyle='#fff';ctx.fillRect(0,0,c.width,c.height);ctx.drawImage(img,iw*x,ih*y,iw*w,ih*h,0,0,c.width,c.height);
 if(darkText){
  const frame=ctx.getImageData(0,0,c.width,c.height),d=frame.data;
  // Recipient is dark; the gray destination is deliberately excluded from this pass.
  for(let j=0;j<d.length;j+=4){const l=.299*d[j]+.587*d[j+1]+.114*d[j+2];const v=l<125?0:255;d[j]=d[j+1]=d[j+2]=v;}
  ctx.putImageData(frame,0,0);
 }
 const blob=await new Promise((resolve,reject)=>c.toBlob(b=>b?resolve(b):reject(Error('Image conversion failed')),'image/png'));
 return {blob,width:c.width,height:c.height};
}
function cardRegions(anchor,anchors,full,panel){
 const i=anchors.indexOf(anchor),next=anchors[i+1],prev=anchors[i-1];
 const gap=next?next.y-anchor.y:prev?anchor.y-prev.y:Math.min(full.height-anchor.y,full.width*.57);
 // The recipient starts below the AWB header, and can span two or three lines.
 const cap=next?next.y-anchor.h:full.height;
 const headerStart=Math.max(0,anchor.y-anchor.h*.8),headerEnd=Math.min(cap,anchor.y+anchor.h*2.0);
 const nameStart=Math.max(headerEnd,anchor.y+gap*.12),nameEnd=Math.min(cap,anchor.y+Math.max(anchor.h*8,gap*.51));
 const region=(x0,x1,y0,y1)=>({x:panel*x0,y:y0/full.height,w:panel*(x1-x0),h:Math.max(0,(y1-y0)/full.height)});
 return {status:region(.65,.98,headerStart,headerEnd),recipient:region(.60,.98,nameStart,nameEnd)};
}
async function decode(file){if(typeof createImageBitmap==='function'){try{return await createImageBitmap(file);}catch{}}
 const url=URL.createObjectURL(file);try{return await new Promise((resolve,reject)=>{const i=new Image();i.onload=()=>resolve(i);i.onerror=()=>reject(Error('Image cannot be opened'));i.src=url;});}finally{URL.revokeObjectURL(url);}}
async function recognize(blob,psm,blocks=false){const w=await loadWorker();await w.setParameters({tessedit_pageseg_mode:String(psm)});return (await w.recognize(blob,{}, {text:true,blocks})).data;}
async function readFile(file){
 let img;const added=[];
 try{
 img=await decode(file);if((img.width||img.naturalWidth)*(img.height||img.naturalHeight)>40000000)throw Error('Image too large');
 const panel=primaryPanel(img);
 const full=await crop(img,0,0,panel,1),d=await recognize(full.blob,11,true);
 const anchors=extractAnchors(d),hits=awbs(d.text);
 if(!hits.length&&!anchors.length){const r=rowFor(file);r.message='No exact AWB read. Enter it manually; do not guess.';rows.push(r);return;}
 const unique=[...new Set([...anchors.map(a=>a.awb),...hits])];
 for(const a of unique){
  const r=rowFor(file,a);rows.push(r);added.push(r);
  const anchor=anchors.find(x=>x.awb===a);
  if(anchor){
   const regions=cardRegions(anchor,anchors,full,panel);
   const capture=async(q,filtered=false)=>{if(q.h<=0)throw Error('Card cropped out');return (await crop(img,q.x,q.y,q.w,q.h,filtered)).blob;};
   try{
    const statusText=(await recognize(await capture(regions.status),7,false)).text||'';
    r.status=courierStatus(statusText);
   }catch(e){r.message='Courier status unreadable; check original screenshot.';}
   try{
    const nameText=(await recognize(await capture(regions.recipient,true),6,false)).text||'';
    r.name=nameFromRight(nameText);
    const rawText=(await recognize(await capture(regions.recipient),6,false)).text||'';
    const lines=rawText.split(/\r?\n/).map(v=>v.trim()).filter(Boolean);
    const last=lines[lines.length-1]||'';
    if(/^[\p{L}][\p{L} .'-]{2,100}$/u.test(last)&&!norm(r.name).includes(norm(last))&&last===last.toUpperCase())r.destination=last;
   }catch(e){r.message='Recipient crop could not be read. Review manually.';}
  }
  // Without reliable region coordinates, status/name stay unknown; never attribute adjacent card text to this AWB.
  if(!r.name)r.message='Recipient needs manual review.';
  try{await search(r);}catch(e){r.message='Order search failed: '+(e.message||e);}
  if(!r.status)r.message+=' Confirm actual courier status from screenshot.';
  if(!r.name)r.message+=' Check recipient manually.';
  render();
 }
 }catch(e){if(!added.length){const r=rowFor(file);r.message='Image read failed: '+(e.message||e);rows.push(r);}}finally{img?.close?.();}
}
async function run(fn){if(busy)return;busy=true;for(const id of ['tiFiles','tiRead','tiManual','tiAccount','tiAll','tiNone','tiConfirm'])$(id).disabled=true;render();try{await fn();}catch(e){TF.fail(e,'AI Tracking Intake');}finally{busy=false;for(const id of ['tiFiles','tiRead','tiManual','tiAccount'])$(id).disabled=false;render();}}
async function confirmRows(list){
 if(!list.length||list.some(r=>!ready(r)))throw Error('Select eligible reviewed tracking rows.');
 const account=$('tiAccount').value||null;
 if(account&&!accounts.some(a=>a.id===account&&a.active))throw Error('Select an active account or leave unknown.');
 for(const r of list){
  const c=chosen(r);r.state='saving';r.message='Reconciling shipment…';render();
  try{
   const result=await rpc('ai_tracking_confirm_v1',{p_order_id:c.order_id,p_shipment_id:c.shipment_id,p_awb:r.awb,p_courier_status:r.status,p_account:account});
   r.state='saved';r.outcome=result.already_recorded?'existing':'saved';r.selected=false;r.message=result.already_recorded?'Already recorded.':result.status==='shipped'?'Tracking saved and order shipped.':'Tracking saved; other parcels or existing order status preserved.';
  }catch(e){r.state='review';r.failed=true;r.selected=false;r.message='Not saved: '+(e.message||e);}
 }
 $('tiProgress').textContent=summary('Confirmation complete:');
}
TF.ready.then(async()=>{
 accounts=await rpc('shipment_followup_accounts_v1')||[];
 $('tiAccount').innerHTML='<option value="">Unknown / keep existing account</option>'+accounts.filter(a=>a.active).map(a=>'<option value="'+esc(a.id)+'">'+esc(a.label)+'</option>').join('');
 $('tiAccount').onchange=()=>{rows.forEach(r=>r.selected=false);render();};
 $('tiRead').onclick=()=>run(async()=>{
  const files=[...$('tiFiles').files];if(!files.length||files.length>50)throw Error('Select 1–50 screenshots.');
  for(const f of files)if(!f.type.startsWith('image/')||f.size>15*1024*1024)throw Error('Use images under 15 MB each.');
  for(let i=0;i<files.length;i++){$('tiProgress').textContent='Reading image '+(i+1)+' of '+files.length;await readFile(files[i]);render();}
  $('tiFiles').value='';$('tiProgress').textContent=summary('Reading complete:');
 });
 $('tiManual').onclick=()=>{rows.push(rowFor(null));render();};
 $('tiRows').addEventListener('change',e=>{
  const r=rows.find(x=>x.id===Number(e.target.closest('[data-ti-row]')?.dataset.tiRow));if(!r||busy)return;
  const f=e.target.dataset.field;
  if(f==='name'||f==='awb'){r[f]=e.target.value;r.choice='';r.candidates=[];r.selected=false;r.failed=false;r.message='Search again after editing.';render();}
  else if(f==='choice'||f==='status'||f==='destination'){r[f]=e.target.value;r.selected=false;r.failed=false;render();}
  else if(f==='selected'){r.selected=e.target.checked&&ready(r);counts();}
 });
 $('tiRows').addEventListener('click',e=>{const b=e.target.closest('[data-act]'),r=rows.find(x=>x.id===Number(b?.closest('[data-ti-row]')?.dataset.tiRow));if(!b||!r||busy)return;const a=b.dataset.act;
 if(a==='remove'){if(r.url)URL.revokeObjectURL(r.url);rows=rows.filter(x=>x!==r);render();}
 if(a==='search')run(()=>search(r));if(a==='confirm')run(()=>confirmRows([r]));
 });
 $('tiAll').onclick=()=>{for(const r of rows)r.selected=ready(r);render();};
 $('tiNone').onclick=()=>{for(const r of rows)r.selected=false;render();};
 $('tiConfirm').onclick=()=>run(()=>confirmRows(rows.filter(r=>r.selected&&ready(r))));
 window.addEventListener('pagehide',()=>{for(const r of rows)if(r.url)URL.revokeObjectURL(r.url);worker?.terminate();});
 render();
}).catch(e=>TF.fail(e,'AI Tracking Intake unavailable'));
})();