const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const www = path.join(__dirname,'www');
const read = name => fs.readFileSync(path.join(www,name),'utf8');
function testModule(name, exportsCode){
  const source = read(name);
  const i = source.lastIndexOf('})();');
  assert(i > 0, 'Expected module wrapper: '+name);
  const TF = {today: () => '2026-12-22', ready: new Promise(()=>{})};
  const context = vm.createContext({window:{TwoFly:TF}, location:{search:''}, document:{body:{dataset:{page:'orders'}}}, URLSearchParams, console});
  vm.runInContext(source.slice(0,i) + '\nglobalThis.testApi = '+exportsCode+';\n' + source.slice(i),context,{filename:name});
  return context.testApi;
}
const intake=testModule('ai-orders.js','({syncOrderDate,validIsoDate})');
const row={payment_enabled:true,payment_date:'2026-12-19',extra_payments:[{payment_enabled:true,payment_date:'2026-12-16'},{payment_enabled:false,payment_date:'2026-12-01'},{payment_enabled:true,payment_date:'2026-12-24'}]};
intake.syncOrderDate(row);
assert.equal(row.order_date,'2026-12-16');
row.order_date_override=true; row.order_date='2026-12-14';
intake.syncOrderDate(row); assert.equal(row.order_date,'2026-12-14');
row.order_date_override=false; row.payment_enabled=false; row.extra_payments.forEach(p=>p.payment_enabled=false);
intake.syncOrderDate(row); assert.equal(row.order_date,'2026-12-22');
assert.equal(intake.validIsoDate('2026-02-30'),false);
assert.equal(intake.validIsoDate('2026-02-28'),true);
row.payment_enabled=true;row.payment_date='2026-12-24';intake.syncOrderDate(row);assert.equal(row.order_date,'');
const waybill=testModule('ai-waybill-intake.js','({makeRow,classification,choiceKey,extract,setRows:r=>rows=r})');
const booking='1234567890123456789';
const candidate={order_id:'test-order',shipment_id:null,payment_ready:true,on_hold:false,current_ops:true,listed:true,status:'confirmed',jt_order_number:''};
const a=waybill.makeRow(null);a.booking=booking;a.candidates=[candidate];a.choice=waybill.choiceKey(candidate);
waybill.setRows([a]);assert.equal(waybill.classification(a),'ready');
const b=waybill.makeRow(null);b.booking=booking;b.candidates=[candidate];b.choice=a.choice;
waybill.setRows([a,b]);assert.equal(waybill.classification(b),'duplicate');
b.booking='9876543210987654321';assert.equal(waybill.classification(a),'review');assert.equal(waybill.classification(b),'review');
waybill.setRows([a]);candidate.payment_ready=false;assert.equal(waybill.classification(a),'review');candidate.payment_ready=true;
candidate.listed=false;assert.equal(waybill.classification(a),'review');candidate.listed=true;
candidate.jt_order_number=booking;candidate.parcel_status='shipped';assert.equal(waybill.classification(a),'shipped');
assert.equal(waybill.extract('1234567890 123456789')[0],booking);
const orders=testModule('app.js','({isLateInputOrder,isDelayedOrder,setState:(id,s)=>fulfillmentStateByOrder.set(id,s)})');
orders.setState('test-order',{late_input:true,delayed:true});
assert.equal(orders.isLateInputOrder({id:'test-order',status:'confirmed'}),true);
assert.equal(orders.isDelayedOrder({id:'test-order',status:'confirmed'}),true);
assert.equal(orders.isLateInputOrder({id:'test-order',status:'delivered'}),false);
assert.equal(orders.isDelayedOrder({id:'test-order',status:'delivered'}),false);
assert.equal(orders.isLateInputOrder({id:'test-order',status:'cancelled'}),false);
const common=read('common.js');
for(const marker of ["['ai-waybill', './ai-waybill.html', 'AI Waybill Intake', can('update_tracking') || isManagement()]","['shipment-followups', './shipment-followups.html', 'Shipment Follow-ups', can('update_tracking') || isManagement()]","2FLY STAFF · v4.0.0"])assert(common.includes(marker));
for(const name of ['ai-waybill.html','shipment-followups.html','waybill.html','ai-orders.html']){
 const page=read(name);
 for(const match of page.matchAll(/(?:src|href)=["']\.\/([^"'?#]+)(?:[?#][^"']*)?["']/g)){
  assert(fs.existsSync(path.join(www,match[1])),name+' has missing local asset '+match[1]);
 }
}
assert.equal(JSON.parse(read('app-version.json')).version,'4.0.0');
assert(!fs.readdirSync(www).some(x=>x.endsWith('.sql')));
console.log('PASS: synthetic order-date, duplicate booking, unpaid/unlisted guards, delivered/cancelled priority flags, permission-gated navigation and packaged asset checks.');
