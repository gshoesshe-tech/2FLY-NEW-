// Read-only access to Numbers orders; Dispatch records and photos remain in D1/R2.
// The narrow bridge credential is generated in the Worker and never returned to a browser.
export function createNumbersBridge({stmt, err, json, bodyJSON, hash, supaFetch}) {
  const ready = new WeakMap();
  const idOK = value => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
  const at = () => new Date().toISOString();
  async function schema(env) {
    if (!ready.has(env.DB)) {
      const work = (async () => {
        await env.DB.prepare(`CREATE TABLE IF NOT EXISTS numbers_bridge_config (
          id INTEGER PRIMARY KEY CHECK(id=1), secret TEXT NOT NULL, connected_at TEXT
        )`).run();
        await env.DB.prepare(`CREATE TABLE IF NOT EXISTS numbers_orders (
          id TEXT PRIMARY KEY, order_number TEXT NOT NULL, customer_name TEXT NOT NULL,
          snapshot TEXT NOT NULL CHECK(json_valid(snapshot)), synced_at TEXT NOT NULL
        )`).run();
        await env.DB.prepare('CREATE INDEX IF NOT EXISTS numbers_orders_reference ON numbers_orders(order_number)').run();
        await env.DB.prepare('CREATE TABLE IF NOT EXISTS numbers_proof_sync_v1 (record_id TEXT PRIMARY KEY, version INTEGER NOT NULL, synced_at TEXT NOT NULL)').run();
        await env.DB.prepare(`CREATE INDEX IF NOT EXISTS records_numbers_order
          ON records(json_extract(data,'$.numbers_order_id'))`).run();
        await env.DB.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS records_numbers_shipment
          ON records(json_extract(data,'$.numbers_order_id'))
          WHERE kind='shipped' AND json_extract(data,'$.numbers_order_id') IS NOT NULL`).run();
      })();
      ready.set(env.DB, work);
      work.catch(() => ready.delete(env.DB));
    }
    await ready.get(env.DB);
  }
  async function config(env) {
    await schema(env);
    return stmt(env, 'SELECT * FROM numbers_bridge_config WHERE id=1').first();
  }
  async function connect(env, staff) {
    if (!staff.management) throw err('Only the Numbers owner or an administrator can connect Dispatch.', 403);
    await schema(env);
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const secret = Array.from(bytes, x => x.toString(16).padStart(2,'0')).join('');
    await stmt(env, 'INSERT OR IGNORE INTO numbers_bridge_config(id,secret) VALUES(1,?)', secret).run();
    const saved = await config(env);
    const res = await supaFetch(env, staff.token, '/rest/v1/rpc/dispatch_bridge_register_v1', {
      method:'POST', body:JSON.stringify({p_key_hash:await hash(saved.secret)})
    });
    if (!res.ok) throw err('Could not connect to Numbers. Check that the Dispatch bridge database update is installed, then retry as the owner.', 503);
    await stmt(env, 'UPDATE numbers_bridge_config SET connected_at=? WHERE id=1', at()).run();
    return json({connected:true});
  }
  async function status(env) {
    const c = await config(env);
    return json({connected:Boolean(c?.connected_at)});
  }
  async function source(env, query = '', orderId = null) {
    const c = await config(env);
    if (!c?.connected_at) throw err('Open Orders in 2FLY Numbers as the owner and click Connect Dispatch first.', 503);
    if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) throw err('The Numbers connection is not configured.', 503);
    let res;
    try {
      res = await fetch(String(env.SUPABASE_URL).replace(/\/$/, '') + '/rest/v1/rpc/dispatch_bridge_orders_v1', {
        method:'POST', signal:AbortSignal.timeout(10000),
        headers:{apikey:env.SUPABASE_ANON_KEY, Authorization:'Bearer '+env.SUPABASE_ANON_KEY,
          'Content-Type':'application/json', 'x-dispatch-key':c.secret},
        body:JSON.stringify({p_query:query, p_order_id:orderId})
      });
    } catch { throw Object.assign(err('Numbers is temporarily unavailable.', 503), {canUseCache:true}); }
    if (!res.ok) {
      throw Object.assign(err(res.status===401 || res.status===403
        ? 'Reconnect Dispatch from the Numbers owner account.' : 'Numbers orders are temporarily unavailable.', 503),
      {canUseCache:res.status>=500 || res.status===429});
    }
    const result = await res.json();
    if (!Array.isArray(result.orders)) throw err('Unexpected response from Numbers.', 503);
    const syncedAt = at();
    // Whitelist the read-only order fields again at the Worker boundary.
    const orders = result.orders.filter(o => idOK(o.id)).map(o => ({
      id:o.id, order_number:String(o.order_number||''), customer_name:String(o.customer_name||''),
      fulfillment_method:String(o.fulfillment_method||''), order_date:String(o.order_date||''),
      status:String(o.status||''), ops_scope:o.ops_scope==='current'?'current':'legacy', tracking_number:String(o.tracking_number||''),
      updated_at:o.updated_at, items:(Array.isArray(o.items)?o.items:[]).map(i => ({
        product_name:String(i.product_name||''), sku:String(i.sku||''), size:String(i.size||''), quantity:Number(i.quantity)||0
      })), synced_at:syncedAt
    }));
    if (orders.length) await env.DB.batch(orders.map(o => stmt(env,
      `INSERT INTO numbers_orders(id,order_number,customer_name,snapshot,synced_at) VALUES(?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET order_number=excluded.order_number,customer_name=excluded.customer_name,
       snapshot=excluded.snapshot,synced_at=excluded.synced_at`, o.id,o.order_number,o.customer_name,JSON.stringify(o),syncedAt)));
    return {orders, more:Boolean(result.more), cached:false};
  }
  async function lookup(env, query = '', orderId = null) {
    await schema(env);
    try { return await source(env, query, orderId); }
    catch (error) {
      if (!error.canUseCache) throw error;
      const rows = orderId
        ? await stmt(env,'SELECT snapshot FROM numbers_orders WHERE id=?',orderId).all()
        : await stmt(env,`SELECT snapshot FROM numbers_orders
            WHERE instr(lower(order_number),lower(?))>0 OR instr(lower(customer_name),lower(?))>0
            ORDER BY synced_at DESC,id LIMIT 26`,query,query).all();
      if (!rows.results.length) throw err('Numbers is unavailable and no matching saved order is available. Retry when the connection returns.',503);
      return {orders:rows.results.slice(0,25).map(r=>JSON.parse(r.snapshot)),more:rows.results.length>25,cached:true};
    }
  }
  async function order(env, id) {
    if (!idOK(id)) throw err('Select a valid order from 2FLY Numbers.');
    const result = await lookup(env,'',id);
    if (!result.orders[0]) throw err('This order no longer exists in Numbers. Refresh the order search.',404);
    return result.orders[0];
  }
  async function shipment(env, id) {
    await schema(env);
    return stmt(env,`SELECT id FROM records WHERE kind='shipped' AND json_extract(data,'$.numbers_order_id')=?`,id).first();
  }
  function duplicate(recordId) {
    return Object.assign(err('This order already has a shipment. Open it to add more photos.',409),{record_id:recordId});
  }
  async function prepareCreate(env, input, recordId) {
    await schema(env);
    if (!input.numbers_order_id) {
      if ((await config(env))?.connected_at) throw err('Refresh Dispatch and select an order from Numbers before adding a parcel.',409);
      return input; // Preserve the existing site until the owner activates the bridge.
    }
    const found = await order(env, input.numbers_order_id);
    if (['cancelled','refunded'].includes(found.status)) throw err('This Numbers order is cancelled or refunded. Choose another order.',409);
    if (input.kind==='shipped') {
      const existing = await shipment(env, found.id);
      if (existing && existing.id!==recordId) throw duplicate(existing.id);
      const candidates = await legacyCandidates(env, found);
      if (candidates.length) throw err('An older shipment has this order number. Select it in the order search before creating another parcel.',409);
    }
    return {...input, numbers_order_id:found.id, customer:found.customer_name, reference:found.order_number,
      courier:({jnt:'J&T Express',lalamove:'Lalamove'}[found.fulfillment_method])||input.courier||'Other',
      tracking:input.tracking||found.tracking_number||''};
  }
  async function legacyCandidates(env, sourceOrder) {
    const rows = await stmt(env,`SELECT id,customer,reference,status,created_at FROM records
      WHERE kind='shipped' AND lower(trim(reference))=lower(?)
        AND json_extract(data,'$.numbers_order_id') IS NULL ORDER BY created_at DESC LIMIT 30`,sourceOrder.order_number).all();
    return rows.results;
  }
  async function search(env, url) {
    const id = url.searchParams.get('id');
    if (id && !idOK(id)) throw err('Invalid order ID.');
    const query = (url.searchParams.get('q')||'').trim().slice(0,150);
    const result = await lookup(env, query, id);
    for (const o of result.orders) o.shipment_id=(await shipment(env,o.id))?.id||null;
    if (id && result.orders[0]) result.existing_records=await legacyCandidates(env,result.orders[0]);
    return json(result);
  }
  async function link(env, req) {
    const d = await bodyJSON(req);
    if (!idOK(d.record_id)) throw err('Select the existing shipment.');
    const found = await order(env,d.order_id);
    const r = await stmt(env,'SELECT data,version FROM records WHERE id=?',d.record_id).first();
    if (!r) throw err('Shipment not found.',404);
    const record = JSON.parse(r.data);
    if (record.numbers_order_id===found.id) return json({record_id:record.id});
    if (record.numbers_order_id || record.kind!=='shipped' || record.reference.trim().toLowerCase()!==found.order_number.toLowerCase()) {
      throw err('Only an unlinked shipment with this exact order number can be connected.',409);
    }
    const existing = await shipment(env,found.id);
    if (existing) throw duplicate(existing.id);
    try {
      const changed=await stmt(env,`UPDATE records SET data=json_set(data,'$.numbers_order_id',?),version=version+1
        WHERE id=? AND version=? RETURNING id`,found.id,d.record_id,r.version).first();
      if (!changed) throw err('Shipment changed. Refresh before linking it.',409);
    } catch(e) {
      if (String(e).includes('UNIQUE')) throw duplicate((await shipment(env,found.id))?.id);
      throw e;
    }
    return json({record_id:d.record_id});
  }
  async function canReadOrder(env, s, id) {
    if (!idOK(id)) throw err('Invalid order ID.');
    const res=await supaFetch(env,s.token,'/rest/v1/orders?select=id&id=eq.'+encodeURIComponent(id)+'&limit=1');
    if (!res.ok) throw err('Could not verify access to this Numbers order.',503);
    if (!(await res.json()).length) throw err('Order not found or not accessible.',404);
  }
  async function packedAlerts(env,s,url) {
    await schema(env);
    const offset=Number(url.searchParams.get('offset')||0);
    if(!Number.isSafeInteger(offset)||offset<0)throw err('Invalid page.');
    const {results}=await stmt(env,`SELECT json_extract(data,'$.numbers_order_id') AS oid
      FROM records WHERE kind='shipped' AND json_extract(data,'$.numbers_order_id') IS NOT NULL
      AND EXISTS (SELECT 1 FROM json_each(records.data,'$.photos') p WHERE json_extract(p.value,'$.stage') IN ('original','parcel'))
      ORDER BY created_at DESC,id DESC LIMIT 50 OFFSET ?`,offset).all();
    const ids=results.map(x=>x.oid).filter(idOK);
    if(!ids.length)return json({orders:[],more:results.length===50});
    const resp=await supaFetch(env,s.token,'/rest/v1/orders?select=id,order_number,customer_name&status=not.in.(delivered,cancelled,refunded)&id=in.('+ids.join(',')+')');
    if(!resp.ok)throw err('Could not check Numbers order statuses.',503);
    const rows=new Map((await resp.json()).map(o=>[o.id,o]));
    return json({orders:ids.map(id=>rows.get(id)).filter(Boolean),more:results.length===50});
  }
  async function proofs(env, s, url) {
    await schema(env);
    const id=url.searchParams.get('order_id');
    await canReadOrder(env,s,id);
    const rows=await stmt(env,`SELECT data FROM records WHERE json_extract(data,'$.numbers_order_id')=? ORDER BY created_at,id`,id).all();
    // Send metadata only. The same private R2 objects are read through /bridge/photo.
    return json({records:rows.results.map(r=>JSON.parse(r.data))});
  }
  // Only server-verified attached parcel proof is forwarded. Never trust a browser-supplied flag.
  async function syncProofs(env, recordId=null) {
    const c=await config(env);
    if(!c?.connected_at||!env.SUPABASE_URL||!env.SUPABASE_ANON_KEY)return;
    const rows=await stmt(env,`SELECT r.id,r.data,r.version FROM records r
      LEFT JOIN numbers_proof_sync_v1 done ON done.record_id=r.id
      WHERE r.kind='shipped' AND json_extract(r.data,'$.numbers_order_id') IS NOT NULL
      AND (? IS NULL OR r.id=?)
      AND (done.record_id IS NULL OR done.version<r.version)
      AND NOT EXISTS(SELECT 1 FROM records m WHERE m.kind='missing'
        AND json_extract(m.data,'$.numbers_order_id')=json_extract(r.data,'$.numbers_order_id')
        AND m.status<>'resolved')
      AND EXISTS(SELECT 1 FROM json_each(r.data,'$.photos') p JOIN photos a ON a.path=json_extract(p.value,'$.path')
        WHERE a.record_id=r.id AND a.state='attached' AND json_extract(p.value,'$.stage') IN ('original','parcel','waybill'))
      ORDER BY r.created_at DESC,r.id LIMIT 20`,recordId,recordId).all();
    for(const row of rows.results){
      try{
        const record=JSON.parse(row.data);
        if(!idOK(record.numbers_order_id))continue;
        const attached=await stmt(env,`SELECT json_extract(p.value,'$.at') AS proof_at,json_extract(p.value,'$.staff') AS staff
          FROM records r,json_each(r.data,'$.photos') p JOIN photos a ON a.path=json_extract(p.value,'$.path')
          WHERE r.id=? AND a.record_id=r.id AND a.state='attached' AND json_extract(p.value,'$.stage') IN ('original','parcel','waybill')
          ORDER BY proof_at DESC LIMIT 1`,row.id).first();
        if(!attached?.proof_at||!Number.isFinite(Date.parse(attached.proof_at)))continue;
        const res=await fetch(String(env.SUPABASE_URL).replace(/\/$/,'')+'/rest/v1/rpc/dispatch_bridge_proof_v1',{
          method:'POST',signal:AbortSignal.timeout(5000),
          headers:{apikey:env.SUPABASE_ANON_KEY,Authorization:'Bearer '+env.SUPABASE_ANON_KEY,'Content-Type':'application/json','x-dispatch-key':c.secret},
          body:JSON.stringify({p_order_id:record.numbers_order_id,p_record_id:row.id,p_proof_at:attached.proof_at,p_staff:String(attached.staff||record.staff||'Staff').slice(0,200)})
        });
        if(!res.ok){console.warn('Numbers proof sync failed',res.status);continue;}
        await stmt(env,'INSERT INTO numbers_proof_sync_v1(record_id,version,synced_at) VALUES(?,?,?) ON CONFLICT(record_id) DO UPDATE SET version=max(version,excluded.version),synced_at=excluded.synced_at',row.id,row.version,at()).run();
      }catch(e){console.warn('Numbers proof sync retry pending',String(e).slice(0,120));}
    }
  }
  async function photo(env,s,url) {
    await schema(env);
    const path=url.searchParams.get('path')||'';
    const p=await stmt(env,`SELECT p.state,p.record_id,json_extract(r.data,'$.numbers_order_id') AS order_id
      FROM photos p JOIN records r ON r.id=p.record_id WHERE p.path=?`,path).first();
    if (!p?.order_id) throw err('Linked proof not found.',404);
    await canReadOrder(env,s,p.order_id);
    if (p.state==='deleted'||p.state==='deleting') throw err('Photo removed after the retention period. The shipment record is kept.',410);
    if (p.state!=='attached') throw err('Proof has not been saved.',403);
    const obj=await env.PHOTOS.get(path);
    if (!obj) throw err('Photo is unavailable.',404);
    return new Response(obj.body,{headers:{'Content-Type':'image/jpeg','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
  }
  return {schema,connect,status,search,link,prepareCreate,shipment,duplicate,packedAlerts,proofs,photo,syncProofs};
}
