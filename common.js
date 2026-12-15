(() => {
  'use strict';

  const cfg = window.__2FLY_CONFIG__ || {};
  const $ = (id) => document.getElementById(id);
  const $$ = (selector) => Array.from(document.querySelectorAll(selector));
  const esc = (value) => String(value ?? '').replace(/[&<>'"]/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
  }[char]));
  const money = (value) => `₱${Number(value || 0).toLocaleString('en-PH', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2
  })}`;
  const num = (value) => Number(value || 0);
  const today = () => {
    const date = new Date();
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  };
  const monthKey = () => today().slice(0, 7);
  const isoDate = (value) => value ? String(value).slice(0, 10) : '';
  const addDays = (dateText, days) => {
    const base = new Date(`${isoDate(dateText)}T00:00:00`);
    if (Number.isNaN(base.getTime())) return '';
    base.setDate(base.getDate() + Number(days || 0));
    return `${base.getFullYear()}-${String(base.getMonth() + 1).padStart(2, '0')}-${String(base.getDate()).padStart(2, '0')}`;
  };
  const daysBetween = (fromValue, toValue = today()) => {
    const from = new Date(`${isoDate(fromValue)}T00:00:00`);
    const to = new Date(`${isoDate(toValue)}T00:00:00`);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return 0;
    return Math.max(0, Math.floor((to - from) / 86400000));
  };
  const dateInRange = (value, start, end) => {
    const date = isoDate(value);
    if (!date) return false;
    if (start && date < start) return false;
    if (end && date > end) return false;
    return true;
  };
  const presetRange = (preset) => {
    const current = today();
    const date = new Date(`${current}T00:00:00`);
    if (preset === 'all') return { start: '', end: '' };
    if (preset === 'today') return { start: current, end: current };
    if (preset === 'yesterday') { const day = addDays(current, -1); return { start: day, end: day }; }
    if (preset === 'last7') return { start: addDays(current, -6), end: current };
    if (preset === 'last30') return { start: addDays(current, -29), end: current };
    if (preset === 'last90') return { start: addDays(current, -89), end: current };
    if (preset === 'this_week') {
      const mondayOffset = (date.getDay() + 6) % 7;
      return { start: addDays(current, -mondayOffset), end: current };
    }
    if (preset === 'this_month') return { start: `${current.slice(0, 7)}-01`, end: current };
    return { start: '', end: '' };
  };
  const formatDate = (value) => {
    if (!value) return '—';
    const raw = String(value).slice(0, 10);
    const date = new Date(`${raw}T00:00:00`);
    return Number.isNaN(date.getTime()) ? raw : date.toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' });
  };
  const formatDateTime = (value) => {
    if (!value) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString('en-PH', {
      timeZone: 'Asia/Manila', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit'
    });
  };
  const normalizeCategoryLabel = (value) => String(value || '').trim().toUpperCase().replace(/\s+/g, ' ');
  let toastTimer;

  const fullPermissions = {
    create_orders: true,
    edit_orders: true,
    confirm_payments: true,
    update_tracking: true,
    manage_inventory: true,
    view_daily_summary: true,
    manage_settings: true
  };

  const state = {
    supa: null,
    session: null,
    profile: null,
    role: 'none',
    permissions: {},
    dailySettings: null,
    products: [],
    productByCode: new Map(),
    categories: [],
    categoryById: new Map(),
    aliasToCategory: new Map(),
    accounts: [],
    settings: null
  };

  function toast(message, error = false) {
    let element = $('toast');
    if (!element) {
      element = document.createElement('div');
      element.id = 'toast';
      element.className = 'toast';
      document.body.appendChild(element);
    }
    element.textContent = message;
    element.classList.toggle('error', error);
    element.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => element.classList.remove('show'), 2600);
  }

  function fail(error, prefix = '') {
    const message = error?.message || String(error || 'Unknown error');
    console.error(prefix, message, error);
    toast(`${prefix ? `${prefix}: ` : ''}${message}`, true);
  }

  function setLoading(button, loading, label) {
    if (!button) return;
    if (loading) {
      button.dataset.oldLabel = button.textContent;
      button.disabled = true;
      button.textContent = label || 'Saving…';
    } else {
      button.disabled = false;
      button.textContent = button.dataset.oldLabel || button.textContent;
    }
  }

  async function sha256(text) {
    const bytes = new TextEncoder().encode(text);
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(hash)).map((byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  function isManagement() {
    return ['owner', 'admin'].includes(state.role);
  }

  function isOwner() {
    return state.role === 'owner';
  }

  function can(permission) {
    return Boolean(state.permissions?.[permission]);
  }

  const statusLabels = {
    draft: 'Awaiting Payment',
    payment_review: 'Payment Review',
    confirmed: 'Paid',
    waiting_stock: 'Waiting for Stock',
    ready_to_pack: 'Needs Packing',
    packing: 'Packing',
    ready_to_ship: 'Ready to Ship',
    shipped: 'Shipped',
    delivered: 'Delivered',
    cancelled: 'Cancelled',
    refunded: 'Refunded',
    unpaid: 'Unpaid',
    partial: 'Partially Paid',
    paid: 'Paid',
    overpaid: 'Overpaid',
    verified: 'Verified',
    submitted: 'For Verification',
    rejected: 'Rejected'
  };

  function statusLabel(value) {
    const key = String(value || '');
    return statusLabels[key] || key.replaceAll('_', ' ');
  }

  function statusPill(value) {
    const key = String(value || '');
    const success = ['paid', 'overpaid', 'ready_to_pack', 'ready_to_ship', 'delivered', 'verified', 'completed'];
    const warning = ['waiting_stock', 'partial', 'payment_review', 'packing', 'shipped', 'incoming', 'partially_received', 'submitted'];
    const danger = ['cancelled', 'refunded', 'unpaid', 'voided', 'rejected'];
    const className = success.includes(key) ? 'ok' : warning.includes(key) ? 'warn' : danger.includes(key) ? 'danger' : '';
    return `<span class="pill ${className}">${esc(statusLabel(key))}</span>`;
  }

  function accountOptions(includeBlank = true) {
    const blank = includeBlank ? '<option value="">Select account</option>' : '';
    return blank + state.accounts.map((account) => `<option value="${account.id}">${esc(account.name)}</option>`).join('');
  }

  function categoryOptions() {
    return state.categories.map((category) => `<option value="${esc(category.code)}">${esc(category.name)}</option>`).join('');
  }

  async function copyText(text, successMessage = 'Copied') {
    const value = String(text || '');
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      const input = document.createElement('textarea');
      input.value = value;
      document.body.appendChild(input);
      input.select();
      document.execCommand('copy');
      input.remove();
    }
    toast(successMessage);
  }

  function buildNavigation() {
    const nav = document.querySelector('.sidebar nav');
    if (!nav) return;
    const links = [
      ['dashboard', './dashboard.html', 'Dashboard', isManagement()],
      ['product-sales', './product-sales.html', 'Product Sales', can('view_daily_summary') || isManagement()],
      ['new-order', './new-order.html', 'New Order', can('create_orders')],
      ['ai-orders', './ai-orders.html', 'AI Order Intake', can('create_orders')],
      ['orders', './orderpage.html', 'Orders', can('create_orders') || can('edit_orders') || can('confirm_payments') || can('update_tracking') || isManagement()],
      ['orders-new', './orderpage.html?scope=new', 'Orders New Operation', can('create_orders') || can('edit_orders') || can('confirm_payments') || can('update_tracking') || isManagement()],
      ['payments', './payments.html', 'Payment Verification', can('confirm_payments') || isManagement()],
      ['waybill', './waybill.html', 'Tracking Monitor', can('update_tracking') || isManagement()],
      ['shipment-followups', './shipment-followups.html', 'Shipment Follow-ups', can('update_tracking') || isManagement()],
      ['ai-waybill', './ai-waybill.html', 'AI Waybill Intake', can('update_tracking') || isManagement()],
      ['todo', './todo.html', 'To Do', true],
      ['inventory', './inventory.html', 'Inventory', true],
      ['daily', './daily.html', 'Daily Summary', can('view_daily_summary')],
      ['settings', './settings.html', 'Settings', isOwner()],
    ];
    nav.innerHTML = links
      .filter(([, , , visible]) => visible)
      .map(([key, href, label]) => `<a href="${href}" data-nav="${key}" class="nav-btn">${label}</a>`)
      .join('');
  }

  async function refreshPackingNavCount() {
    const badge = document.querySelector('[data-packing-nav-count]');
    if (!badge || !(can('edit_orders') || isManagement())) return;
    try {
      const result = await state.supa
        .from('v_current_ops_orders_v1')
        .select('id', { count: 'exact', head: true })
        .in('status', ['confirmed', 'ready_to_pack', 'packing']);
      if (result.error) throw result.error;
      badge.textContent = Number(result.count || 0).toLocaleString();
      badge.title = `${Number(result.count || 0).toLocaleString()} order(s) in the packing workflow`;
    } catch (error) {
      console.warn('Packing Queue count unavailable:', error);
      badge.textContent = '•';
    }
  }

  async function cleanupLegacyDispatchWorker() {
    if (!('serviceWorker' in navigator)) return;
    try {
      const registrations = await navigator.serviceWorker.getRegistrations();
      for (const registration of registrations) {
        const script = registration.active?.scriptURL || registration.waiting?.scriptURL || registration.installing?.scriptURL || '';
        if (!script.endsWith('/dispatch-sw.js')) continue;
        const subscription = await registration.pushManager?.getSubscription?.();
        if (subscription) await subscription.unsubscribe().catch(() => {});
        await registration.unregister();
      }
    } catch (error) {
      console.warn('Legacy Dispatch service worker cleanup skipped:', error);
    }
  }

  function applyPermissionVisibility() {
    $$('.management-only').forEach((element) => element.classList.toggle('hidden', !isManagement()));
    $$('.owner-only').forEach((element) => element.classList.toggle('hidden', !isOwner()));
    const map = {
      'perm-create-orders': 'create_orders',
      'perm-edit-orders': 'edit_orders',
      'perm-confirm-payments': 'confirm_payments',
      'perm-update-tracking': 'update_tracking',
      'perm-manage-inventory': 'manage_inventory',
      'perm-view-summary': 'view_daily_summary',
      'perm-manage-settings': 'manage_settings'
    };
    Object.entries(map).forEach(([className, permission]) => {
      $$(`.${className}`).forEach((element) => element.classList.toggle('hidden', !can(permission)));
    });
  }

  function defaultLandingPage() {
    if (isManagement()) return './dashboard.html';
    if (can('create_orders')) return './new-order.html';
    if (can('edit_orders') || can('confirm_payments')) return './orderpage.html?scope=new';
    if (can('update_tracking')) return './waybill.html';
    if (can('view_daily_summary')) return './daily.html';
    return './todo.html';
  }

  function enforcePageAccess() {
    const required = document.body.dataset.requiredRole || 'team';
    if (required === 'management' && !isManagement()) {
      location.replace(defaultLandingPage());
      return false;
    }
    if (required === 'owner' && !isOwner()) {
      location.replace(defaultLandingPage());
      return false;
    }
    const permission = document.body.dataset.requiredPermission;
    if (permission && !can(permission)) {
      location.replace(defaultLandingPage());
      return false;
    }
    return true;
  }

  async function loadBaseData() {
    const [categoriesResult, aliasesResult, productsResult, accountsResult, settingsResult, permissionsResult, dailySettingsResult] = await Promise.all([
      state.supa.from('inventory_categories').select('*').eq('active', true).order('name'),
      state.supa.from('category_aliases').select('*'),
      state.supa.from('products').select('*,inventory_categories(code,name)').eq('active', true).order('code'),
      state.supa.from('cash_accounts').select('*').eq('active', true).order('name'),
      state.supa.from('business_settings').select('*').eq('singleton', true).single(),
      state.supa.rpc('get_daily_ops_permissions_v14'),
      state.supa.from('daily_ops_settings_v14').select('*').eq('singleton', true).single()
    ]);

    const error = categoriesResult.error || aliasesResult.error || productsResult.error || settingsResult.error || permissionsResult.error || dailySettingsResult.error;
    if (error) throw error;
    if (accountsResult.error && isManagement()) throw accountsResult.error;

    state.categories = categoriesResult.data || [];
    state.products = productsResult.data || [];
    state.accounts = accountsResult.data || [];
    state.settings = settingsResult.data;
    state.dailySettings = dailySettingsResult.data;
    state.permissions = isManagement() ? { ...fullPermissions } : (permissionsResult.data || {});
    state.categoryById = new Map(state.categories.map((category) => [category.id, category]));
    state.productByCode = new Map(state.products.map((product) => [String(product.code).toUpperCase(), product]));
    state.aliasToCategory = new Map();
    (aliasesResult.data || []).forEach((alias) => state.aliasToCategory.set(normalizeCategoryLabel(alias.alias), state.categoryById.get(alias.category_id)));
    state.categories.forEach((category) => state.aliasToCategory.set(normalizeCategoryLabel(category.name), category));
  }

  function buildMobileShell() {
    if (document.querySelector('.mobile-app-header')) return;

    const active = document.body.dataset.page==="orders" && new URLSearchParams(location.search).get("scope")==="new" ? "orders-new" : document.body.dataset.page || '';
    const homeHref = defaultLandingPage();
    const canOrders = can('update_tracking') || can('create_orders') || can('edit_orders') || can('confirm_payments');
    const canPacking = can('edit_orders') || isManagement();
    const canShipment = can('update_tracking') || isManagement();

    const header = document.createElement('div');
    header.className = 'mobile-app-header';
    header.innerHTML = `
      <a class="mobile-brand" href="${homeHref}"><strong>2FLY</strong><span>STAFF</span></a>
      <div class="mobile-header-actions">
        <button type="button" class="mobile-icon-btn" data-mobile-refresh aria-label="Refresh">↻</button>
        <button type="button" class="mobile-profile-btn" data-mobile-more aria-label="Open menu">${esc((state.profile?.full_name || state.profile?.email || 'S').slice(0,1).toUpperCase())}</button>
      </div>`;
    document.body.appendChild(header);

    const items = [
      ['home',homeHref,'⌂','Home',true],
      ['orders','./orderpage.html','▤','Orders',canOrders],
      ['orders-new','./orderpage.html?scope=new','▤','Orders<br>New Operation',canOrders],
      ['waybill','./waybill.html','▱','Tracking',canShipment],
    ].filter(item=>item[4]);

    const bottom = document.createElement('nav');
    bottom.className='mobile-bottom-nav';
    bottom.innerHTML=items.map(([key,href,icon,label])=>`
      <a href="${href}" class="${active===key || (key==='home' && !['orders','orders-new','packing','waybill'].includes(active) && ((homeHref.includes('dashboard')&&active==='dashboard')||(homeHref.includes('new-order')&&active==='new-order')||(homeHref.includes('tracking')&&active==='tracking')||(homeHref.includes('daily')&&active==='daily')||(homeHref.includes('todo')&&active==='todo'))) ? 'active':''}">
        <span>${icon}</span><small>${label}</small>
      </a>`).join('')+`
      <button type="button" data-mobile-more><span>☰</span><small>More</small></button>`;
    bottom.style.setProperty('grid-template-columns','repeat('+(items.length+1)+',1fr)','important');
    const currentLabel=bottom.querySelector('a[href="./orderpage.html?scope=new"] small');
    if(currentLabel)currentLabel.style.cssText='white-space:normal;line-height:1.1;text-align:center';
    document.body.appendChild(bottom);

    const sheet=document.createElement('div');
    sheet.className='mobile-more-sheet hidden';
    const navLinks=Array.from(document.querySelectorAll('.sidebar nav a')).map(link=>`
      <a href="${link.getAttribute('href')}">${link.textContent.trim()}</a>`).join('');
    sheet.innerHTML=`
      <button class="mobile-sheet-backdrop" type="button" data-mobile-close aria-label="Close menu"></button>
      <section class="mobile-sheet-panel">
        <header><div><strong>2FLY STAFF</strong><small>${esc(state.profile?.full_name || state.profile?.email || '')}</small></div><button type="button" data-mobile-close>×</button></header>
        <div class="mobile-sheet-links">${navLinks}</div>
        <button type="button" class="btn danger mobile-logout-btn">Log out</button>
      </section>`;
    document.body.appendChild(sheet);

    const toggle=(show)=>sheet.classList.toggle('hidden',!show);
    document.querySelectorAll('[data-mobile-more]').forEach(btn=>btn.addEventListener('click',()=>toggle(true)));
    sheet.querySelectorAll('[data-mobile-close]').forEach(btn=>btn.addEventListener('click',()=>toggle(false)));
    header.querySelector('[data-mobile-refresh]')?.addEventListener('click',()=>window.dispatchEvent(new CustomEvent('twofly:refresh')));
    sheet.querySelector('.mobile-logout-btn')?.addEventListener('click',async()=>{
      await state.supa.auth.signOut();
      location.replace('./index.html');
    });
  }

  function buildOpsScopeBanner() {
    const page=document.body.dataset.page||'';
    if(!['dashboard','orders','payments','packing','waybill','notebook','tracking','todo'].includes(page)) return;
    if(page==='orders'&&new URLSearchParams(location.search).get('scope')!=='new')return;
    if(document.querySelector('.ops-scope-banner')) return;
    const topbar=document.querySelector('.topbar');
    if(!topbar) return;
    const banner=document.createElement('div');
    banner.className='ops-scope-banner';
    banner.innerHTML=`<div><span class="ops-scope-pill">NEW OPERATION</span><strong>Clean queue</strong><small>Orders encoded from Dec 8, 2026 onward. Older orders stay in Orders for manual updates.</small></div><a href="./orderpage.html">Orders</a>`;
    topbar.insertAdjacentElement('afterend',banner);
  }

  // Existing Dispatch bridge provides authenticated, linked packed-proof alerts.
  function initDispatchAlerts() {
    if(!(can('edit_orders')||can('update_tracking')||isManagement()))return;
    const holder=document.querySelector('.top-actions');if(!holder)return;
    const details=document.createElement('details'),summary=document.createElement('summary'),list=document.createElement('div');
    summary.className='btn';summary.textContent='Packed proof';list.className='card';list.style.cssText='max-height:280px;overflow:auto;min-width:240px;padding:10px;';
    details.append(summary,list);holder.append(details);
    let loading=false,previous=null;
    async function refresh(){
      if(loading||document.hidden)return;loading=true;
      try{
        const session=(await state.supa.auth.getSession()).data?.session;
        if(!session)return;
        const rows=new Map();let offset=0,more;
        do{
          const resp=await fetch('https://twofly-dispatch-photos.gshoeswho.workers.dev/integrated/bridge/packed-alerts?offset='+offset,{headers:{Authorization:'Bearer '+session.access_token},signal:AbortSignal.timeout(10000)});
          if(!resp.ok)throw Error('Dispatch alerts unavailable');
          const d=await resp.json();
          for(const o of d.orders||[])rows.set(o.id,o);
          offset+=50;more=d.more;
        }while(more&&offset<150);
        summary.textContent='Packed proof · '+rows.size+(more?' (recent)':'');
        const newly=[...rows.keys()].filter(id=>previous&&!previous.has(id));
        if(newly.length){toast(newly.length+' new packed proof'+(newly.length===1?'':'s')+' — open Packed proof to review.');window.dispatchEvent(new CustomEvent('twofly:dispatch-proof',{detail:{ids:newly}}));}
        previous=new Set(rows.keys());
        list.replaceChildren();
        if(!rows.size)list.textContent='No packed proof waiting for review.';
        for(const o of rows.values()){const p=document.createElement('p'),a=document.createElement('a');a.href='./orderpage.html?open='+encodeURIComponent(o.id);a.textContent=o.order_number+' · '+o.customer_name+' — View proof';p.append(a);list.append(p);}
        if(more){const p=document.createElement('p');p.textContent='Showing recent linked proofs; open Dispatch to review the remaining records.';list.append(p);}
      }catch{summary.textContent='Packed proof · unavailable';list.textContent='Dispatch alerts could not be loaded. Try refreshing the page.';}finally{loading=false;}
    }
    details.addEventListener('toggle',()=>{if(details.open)refresh();});
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
    window.addEventListener('twofly:refresh',refresh);
    refresh();setInterval(refresh,60000);
  }

  function initShell() {
    buildNavigation();
    buildMobileShell();
    if (!['orders','waybill'].includes(document.body.dataset.page)) buildOpsScopeBanner();
    if ($('userEmail')) $('userEmail').textContent = state.profile.full_name || state.profile.email || state.session.user.email || '—';
    if ($('userRole')) $('userRole').textContent = String(state.role).toUpperCase();
    const active = document.body.dataset.page==="orders" && new URLSearchParams(location.search).get("scope")==="new" ? "orders-new" : document.body.dataset.page;
    document.querySelectorAll('[data-nav]').forEach((link) => link.classList.toggle('active', link.dataset.nav === active));
    if ($('logoutBtn')) $('logoutBtn').addEventListener('click', async () => {
      await state.supa.auth.signOut();
      location.replace('./index.html');
    });
    if ($('refreshBtn')) $('refreshBtn').addEventListener('click', () => window.dispatchEvent(new CustomEvent('twofly:refresh')));
    applyPermissionVisibility();
    initDispatchAlerts();
  }

  async function init() {
    if (!window.supabase || !cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY || cfg.SUPABASE_URL.includes('YOUR_PROJECT')) {
      document.body.innerHTML = '<main class="auth-shell"><section class="auth-card"><h2>Configuration required</h2><p class="notice danger">Open config.js and paste the URL and anon key from the NEW Supabase project.</p></section></main>';
      throw new Error('Missing Supabase configuration');
    }

    state.supa = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
    const sessionResult = await state.supa.auth.getSession();
    if (sessionResult.error) throw sessionResult.error;
    const session = sessionResult.data.session;
    if (!session) {
      const target = location.pathname.split('/').pop() + location.search + location.hash;
      if (target && target !== 'index.html') sessionStorage.setItem('2fly.afterLogin', target);
      location.replace('./index.html');
      return state;
    }

    state.session = session;
    const profileResult = await state.supa.from('profiles').select('*').eq('user_id', session.user.id).single();
    if (profileResult.error) throw profileResult.error;
    if (!profileResult.data.active) throw new Error('This team account is inactive.');
    state.profile = profileResult.data;
    state.role = state.profile.role;

    await loadBaseData();
    if (!enforcePageAccess()) return state;
    initShell();
    refreshPackingNavCount();
    cleanupLegacyDispatchWorker();
    return state;
  }

  window.TwoFly = {
    state, $, $$, esc, money, num, today, monthKey, isoDate, addDays, daysBetween, dateInRange, presetRange, formatDate, formatDateTime,
    normalizeCategoryLabel, sha256, toast, fail, setLoading, isManagement,
    isOwner, can, statusLabel, statusPill, accountOptions, categoryOptions,
    copyText, ready: init()
  };
})();
