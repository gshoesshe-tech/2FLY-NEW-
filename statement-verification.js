(() => {
 'use strict';
 const TF=window.TwoFly, $=TF.$;
 let accounts=[], preview=null, busy=false, pdfExtracted=false;
 const rpc=async(name,args={})=>{const r=await TF.state.supa.rpc(name,args);if(r.error)throw r.error;return r.data;};
 const message=(text)=>{$('statementMessage').textContent=text;};
 function invalidate(){preview=null;$('statementPreviewResult').replaceChildren();$('statementSaveWrap').classList.add('hidden');$('statementAttest').checked=false;$('statementSave').disabled=true;}
 function selected(){const id=$('statementAccount').value;return accounts.find(a=>a.account_id===id);}
 function inputs(){return {p_account:$('statementAccount').value,p_text:$('statementText').value,p_source:pdfExtracted&&$('statementMethod').value==='pdf'?'pdf':'paste'};}
 function setMethod(){const pdf=$('statementMethod').value==='pdf';for(const id of ['statementFileWrap','statementPasswordWrap','statementExtractWrap'])$(id).classList.toggle('hidden',!pdf);invalidate();}
 async function refreshAccounts(){
  accounts=await rpc('statement_accounts_v1')||[];
  const value=$('statementAccount').value;
  $('statementAccount').innerHTML='<option value="">Select receiving account</option>'+accounts.map(a=>'<option value="'+TF.esc(a.account_id)+'">'+TF.esc(a.account_name)+'</option>').join('');
  if(accounts.some(a=>a.account_id===value))$('statementAccount').value=value;
  $('statementAccounts').innerHTML=accounts.map(a=>'<article class="kpi"><span>'+TF.esc(a.account_name)+'</span><strong>'+Number(a.stored_count||0).toLocaleString()+'</strong><small>'+TF.esc(a.configured?'Wallet ending '+a.wallet_last4:'Wallet not configured')+'</small><small>'+TF.esc(a.last_transaction?'Latest validated transaction: '+a.last_transaction.replace('T',' '):'No statement imported')+'</small></article>').join('')||'<p>No permitted GCash accounts.</p>';
 }
 async function refreshHistory(){
  const a=selected(), target=$('statementHistory');
  if(!target)return;
  if(!a){target.textContent='Select an account to see recent imports.';return;}
  const id=a.account_id;target.textContent='Loading import history…';
  const rows=await rpc('statement_recent_imports_v1',{p_account:id})||[];
  if(selected()?.account_id!==id)return;
  target.innerHTML=rows.map(r=>'<div class="simple-line"><div><strong>'+TF.esc(TF.formatDateTime(r.imported_at))+' · '+TF.esc(r.source_type.toUpperCase())+'</strong><br><small>'+TF.esc(r.imported_by_name)+' · '+TF.esc((r.first_at||'').replace('T',' ')+' → '+(r.last_at||'').replace('T',' '))+'</small></div><span>'+Number(r.inserted_count)+' new / '+Number(r.parsed_count)+' parsed · '+Number(r.invalid_count)+' excluded</span></div>').join('')||'<p class="muted">No statement imports yet.</p>';
 }
 async function run(button,fn){if(busy)return;busy=true;TF.setLoading(button,true,'Working…');try{await fn();}catch(e){message(e.message||String(e));TF.toast(e.message||String(e),true);}finally{busy=false;TF.setLoading(button,false);}}
 async function readPdf(){
  const file=$('statementFile').files[0];if(!file)throw Error('Select a PDF first');
  if(file.size>25*1024*1024)throw Error('PDF exceeds 25 MB. Paste transaction text instead.');
  invalidate();pdfExtracted=false;$('statementText').value='';
  let password=$('statementPassword').value; $('statementPassword').value='';
  const version='5.4.624', base='https://cdn.jsdelivr.net/npm/pdfjs-dist@'+version+'/build/';
  let task;
  try{
   const pdfjs=await import(base+'pdf.min.mjs');
   pdfjs.GlobalWorkerOptions.workerSrc=base+'pdf.worker.min.mjs';
   task=pdfjs.getDocument({data:new Uint8Array(await file.arrayBuffer()),password,isEvalSupported:false,disableFontFace:true});
   task.onPassword=(_update,reason)=>{task.destroy().catch(()=>{});message(reason===2?'Incorrect password. Enter the PDF password and retry.':'Enter the PDF password and retry.');};
   const doc=await task.promise;
   if(doc.numPages>150)throw Error('PDF exceeds 150 pages. Import a shorter statement.');
   const pages=[];
   for(let n=1;n<=doc.numPages;n++){
    const page=await doc.getPage(n);const text=await page.getTextContent();
    pages.push(text.items.map(i=>typeof i.str==='string'?i.str+(i.hasEOL?'\n':' '):'').join(''));
    page.cleanup();
   }
   const output=pages.join('\n');
   if(!output.trim())throw Error('No readable text. Open the official PDF and paste its text instead.');
   $('statementText').value=output;pdfExtracted=true;message('PDF read locally. Select the account and preview the extracted transactions.');
  }catch(e){throw Error('PDF could not be read. Check the password, or paste text from the unlocked statement. '+(e.message||''));}
  finally{password='';$('statementPassword').value='';if(task)await task.destroy().catch(()=>{});}
 }
 async function previewImport(){
  invalidate();const args=inputs();const a=selected();
  if(!a?.configured)throw Error('Select a configured GCash wallet first');
  if(!args.p_text.trim())throw Error('Upload a PDF or paste the full official statement');
  const result=await rpc('statement_import_v1',{...args,p_save:false,p_accept_issues:false});
  preview={...args,result};
  const dates=TF.esc((result.first_at||'').replace('T',' ')+' → '+(result.last_at||'').replace('T',' '));
  $('statementPreviewResult').innerHTML='<div class="notice '+(result.invalid?'warn':'ok')+'"><strong>'+Number(result.parsed)+' rows parsed · '+Number(result.incoming)+' incoming · '+Number(result.outgoing)+' outgoing · '+Number(result.duplicates)+' already stored · '+Number(result.invalid)+' excluded</strong><p>'+dates+'</p>'+(result.issues||[]).map(i=>'<p>'+TF.esc(i.date||'')+' · ref ending '+TF.esc(i.reference||'—')+' · '+TF.esc(i.issue)+'</p>').join('')+'</div>';
  $('statementSaveWrap').classList.remove('hidden');
  message('Preview ready. Check the account and excluded rows before saving.');
 }
 async function saveImport(){
  const args=inputs();if(!preview||!$('statementAttest').checked||args.p_text!==preview.p_text||args.p_account!==preview.p_account||args.p_source!==preview.p_source)throw Error('Preview the current statement and confirm the source first');
  if(!confirm('Import the validated statement transactions? This does not confirm any customer payments.'))return;
  const r=await rpc('statement_import_v1',{...args,p_save:true,p_accept_issues:true});
  $('statementText').value='';$('statementFile').value='';$('statementPassword').value='';pdfExtracted=false;invalidate();
  message(r.inserted+' new transactions saved; '+r.duplicates+' already stored; '+r.invalid+' excluded. No customer payments confirmed.');
  await refreshAccounts();await refreshHistory();window.dispatchEvent(new CustomEvent('twofly:refresh'));
 }
 TF.ready.then(async()=>{
  if(!$('statementPanel')||!TF.can('confirm_payments'))return;
  $('statementMethod').addEventListener('change',setMethod);
  $('statementAccount').addEventListener('change',()=>{invalidate();refreshHistory().catch(e=>message(e.message));});
  $('statementFile').addEventListener('change',()=>{pdfExtracted=false;$('statementText').value='';invalidate();});
  $('statementText').addEventListener('input',()=>{pdfExtracted=false;invalidate();});
  $('statementAttest').addEventListener('change',()=>$('statementSave').disabled=!$('statementAttest').checked||!preview);
  $('statementSetup').addEventListener('click',()=>run($('statementSetup'),async()=>{
   if(!selected())throw Error('Select the receiving account first');
   const number=prompt('Enter the actual 11-digit GCash wallet number for '+selected().account_name+'. Check this against your official GCash account.');
   if(number===null)return;
   if(!/^09\d{9}$/.test(number.trim()))throw Error('Enter an 11-digit Philippine mobile number beginning 09');
   await rpc('statement_setup_wallet_v1',{p_account:selected().account_id,p_wallet:number.trim()});invalidate();await refreshAccounts();message('Wallet configured.');
  }));
  $('statementExtract').addEventListener('click',()=>run($('statementExtract'),readPdf));
  $('statementPreview').addEventListener('click',()=>run($('statementPreview'),previewImport));
  $('statementSave').addEventListener('click',()=>run($('statementSave'),saveImport));
  $('statementRefresh').addEventListener('click',()=>run($('statementRefresh'),async()=>{await refreshAccounts();await refreshHistory();window.dispatchEvent(new CustomEvent('twofly:refresh'));}));
  setMethod();await refreshAccounts();await refreshHistory();
 }).catch(e=>message('Statement verification unavailable: '+(e.message||e)));
})();