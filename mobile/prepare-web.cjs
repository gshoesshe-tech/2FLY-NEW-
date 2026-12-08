const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const out = path.join(__dirname, 'www');
const files = fs.readdirSync(root, { withFileTypes: true }).filter(f => f.isFile() && /\.(html|js|css)$/.test(f.name));
for (const name of ['index.html','config.js','common.js','packing.js','payments.html','waybill.html','notebook.html','notebook.js','legacy.html','legacy.js','orderpage.html','ai-orders.js']) {
  if (!files.some(f => f.name === name)) throw Error('Missing web asset: '+name);
}
const config = fs.readFileSync(path.join(root,'config.js'),'utf8');
if (!config.includes('yzzqhenrbzapnpsgwngu') || /sb_secret_|service_role/i.test(config)) throw Error('Unexpected or privileged backend configuration');
const jwt = config.match(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
if (jwt && JSON.parse(Buffer.from(jwt[0].split('.')[1], 'base64url')).role !== 'anon') throw Error('Non-anon JWT');
fs.rmSync(out,{recursive:true,force:true}); fs.mkdirSync(out,{recursive:true});
for (const f of files) fs.copyFileSync(path.join(root,f.name),path.join(out,f.name));
const common = path.join(out,'common.js');
let s=fs.readFileSync(common,'utf8');
const marker="      ['packing','./packing.html','◇','Packing',canPacking],";
if (!s.includes(marker)) throw Error('Mobile navigation changed; inspect before building');
s=s.replace(marker,"      ['payments','./payments.html','₱','Payments',can('confirm_payments') || isManagement()],\n"+marker);
const versionMarker='<strong>2FLY STAFF</strong><small>';
if(!s.includes(versionMarker)) throw Error('Missing More menu version marker');
s=s.replace(versionMarker,'<strong>2FLY STAFF · v2.0.0</strong><small>');
fs.writeFileSync(common,s);
const packing=fs.readFileSync(path.join(out,'packing.js'),'utf8');
if(!packing.includes('Payment must be fully verified before packing starts.') || !packing.includes('v_current_ops_orders_v1')) throw Error('Packing safety or current ops source missing');
if(!fs.readFileSync(path.join(out,'notebook.js'),'utf8').includes('v_current_notebook_records_v1')) throw Error('Notebook current ops source missing');
const css=path.join(out,'styles.css');
fs.appendFileSync(css,'\n/* Android-only navigation fit */\n.mobile-bottom-nav { grid-template-columns: repeat(auto-fit, minmax(0, 1fr)); }\n.mobile-bottom-nav > * { min-width: 0; }\n.mobile-bottom-nav small { font-size: 10px; }\n');
console.log('Packaged '+files.length+' web assets; production source unchanged.');
