import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import worker,{hash} from '../worker.mjs';

const STAFF='11111111-1111-4111-8111-111111111111';
const ORDER='22222222-2222-4222-8222-222222222222';
const SECOND='33333333-3333-4333-8333-333333333333';
const KEY='a'.repeat(64),JWT='owner-token-abcdefghijklmnopqrstuvwxyz',USER='staff-token-abcdefghijklmnopqrstuvwxyz';
const sourceOrder={id:ORDER,order_number:'2FLY-TEST-001',customer_name:'Existing customer',fulfillment_method:'jnt',
  order_date:'2026-12-01',status:'confirmed',tracking_number:'',updated_at:'2026-12-01T00:00:00Z',
  items:[{product_name:'Test item',sku:'SKU1',size:'L',quantity:3}],phone:'PRIVATE',total_due:999};

async function setup(){
  const sql=new DatabaseSync(':memory:');
  sql.exec(readFileSync(new URL('../setup/01_d1_schema.sql',import.meta.url),'utf8'));
  sql.exec(readFileSync(new URL('../setup/02_integrated_dispatch_schema.sql',import.meta.url),'utf8'));
  sql.prepare('INSERT INTO staff VALUES(?,?,?,?,1)').run(STAFF,'test@example.test','Shop staff',await hash(KEY));
  const DB={prepare(query){let args=[];return{
    bind(...values){args=values;return this;},
    async first(){return sql.prepare(query).get(...args)||null;},
    async all(){return{results:sql.prepare(query).all(...args)};},
    async run(){return{meta:sql.prepare(query).run(...args)};}
  };},async batch(statements){sql.exec('BEGIN');try{const result=[];for(const s of statements)result.push(await s.all());sql.exec('COMMIT');return result;}catch(e){sql.exec('ROLLBACK');throw e;}}};
  const objects=new Map();
  const env={DB,PHOTOS:{async put(p,b){objects.set(p,b);},async get(p){return objects.has(p)?{body:objects.get(p)}:null;},async delete(p){objects.delete(p);}},
    ALLOWED_ORIGIN:'https://dispatch.test',ALLOWED_ORIGINS:'https://numbers.test',SUPABASE_URL:'https://supabase.test',SUPABASE_ANON_KEY:'anon-test'};
  const originalFetch=globalThis.fetch;
  const mock={hash:null,offline:false,denyRead:false,orders:[structuredClone(sourceOrder)],registerCalls:0};
  globalThis.fetch=async(url,options={})=>{
    const headers=new Headers(options.headers),token=headers.get('Authorization')?.replace(/^Bearer /,'');
    const valid=[JWT,USER].includes(token);
    if(url.endsWith('/auth/v1/user'))return valid?Response.json({id:STAFF}):Response.json({}, {status:401});
    if(url.includes('/rest/v1/profiles?'))return Response.json(valid?[{user_id:STAFF,role:token===JWT?'owner':'staff',active:true,full_name:'Numbers user'}]:[]);
    if(url.endsWith('/rpc/get_daily_ops_permissions_v14'))return Response.json({edit_orders:true});
    if(url.endsWith('/rpc/dispatch_bridge_register_v1')){
      if(token!==JWT)return Response.json({}, {status:403});
      mock.hash=JSON.parse(options.body).p_key_hash;mock.registerCalls++;return Response.json(true);
    }
    if(url.endsWith('/rpc/dispatch_bridge_orders_v1')){
      if(mock.offline)throw Error('Connection unavailable');
      if(await hash(headers.get('x-dispatch-key')||'')!==mock.hash)return Response.json({}, {status:403});
      const b=JSON.parse(options.body);return Response.json({orders:mock.orders.filter(o=>b.p_order_id?o.id===b.p_order_id:!b.p_query||o.order_number.includes(b.p_query)),more:false});
    }
    if(url.includes('/rest/v1/orders?'))return Response.json(valid&&!mock.denyRead?[{id:ORDER}]:[]);
    throw Error('Unexpected request '+url);
  };
  async function call(path,{token,body,origin='https://dispatch.test',method=body===undefined?'GET':'POST'}={}){
    return worker.fetch(new Request('https://worker.test'+path,{method,headers:{Origin:origin,
      ...(token?{Authorization:'Bearer '+token}:{}),'Content-Type':body instanceof Uint8Array?'image/jpeg':'application/json'},
      body:body===undefined?undefined:body instanceof Uint8Array?body:JSON.stringify(body)}),env);
  }
  const login=await call('/login',{body:{email:'test@example.test',password:KEY}}),token=(await login.json()).access_token;
  async function connect(){const res=await call('/integrated/bridge/connect',{token:JWT,method:'POST'});assert.equal(res.status,200,await res.clone().text());}
  async function upload(){const r=await call('/photos',{token,body:new Uint8Array([255,216,255,1])});assert.equal(r.status,200);return (await r.json()).path;}
  async function save(id,path,extra={}){return call('/save',{token,body:{p_action:'create',p_id:id,p_data:{
    kind:'shipped',numbers_order_id:ORDER,customer:'Forged customer',reference:'WRONG',operation_id:id,photos:[{path}],...extra}}});}
  return{env,sql,objects,mock,token,call,connect,upload,save,close(){globalThis.fetch=originalFetch;sql.close();}};
}

test('only a Numbers owner connects; order search needs a staff session and never returns a bridge secret',async()=>{
  const t=await setup();try{
    assert.equal((await t.call('/orders')).status,401);
    assert.equal((await t.call('/orders',{token:t.token,origin:'https://evil.test'})).status,403);
    assert.equal((await t.call('/integrated/bridge/connect',{token:USER,method:'POST'})).status,403);
    await t.connect();
    const response=await t.call('/orders?q=TEST',{token:t.token}),data=await response.json();
    assert.equal(response.status,200);assert.equal(data.orders[0].id,ORDER);assert.equal(data.orders[0].items[0].quantity,3);
    assert.equal(data.orders[0].phone,undefined);assert.equal(data.orders[0].total_due,undefined);
    assert.ok(!JSON.stringify(data).includes(t.sql.prepare('SELECT secret FROM numbers_bridge_config').get().secret));
    assert.equal((await t.call('/integrated/bridge/proofs?order_id='+ORDER,{token:t.token})).status,401);
  }finally{t.close();}
});

test('linked order identity is authoritative; concurrent creates and retry make one shipment',async()=>{
  const t=await setup();try{
    await t.connect();const p1=await t.upload(),p2=await t.upload();
    const ids=[crypto.randomUUID(),crypto.randomUUID()];
    const responses=await Promise.all([t.save(ids[0],p1),t.save(ids[1],p2)]);
    assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
    const winner=responses[0].status===200?0:1;
    const conflict=await responses[1-winner].json();assert.equal(conflict.record_id,ids[winner]);
    assert.equal(t.sql.prepare('SELECT count(*) n FROM records').get().n,1);
    const record=JSON.parse(t.sql.prepare('SELECT data FROM records').get().data);
    assert.equal(record.customer,sourceOrder.customer_name);assert.equal(record.reference,sourceOrder.order_number);
    assert.equal(record.numbers_order_id,ORDER);assert.equal(record.tracking,'');assert.equal(record.status,'packed');
    t.mock.offline=true;
    assert.equal((await t.save(ids[winner],winner?p2:p1)).status,200,'saved retry works even with source offline');
    const unlinked=await t.save(crypto.randomUUID(),winner?p1:p2,{numbers_order_id:null});assert.equal(unlinked.status,409);
  }finally{t.close();}
});

test('second staff waybill proof appends and Numbers reads the same private objects; access is checked per order',async()=>{
  const t=await setup();try{
    await t.connect();const first=await t.upload(),id=crypto.randomUUID();assert.equal((await t.save(id,first)).status,200);
    t.sql.prepare('INSERT INTO staff VALUES(?,?,?,?,1)').run(SECOND,'ship@example.test','Shipment staff',await hash(KEY));
    const login=await t.call('/login',{body:{email:'ship@example.test',password:KEY}}),other=(await login.json()).access_token;
    const upload=await t.call('/photos',{token:other,body:new Uint8Array([255,216,255,2])}),second=(await upload.json()).path;
    assert.equal((await t.call('/save',{token:other,body:{p_action:'update',p_id:id,p_data:{operation_id:'waybill',stage:'waybill',photos:[{path:second}]}}})).status,200);
    const proof=await t.call('/integrated/bridge/proofs?order_id='+ORDER,{token:JWT}),data=await proof.json();
    assert.equal(data.records[0].photos.length,2);assert.equal(data.records[0].status,'waybill');
    assert.equal(data.records[0].photos[1].staff,'Shipment staff');assert.equal(t.objects.size,2,'no photo copies');
    assert.equal((await t.call('/integrated/bridge/photo?path='+second,{token:JWT})).status,200);
    t.mock.denyRead=true;
    assert.equal((await t.call('/integrated/bridge/photo?path='+second,{token:JWT})).status,404);
    assert.equal((await t.call('/integrated/bridge/proofs?order_id='+ORDER,{token:JWT})).status,404);
  }finally{t.close();}
});

test('saved orders remain searchable during an outage; cancellation blocks a new parcel',async()=>{
  const t=await setup();try{
    await t.connect();await t.call('/orders?q=TEST',{token:t.token});t.mock.offline=true;
    let response=await t.call('/orders?q=TEST',{token:t.token});let data=await response.json();
    assert.equal(response.status,200);assert.equal(data.cached,true);assert.ok(data.orders[0].synced_at);
    assert.equal((await t.call('/orders?q=unknown',{token:t.token})).status,503);
    t.mock.offline=false;t.mock.orders[0].status='cancelled';
    assert.equal((await t.save(crypto.randomUUID(),await t.upload())).status,409);
    t.mock.orders[0].status='confirmed';
    t.mock.hash='different';
    assert.equal((await t.call('/orders?q=TEST',{token:t.token})).status,503,'revoked bridge must not silently use cached data');
  }finally{t.close();}
});

test('existing manual shipment is explicitly linked once by exact order number, without replacing photos',async()=>{
  const t=await setup();try{
    const id=crypto.randomUUID(),path=await t.upload();
    assert.equal((await t.save(id,path,{numbers_order_id:null,reference:sourceOrder.order_number})).status,200);
    await t.connect();
    const selection=await (await t.call('/orders?id='+ORDER,{token:t.token})).json();assert.equal(selection.existing_records[0].id,id);
    assert.equal((await t.save(crypto.randomUUID(),await t.upload())).status,409);
    const result=await t.call('/orders/link',{token:t.token,body:{order_id:ORDER,record_id:id}});assert.equal(result.status,200);
    const row=JSON.parse(t.sql.prepare('SELECT data FROM records WHERE id=?').get(id).data);
    assert.equal(row.numbers_order_id,ORDER);assert.equal(row.photos[0].path,path);
    assert.equal((await t.call('/orders/link',{token:t.token,body:{order_id:ORDER,record_id:id}})).status,200);
    assert.equal((await t.call('/integrated/bridge/photo?path='+path,{token:JWT})).status,200);
  }finally{t.close();}
});
