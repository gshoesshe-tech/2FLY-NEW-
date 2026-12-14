(() => {
'use strict';
const TF=window.TwoFly,$=TF.$,esc=TF.esc;
let accounts=[],rows=[],offset=0,total=0,version=0,detail=null,busy=false,timer;
const labels={missing_tracking:'Awaiting Tracking',tracking_update:'Tracking Update Required',awaiting_pickup:'Check Pickup',needs_waybill:'Needs Waybill',check_shipment:'Check Shipment',check_order:'Check Order Status',updated:'Customer Updated'};
const stages={needs_waybill:'Needs Waybill',awaiting_pickup:'Awaiting Pickup',awaiting_tracking:'Pickup Confirmed',shipped:'Shipped',delivered:'Delivered',check_shipment:'Shipment not confirmed',check_order:'Order status needs review'};
const rpc=async(name,args={})=>{const r=await TF.state.supa.rpc(name,args);if(r.error)throw r.error;return r.data;};
const dt=v=>v?TF.formatDateTime(v):'—';
const days=v=>v?Math.max(0,Math.floor((Date.now()-Date.parse(v))/86400000)):0;
function options(value='',includeAll=false){return (includeAll?'<option value="all">All accounts</option><option value="unknown">Unknown account</option>':'<option value="">Select booking account</option>')+accounts.filter(a=>includeAll||a.active||a.id===value).map(a=>'<option value="'+esc(a.id)+'"'+(a.id===value?' selected':'')+'>'+esc(a.label+(a.active?'':' (inactive)'))+'</option>').join('');}
async function loadAccounts(){
 accounts=await rpc('shipment_followup_accounts_v1')||[];
 const old=$('followAccount').value;
 $('followAccount').innerHTML=options(old,true);
 if(old==='all'||old==='unknown'||accounts.some(a=>a.id===old))$('followAccount').value=old;
 const management=TF.isManagement();
 $('followAccounts').innerHTML=(management?'<div class="form-grid cols-2"><label>New account label<input id="followNewAccount" maxlength="80" placeholder="e.g. J&T 01 — Main"></label><div class="waybill-inline-actions"><button type="button" class="btn primary" id="followAddAccount">Add Account</button></div></div>':'')+
 '<div class="summary-stack">'+accounts.map(a=>'<div class="simple-line"><strong>'+esc(a.label)+'</strong><span>'+esc(a.active?'Active':'Inactive')+(management?' <button class="btn small" data-account-edit="'+esc(a.id)+'">Edit</button>':'')+'</span></div>').join('')+'</div>'+
 (accounts.length?'':'<p class="muted">No accounts configured. Ask an owner or administrator to add recognizable J&T account labels.</p>');
}
function setCounts(c){for(const [id,key] of [['followMissing','missing_tracking'],['followUnsent','tracking_update'],['followOverdue','overdue'],['followDone','updated_today']])$(id).textContent=Number(c?.[key]||0).toLocaleString();}
function pill(r){const status=r.followup_status,cls=status==='updated'?'ok':r.overdue?'danger':'warn';return '<span class="pill '+cls+'">'+esc(labels[status]||status)+'</span>';}
function render(){
 $('followCount').textContent=total.toLocaleString()+' parcel / order record(s)';
 $('followPage').textContent=total?(offset+1)+'–'+Math.min(offset+rows.length,total)+' of '+total.toLocaleString():'0 records';
 $('followPrev').disabled=offset===0;$('followNext').disabled=offset+50>=total;
 $('followTable').innerHTML='<table><thead><tr><th>Order / Parcel</th><th>Customer</th><th>J&T Account</th><th>Follow-up</th><th>Waiting</th><th>Last checked</th><th>Action</th></tr></thead><tbody>'+
 rows.map(r=>'<tr><td><strong>'+esc(r.order_number)+'</strong><br><small>'+esc(TF.formatDate(r.order_date))+' · '+esc(r.shipment_number||'Order record')+'</small></td><td>'+esc(r.customer_name)+'<br><small>'+esc(r.phone||'')+'</small></td><td>'+esc(r.account_name||'Unknown account')+'<br><small>'+esc(r.booking_ref||'No booking reference')+'</small></td><td>'+pill(r)+(r.on_hold?'<br><small>On hold — review first</small>':'')+'<br><small>'+esc(r.tracking||stages[r.stage]||r.stage)+'</small></td><td>'+days(r.since_at)+'d'+(r.overdue?' · 48h+':'')+'</td><td>'+esc(r.checked_at?dt(r.checked_at):'Not checked')+'<br><small>'+esc(r.checked_name||'')+'</small></td><td><button class="btn small" data-follow-open="'+esc(r.key)+'">'+esc(r.followup_status==='missing_tracking'?'Find Tracking':r.followup_status==='tracking_update'?'Send Update':'Review')+'</button></td></tr>').join('')+
 (rows.length?'':'<tr><td colspan="7" class="empty">No follow-ups match the selected filters.</td></tr>')+'</tbody></table>';
}
async function load(reset=false){
 if(reset)offset=0;
 const v=++version;
 $('followTable').textContent='Loading follow-ups…';
 $('followPrev').disabled=true;$('followNext').disabled=true;
 try{
 const status=$('followStatus').value;
 const d=await rpc('shipment_followup_list_v1',{p_scope:$('followScope').value,p_status:status,p_account:$('followAccount').value,p_search:$('followSearch').value.trim().slice(0,150),p_from:$('followFrom').value||null,p_to:$('followTo').value||null,p_offset:offset});
 if(v!==version)return;
 total=Number(d?.total||0);
 if(offset&&offset>=total){offset=Math.max(0,Math.floor((total-1)/50)*50);return load();}
 rows=d?.rows||[];setCounts(d?.counts);render();
 }catch(e){if(v!==version)return;rows=[];$('followTable').textContent='Could not load follow-ups: '+(e.message||e);$('followCount').textContent='Unavailable';$('followPage').textContent='—';for(const id of ['followMissing','followUnsent','followOverdue','followDone'])$(id).textContent='—';}
}
function customerMessage(r){
 const order=r.order_number,parcel=r.parcel_number?' (parcel '+r.parcel_number+')':'';
 if(r.tracking&&['shipped','delivered'].includes(r.stage))return 'hello po sir, here is the J&T tracking number for your order '+order+parcel+':\n\n'+r.tracking+'\n\nthank you po!';
 if(r.stage==='awaiting_tracking')return 'hello po sir, na-confirm na po ang pickup ng parcel for order '+order+parcel+'. follow up po namin ang tracking number and send it once available. thank you po!';
 if(r.stage==='awaiting_pickup')return 'hello po sir, for J&T pickup na po ang parcel for order '+order+parcel+'. update po namin kayo once confirmed ang pickup. thank you po!';
 if(r.stage==='needs_waybill')return 'hello po sir, preparing the shipment details for order '+order+parcel+'. update po namin kayo once available ang tracking. thank you po!';
 return 'hello po sir, checking po namin ang shipment status ng order '+order+'. update po namin kayo once ma-verify namin. thank you po sa patience.';
}
function renderDetail(r){
 detail=r;
 const canTrack=(r.shipment_id&&['awaiting_tracking','shipped','delivered'].includes(r.stage))||(!r.shipment_id&&r.ops_scope==='legacy');
 const canNotify=Boolean(r.tracking&&['shipped','delivered'].includes(r.stage));
 const html='<div class="waybill-info-grid"><div><span>Order / Parcel</span><strong>'+esc(r.order_number)+' · '+esc(r.shipment_number||'Order record')+'</strong></div><div><span>Customer</span><strong>'+esc(r.customer_name)+'</strong></div><div><span>Phone</span><strong>'+esc(r.phone||'—')+'</strong></div><div><span>Actual order date</span><strong>'+esc(TF.formatDate(r.order_date))+'</strong></div><div><span>Shipment status</span><strong>'+esc(stages[r.stage]||r.stage)+'</strong></div><div><span>Follow-up</span>'+pill(r)+'</div></div>'+
 (r.historical_review?'<p class="notice warn">Historical delivered order. Previous customer notifications are unknown. Check Messenger history before sending or recording an update.</p>':'')+
 (r.on_hold?'<p class="notice warn">This order is on hold. Review the reason before making any shipment changes.</p>':'')+
 '<section class="waybill-section"><h4>J&T booking account</h4><div class="form-grid cols-2"><label>Booking account<select id="detailAccount">'+options(r.account_id||'')+'</select></label><label>Booking / order reference<input id="detailBooking" maxlength="150" value="'+esc(r.booking_ref||'')+'" placeholder="Exact J&T booking number"></label></div><div class="waybill-inline-actions"><button class="btn" data-follow-action="account">Save Account Details</button>'+
 (r.stage==='needs_waybill'&&!r.on_hold?'<button class="btn primary" data-follow-action="waybill">Confirm Waybill Created</button>':'')+'</div></section>'+
 '<section class="waybill-section"><h4>Tracking and pickup</h4><p class="muted">Pickup is confirmed only after checking J&T or the physical handover. Never guess tracking numbers.</p>'+
 (r.stage==='awaiting_pickup'&&!r.on_hold?'<button class="btn primary" data-follow-action="pickup">Confirm Pickup</button>':'')+
 '<div class="form-grid cols-2"><label>Actual J&T tracking<input id="detailTracking" maxlength="80" value="'+esc(r.tracking||'')+'" '+(canTrack&&!r.on_hold?'':'disabled')+'></label>'+
 (canTrack&&!r.on_hold?'<div class="waybill-inline-actions"><button class="btn primary" data-follow-action="tracking">Save Tracking'+(r.stage==='awaiting_tracking'?' &amp; Mark Shipped':'')+'</button></div>':'')+'</div><p class="muted">'+esc(canTrack?'Saving a tracking number does not mark the customer as updated.':'Use the existing shipment workflow to complete the required steps first.')+'</p><div class="waybill-inline-actions"><a class="btn" href="./orderpage.html?open='+encodeURIComponent(r.order_id)+'">Open Original Order</a>'+(r.shipment_id?'<a class="btn" href="./waybill.html?order='+encodeURIComponent(r.order_id)+'">Shipment Management</a>':'')+'</div></section>'+
 '<section class="waybill-section"><h4>Customer update</h4><pre class="raw-form" style="white-space:pre-wrap" id="detailMessage">'+esc(customerMessage(r))+'</pre><div class="waybill-inline-actions"><button class="btn" data-follow-action="copy">Copy Customer Message</button>'+
 (canNotify&&r.followup_status!=='updated'?'<button class="btn primary" data-follow-action="notified">Mark Customer as Updated</button>':'')+
 (r.followup_status==='updated'?'<button class="btn" data-follow-action="reopen">Reopen Follow-up</button>':'')+'</div><p class="muted">'+esc(r.followup_status==='updated'?'Tracking sent confirmation: '+dt(r.notified_at)+' · '+(r.notified_name||'Staff'):'Copying does not count as sending. Confirm only after the exact tracking number has actually been sent or checked in Messenger.')+'</p></section>'+
 '<section class="waybill-section"><h4>Backtracking activity</h4><label>What did you check?<textarea id="detailNote" maxlength="1000" rows="3" placeholder="e.g. checked J&T account, pickup confirmed, tracking not visible yet">'+esc(r.check_note||'')+'</textarea></label><button class="btn" data-follow-action="check">Save Check / Note</button><p class="muted">Last checked: '+esc(dt(r.checked_at))+' · '+esc(r.checked_name||'—')+'. An unresolved shipment remains in the queue.</p></section>';
 $('followDetail').innerHTML=html;
}
async function open(r){
 const fresh=await rpc('shipment_followup_record_v1',{p_order_id:r.order_id,p_shipment_id:r.shipment_id});
 renderDetail(fresh);if(!$('followDialog').open)$('followDialog').showModal();
}
async function action(a,btn){
 if(busy||!detail)return;
 const r=detail;
 if(a==='copy'){await TF.copyText(customerMessage(r),'Customer message copied — send it before marking updated');return;}
 if(a==='notified'&&!confirm('Confirm that this exact tracking number was already sent to this customer in Messenger: '+r.tracking+'?'))return;
 if(a==='pickup'&&!confirm('Confirm this parcel was physically picked up by J&T?'))return;
 if(a==='waybill'&&!confirm('Confirm the waybill has actually been created in the selected J&T account?'))return;
 if(a==='tracking'&&!confirm('Save the actual tracking number from J&T?'+(r.stage==='awaiting_tracking'?' This also marks the parcel shipped through the existing workflow.':'')))return;
 if(a==='reopen'&&!confirm('Reopen this customer follow-up?'))return;
 busy=true;TF.setLoading(btn,true,'Saving…');
 try{
 const d=await rpc('shipment_followup_action_v1',{p_order_id:r.order_id,p_shipment_id:r.shipment_id,p_action:a,p_account:['account','waybill'].includes(a)?$('detailAccount').value||null:null,p_booking:['account','waybill'].includes(a)?$('detailBooking').value.trim():null,p_tracking:a==='notified'?r.tracking:a==='tracking'?$('detailTracking').value.trim():null,p_note:a==='check'?$('detailNote').value.trim():null});
 if($('followDialog').open&&detail?.key===r.key){if(d?.already_updated)await open(r);else renderDetail(d);}
 TF.toast(a==='notified'?'Customer update recorded':a==='check'?'Check recorded — unresolved cases stay in queue':'Shipment follow-up saved');
 await Promise.all([load(),report()]);
 }finally{busy=false;TF.setLoading(btn,false);}
}
async function report(){
 const date=$('followReportDate').value||TF.today();
 try{
 const items=await rpc('shipment_followup_report_v1',{p_date:date})||[];
 if($('followReportDate').value!==date)return;
 $('followReport').innerHTML='<table><thead><tr><th>Staff</th><th>Checked</th><th>Tracking saved</th><th>Customer updated</th><th>Waybills recorded</th></tr></thead><tbody>'+items.map(x=>'<tr><td>'+esc(x.actor_name)+'</td><td>'+Number(x.checked)+'</td><td>'+Number(x.tracking_saved)+'</td><td>'+Number(x.notified)+'</td><td>'+Number(x.booked)+'</td></tr>').join('')+(items.length?'':'<tr><td colspan="5" class="empty">No recorded follow-up activity on this date.</td></tr>')+'</tbody></table>';
 }catch(e){$('followReport').textContent='Report unavailable: '+(e.message||e);}
}
function guarded(fn){return async e=>{try{await fn(e);}catch(err){TF.fail(err,'Shipment Follow-ups');}};}
TF.ready.then(async()=>{
 $('followReportDate').value=TF.today();
 $('followReportDate').addEventListener('change',report);
 $('followTable').addEventListener('click',guarded(async e=>{const b=e.target.closest('[data-follow-open]');if(b){const r=rows.find(x=>x.key===b.dataset.followOpen);if(r)await open(r);}}));
 $('followDetail').addEventListener('click',guarded(async e=>{const b=e.target.closest('[data-follow-action]');if(b)await action(b.dataset.followAction,b);}));
 $('followClose').onclick=()=>{if(!busy)$('followDialog').close();};
 $('followDialog').addEventListener('cancel',e=>{if(busy)e.preventDefault();});
 $('followAccounts').addEventListener('click',guarded(async e=>{
 const b=e.target.closest('[data-account-edit]');
 if(e.target.id==='followAddAccount'){const label=$('followNewAccount').value.trim();if(!label)throw Error('Enter an account label');await rpc('shipment_followup_account_save_v1',{p_id:null,p_label:label,p_active:true});}
 else if(b){const a=accounts.find(x=>x.id===b.dataset.accountEdit);if(!a)return;const label=prompt('Account label',a.label);if(label===null)return;const active=confirm('Keep this account active? Cancel = make inactive.');await rpc('shipment_followup_account_save_v1',{p_id:a.id,p_label:label.trim(),p_active:active});}
 else return;
 await loadAccounts();await load(true);TF.toast('Account saved');
 }));
 ['followScope','followStatus','followAccount','followFrom','followTo'].forEach(id=>$(id).addEventListener('change',()=>load(true)));
 $('followSearch').addEventListener('input',()=>{clearTimeout(timer);timer=setTimeout(()=>load(true),220);});
 $('followClear').onclick=()=>{for(const id of ['followSearch','followFrom','followTo'])$(id).value='';$('followScope').value='active';$('followStatus').value='all';$('followAccount').value='all';load(true);};
 $('followKpis').addEventListener('click',e=>{const b=e.target.closest('[data-follow-status]');if(b){$('followStatus').value=b.dataset.followStatus;load(true);}});
 $('followPrev').onclick=()=>{offset=Math.max(0,offset-50);load();};$('followNext').onclick=()=>{offset+=50;load();};
 window.addEventListener('twofly:refresh',()=>{if(!busy){load();report();}});
 const params=new URLSearchParams(location.search);
 if(params.get('order')){$('followScope').value='all';$('followSearch').value=params.get('order');}
 await loadAccounts();await Promise.all([load(),report()]);
}).catch(e=>TF.fail(e,'Shipment Follow-ups unavailable'));
})();