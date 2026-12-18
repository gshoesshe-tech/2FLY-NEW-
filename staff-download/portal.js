'use strict';
const $=id=>document.getElementById(id);
const bucket='staff-apks', folder='v2', filename='2FLY-STAFF-v2-debug.apk', object=folder+'/'+filename;
const expected='88322f55062e5ce829731cb4687ca593e4714dead1059c91be4813279781f39b';
const cfg=window.__2FLY_CONFIG__;
const client=window.supabase.createClient(cfg.SUPABASE_URL,cfg.SUPABASE_ANON_KEY,{auth:{persistSession:false,autoRefreshToken:true,detectSessionInUrl:false}});
const say=t=>{$('message').textContent=t};
let role=null;
async function hash(blob){const bytes=await crypto.subtle.digest('SHA-256',await blob.arrayBuffer());return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')}
async function refresh(){ $('download').disabled=true; const {data,error}=await client.storage.from(bucket).list(folder,{search:filename}); if(error){$('availability').textContent='Download unavailable.';throw error;} const ready=data.some(f=>f.name===filename);$('availability').textContent=ready?'Approved V2 test APK available.':'No APK published yet.';$('download').disabled=!ready;return ready;}
$('login-form').addEventListener('submit',async e=>{e.preventDefault();$('sign-in').disabled=true;say('Signing in…');try{const {data,error}=await client.auth.signInWithPassword({email:$('email').value.trim(),password:$('password').value});$('password').value='';if(error)throw error;const p=await client.from('profiles').select('active,role').eq('user_id',data.user.id).single();if(p.error||!p.data?.active||!['owner','admin','staff'].includes(p.data.role)){await client.auth.signOut();throw Error('Active staff account required.');}role=p.data.role;$('login').hidden=true;$('release').hidden=false;$('owner').hidden=role!=='owner';say('');await refresh();}catch(err){say(err.message||'Unable to sign in.');}finally{$('sign-in').disabled=false;}});
$('download').addEventListener('click',async()=>{$('download').disabled=true;say('Preparing and verifying APK…');try{const {data,error}=await client.storage.from(bucket).download(object);if(error)throw error;if(await hash(data)!==expected)throw Error('APK checksum mismatch. Contact the owner.');const url=URL.createObjectURL(new Blob([data],{type:'application/vnd.android.package-archive'}));const a=document.createElement('a');a.href=url;a.download=filename;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);say('Download started. Open the APK from Downloads.');}catch(err){say(err.message||'Download failed.');}finally{$('download').disabled=false;}});
$('publish').addEventListener('click',async()=>{if(role!=='owner')return;const f=$('file').files[0];if(!f){say('Choose the extracted APK first.');return;}$('publish').disabled=true;say('Verifying APK…');try{if(f.size>25000000||await hash(f)!==expected)throw Error('Not the verified V2 APK. No file was published.');const {error}=await client.storage.from(bucket).upload(object,f,{contentType:'application/vnd.android.package-archive',upsert:false});if(error)throw error;say('V2 APK published.');$('file').value='';await refresh();}catch(err){say(err.message||'Upload failed.');}finally{$('publish').disabled=false;}});
$('logout').addEventListener('click',async()=>{await client.auth.signOut({scope:'local'});location.reload();});

$('download-pos').addEventListener('click', async () => {
  if (!role) return;
  const button = $('download-pos'), status = $('pos-status');
  const name = '2FLY-POS-v1.3.apk';
  button.disabled = true;
  status.textContent = 'Verifying POS download…';
  try {
    const { data, error } = await client.from('staff_pos_downloads')
      .select('apk_base64').eq('filename', name).single();
    if (error) throw error;
    const bytes = Uint8Array.from(atob(data.apk_base64), c => c.charCodeAt(0));
    const file = new Blob([bytes], { type: 'application/vnd.android.package-archive' });
    if (await hash(file) !== 'd8aa788330022fd37377a4d4e63469ab9152bda0f311daa75a961dc1d46d792c')
      throw Error('POS file verification failed. Contact the owner.');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(file);
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    status.textContent = 'Open 2FLY-POS-v1.3.apk from Downloads to install.';
  } catch (err) {
    status.textContent = err.message || 'Please sign in again and retry.';
  } finally { button.disabled = false; }
});
