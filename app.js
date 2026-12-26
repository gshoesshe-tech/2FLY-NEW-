(() => {
  'use strict';
  const TF = window.TwoFly;
  const page = document.body.dataset.page || 'orders';
  const has = (id) => Boolean(TF.$(id));
  const isEntryPage = () => has('orderEntry');
  const isListPage = () => has('ordersTable');
  const newOperation = new URLSearchParams(location.search).get('scope')==='new';
  const orderListUrl = newOperation ? './orderpage.html?scope=new' : './orderpage.html';
  const closed = order => ['cancelled','refunded'].includes(order?.status);
  const closedLabel = order => order.status==='refunded'?'Refunded':'Cancelled';
  const isOldOrder = order => order?.ops_scope==='legacy';
  let dispatchDoneIds=new Set();
  function dispatchDone(order){
    return Boolean(order && !closed(order) && order.status!=='delivered' && dispatchDoneIds.has(order.id));
  }
  let ordersLoaded=false;
  let orderLoadVersion=0;
  const orderPageSize=50;
  let orderPage=0, lastFilterKey='', visibleOrders=[];
  let parsedItems = [];
  let orders = [];
  let activeOrder = null;
  let activeItems = [];
  let activePaymentRecords = [];
  let editingOrderId = null;
  let lastExpected = 0;
  let paymentDatesByOrder = new Map();
  let orderItemsByOrder = new Map();
  let fulfillmentStateByOrder = new Map();
  let fulfillmentShipmentsByOrder = new Map();
  let orderWorkflowTab = 'all';
  let photoActive={phase:'idle',ids:new Set(),checkedAt:null};
  let photoCompleted={phase:'idle',key:'',ids:new Set(),unknown:0,total:0};
  let photoActiveRequest=null, photoAuditGeneration=0;
  const completedPhotoLimit=100;
  const selectedOrderIds = new Set();
  const SAVED_FILTERS_KEY = '2fly.dailyOps.orderFilters.v1';

  function categoryCode(item) {
    return TF.state.categoryById.get(item?.category_id)?.code || item?.category_code || '';
  }

  function unitLabel(code, quantity) {
    if (code === 'EARRINGS') return quantity === 1 ? 'pair' : 'pairs';
    return 'pcs';
  }


  function isJnt(value) {
    const method = typeof value === 'string' ? value : value?.fulfillment_method;
    return String(method || '').toLowerCase() === 'jnt';
  }

  function hasFulfillment(value) {
    const method = typeof value === 'string' ? value : value?.fulfillment_method;
    return ['jnt', 'lalamove', 'walk_in'].includes(String(method || '').toLowerCase());
  }

  function fulfillmentText(value) {
    const method = typeof value === 'string' ? value : value?.fulfillment_method;
    if (method === 'jnt') return 'J&T';
    if (method === 'lalamove') return 'Lalamove';
    if (method === 'walk_in') return 'Walk-in / Pickup';
    return 'Not selected';
  }

  function needsTracking(order) {
    return isJnt(order) && ['ready_to_ship', 'shipped'].includes(order.status) && !String(order.tracking_number || '').trim();
  }

  function simpleStatus(order) {
    if (order?.status === 'delivered') return 'delivered';
    if (['packing', 'ready_to_ship', 'shipped'].includes(order?.status)) return 'processing';
    return 'pending';
  }

  function simpleStatusFromRaw(status) {
    if(closed({status}))return status;
    if (status === 'delivered') return 'delivered';
    if (['packing', 'ready_to_ship', 'shipped'].includes(status)) return 'processing';
    return 'pending';
  }

  function simpleStatusLabel(value) {
    if(closed({status:value}))return closedLabel({status:value});
    return value === 'delivered' ? 'Delivered' : value === 'processing' ? 'Processing' : 'Pending';
  }

  function simpleStatusPill(order) {
    const value = simpleStatus(order);
    const tone = value === 'delivered' ? 'ok' : value === 'processing' ? 'info' : 'warn';
    return `<span class="pill simple-order-status ${tone}">${simpleStatusLabel(value)}</span>`;
  }

  function fulfillmentBadge(value) {
    const method = typeof value === 'string' ? value : value?.fulfillment_method;
    const css = method === 'jnt' ? 'jnt' : method === 'lalamove' ? 'lalamove' : method === 'walk_in' ? 'walkin' : 'unselected';
    return `<span class="fulfillment-badge ${css}">${TF.esc(fulfillmentText(method))}</span>`;
  }

  function facebookUrl(value) {
    const raw = String(value || '').trim();
    if (!raw) return '';
    if (/^https?:\/\//i.test(raw)) return raw;
    if (/^(?:www\.)?(?:facebook\.com|m\.facebook\.com|fb\.com|messenger\.com)\//i.test(raw)) return `https://${raw}`;
    if (/^@?[a-z0-9.]+$/i.test(raw)) return `https://www.facebook.com/${raw.replace(/^@/, '')}`;
    return `https://www.facebook.com/search/top?q=${encodeURIComponent(raw)}`;
  }

  function facebookLink(value, label = 'Open Facebook') {
    const url = facebookUrl(value);
    if (!url) return '';
    return `<a class="btn small" href="${TF.esc(url)}" target="_blank" rel="noopener noreferrer">${TF.esc(label)}</a>`;
  }

  function isBusinessBundleLabel(value) {
    const label = TF.normalizeCategoryLabel(value);
    return label === 'BUSINESS BUNDLE' || label === 'BUSINESS BUNDLES';
  }

  function brandedShirtsCategory() {
    return TF.state.categories.find((category) =>
      category.code === 'BRANDED_SHIRTS' ||
      TF.normalizeCategoryLabel(category.name) === 'BRANDED SHIRTS'
    ) || TF.state.aliasToCategory.get('BRANDED SHIRTS') || null;
  }

  function expandedBundleQuantity(group) {
    const lines = group.items || [];
    if (!lines.length) return TF.num(group.quantity) * 10;
    return lines.reduce((sum, item) => {
      const sku = String(item.sku || '').toUpperCase();
      const piecesPerBundle = sku === 'FP20' ? 20 : 10;
      return sum + TF.num(item.quantity) * piecesPerBundle;
    }, 0);
  }

  function representativeProduct(categoryId, preferredSku = '') {
    const preferred = TF.state.productByCode.get(String(preferredSku || '').toUpperCase());
    if (preferred && preferred.category_id === categoryId) return preferred;
    return TF.state.products.find((product) => product.category_id === categoryId && product.active) || null;
  }

  function categoryOptions(selectedId = '') {
    return TF.state.categories.map((category) => `<option value="${TF.esc(category.id)}" ${category.id === selectedId ? 'selected' : ''}>${TF.esc(category.name)}</option>`).join('');
  }

  function summarizeStoredItems(items) {
    const grouped = new Map();
    (items || []).forEach((item) => {
      const category = TF.state.categoryById.get(item.category_id);
      const key = item.category_id || item.sku;
      const existing = grouped.get(key) || {
        category_id: item.category_id,
        category_code: category?.code || '',
        category: category?.name || item.product_name || item.sku,
        sku: item.sku,
        quantity: 0,
        line_total: 0,
        unit_price: 0
      };
      existing.quantity += TF.num(item.quantity);
      existing.line_total += TF.num(item.line_total ?? (TF.num(item.quantity) * TF.num(item.unit_price)));
      grouped.set(key, existing);
    });
    return [...grouped.values()].map((item) => ({
      ...item,
      unit_price: item.quantity > 0 ? item.line_total / item.quantity : 0
    }));
  }

  function fillBase() {
    if (has('paymentAccount')) TF.$('paymentAccount').innerHTML = TF.accountOptions(true);
    document.querySelectorAll('[data-new-payment-account]').forEach((select)=>{ select.innerHTML=TF.accountOptions(true); });
    document.querySelectorAll('[data-new-payment-date]').forEach((input)=>{ input.value=TF.today(); });
    if (has('addPaymentAccount')) TF.$('addPaymentAccount').innerHTML = TF.accountOptions(true);
    if (has('orderDate')) TF.$('orderDate').value = TF.today();
    if (has('paymentDate')) TF.$('paymentDate').value = TF.today();
    if (has('addPaymentDate')) TF.$('addPaymentDate').value = TF.today();
  }

  function parseOrder() {
    const raw = TF.$('orderPaste').value.trim();
    if (!raw) {
      TF.toast('Paste an order form first', true);
      return;
    }
    const lines = raw.split(/\r?\n/).map((line) => line.trim());
    const groups = [];
    const warnings = [];
    let current = null;
    const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const getField = (name) => {
      const regex = new RegExp(`^${escapeRegex(name)}\\s*:\\s*(.*)$`, 'i');
      const line = lines.find((value) => regex.test(value));
      return line ? line.match(regex)[1].trim() : '';
    };
    const getAnyField = (names) => names.map(getField).find(Boolean) || '';

    TF.$('orderCustomer').value = getField('Name');
    TF.$('orderPhone').value = getField('Phone');
    TF.$('orderFacebook').value = getAnyField([
      'Facebook Link / Profile', 'Facebook Link', 'Facebook Profile',
      'FB Link / Profile', 'FB Link', 'FB Profile', 'Messenger Link', 'Facebook'
    ]);
    TF.$('orderAddress').value = getField('Address');

    for (const line of lines) {
      const header = line.match(/^\[([^\]]+)\]$/);
      if (header) {
        current = { label: TF.normalizeCategoryLabel(header[1]), items: [], quantity: null, amount: null };
        groups.push(current);
        continue;
      }
      if (!current) continue;
      const item = line.match(/^[•*]\s*(.+?)\s+[–—-]\s*x\s*(\d+)\s*$/i);
      if (item) {
        current.items.push({ sku: item[1].replace(/\(\s*Size\s*:[^)]+\)/i, '').trim().toUpperCase(), quantity: Number(item[2]) });
        continue;
      }
      const quantity = line.match(/^Category Qty\s*:\s*(\d+)/i);
      if (quantity) current.quantity = Number(quantity[1]);
      const amount = line.match(/^Category Amount\s*:\s*₱?\s*([\d,]+(?:\.\d+)?)/i);
      if (amount) current.amount = Number(amount[1].replace(/,/g, ''));
    }

    const groupedCategories = new Map();
    groups.forEach((group) => {
      const bundleGroup = isBusinessBundleLabel(group.label);
      const category = bundleGroup ? brandedShirtsCategory() : TF.state.aliasToCategory.get(group.label);
      if (!category) {
        warnings.push(bundleGroup
          ? 'Branded Shirts category is required before Business Bundles can be converted.'
          : `Unknown category: ${group.label}`);
        return;
      }

      const itemQuantity = group.items.reduce((sum, item) => sum + item.quantity, 0);
      const totalQuantity = bundleGroup ? expandedBundleQuantity(group) : (group.quantity ?? itemQuantity);
      if (!bundleGroup && group.quantity !== null && itemQuantity > 0 && itemQuantity !== group.quantity) {
        warnings.push(`${group.label}: design lines total ${itemQuantity}, but Category Qty says ${group.quantity}. Category Qty was used.`);
      }
      if (bundleGroup) {
        const legacyFp20 = group.items.some((item) => String(item.sku || '').toUpperCase() === 'FP20');
        warnings.push(`Business Bundles converted to ${totalQuantity} Branded Shirts for inventory${legacyFp20 ? ' (FP20 kept as 20 shirts per bundle).' : ' (10 shirts per bundle).'}`);
      }
      if (!totalQuantity || totalQuantity <= 0) {
        warnings.push(`${group.label}: quantity is missing or zero.`);
        return;
      }

      const preferredSku = bundleGroup ? '' : (group.items.find((item) => {
        const product = TF.state.productByCode.get(item.sku);
        return product?.category_id === category.id;
      })?.sku || '');
      const product = representativeProduct(category.id, preferredSku);
      if (!product) {
        warnings.push(`${category.name}: no active product is available internally for saving.`);
        return;
      }

      let amount = group.amount;
      if (amount === null) {
        const designTotal = group.items.reduce((sum, item) => {
          const design = TF.state.productByCode.get(item.sku);
          return sum + item.quantity * TF.num(design?.default_sell_price);
        }, 0);
        amount = designTotal || totalQuantity * TF.num(product.default_sell_price);
      }

      const existing = groupedCategories.get(category.id) || {
        category_id: category.id,
        category_code: category.code,
        category: category.name,
        sku: product.code,
        quantity: 0,
        amount: 0
      };
      existing.quantity += totalQuantity;
      existing.amount += TF.num(amount);
      groupedCategories.set(category.id, existing);
    });

    const result = [...groupedCategories.values()].map((item) => ({
      category_id: item.category_id,
      category_code: item.category_code,
      category: item.category,
      sku: item.sku,
      quantity: item.quantity,
      unit_price: item.quantity > 0 ? item.amount / item.quantity : 0,
      name: item.category
    }));

    const totalLine = lines.find((line) => /^Total Amount\s*:/i.test(line));
    const shownTotal = totalLine ? Number((totalLine.match(/₱?\s*([\d,]+(?:\.\d+)?)/) || [])[1]?.replace(/,/g, '') || 0) : 0;
    const calculated = result.reduce((sum, item) => sum + item.quantity * item.unit_price, 0);
    if (shownTotal && Math.abs(shownTotal - calculated) > 0.02) warnings.push(`Order form total is ${TF.money(shownTotal)}, while category totals equal ${TF.money(calculated)}.`);

    parsedItems = result;
    renderItems();
    TF.$('paymentAmount').value = String(calculated + shippingFee());
    lastExpected = calculated + shippingFee();
    TF.$('parseWarnings').innerHTML = warnings.length
      ? warnings.map((warning) => `• ${TF.esc(warning)}`).join('<br>')
      : 'Order form recognized. Customer details were filled automatically and designs were combined into category totals.';
    TF.$('parseWarnings').classList.remove('hidden');
  }

  function renderItems() {
    TF.$('parsedItemsBody').innerHTML = parsedItems.map((item, index) => {
      const category = TF.state.categoryById.get(item.category_id);
      return `<tr>
        <td><select data-field="category_id" data-index="${index}"><option value="">Select category</option>${categoryOptions(item.category_id)}</select></td>
        <td><input data-field="quantity" data-index="${index}" type="number" min="1" step="1" value="${TF.num(item.quantity)}"><small>${unitLabel(category?.code || item.category_code, TF.num(item.quantity))}</small></td>
        <td><input data-field="unit_price" data-index="${index}" type="number" min="0" step="0.01" value="${TF.num(item.unit_price).toFixed(2)}"></td>
        <td><strong>${TF.money(TF.num(item.quantity) * TF.num(item.unit_price))}</strong></td>
        <td><button class="btn danger small" data-remove="${index}">Remove</button></td>
      </tr>`;
    }).join('') || '<tr><td colspan="5" class="empty">Paste an order form or add a category.</td></tr>';
    updateTotals();
  }

  function editItem(event) {
    const index = Number(event.target.dataset.index);
    const field = event.target.dataset.field;
    if (!Number.isInteger(index) || !field || !parsedItems[index]) return;
    let value = event.target.value;
    if (['quantity', 'unit_price'].includes(field)) value = Number(value || 0);
    parsedItems[index][field] = value;
    if (field === 'category_id') {
      const category = TF.state.categoryById.get(value);
      const product = representativeProduct(value);
      Object.assign(parsedItems[index], {
        category_id: value,
        category_code: category?.code || '',
        category: category?.name || '',
        sku: product?.code || '',
        name: category?.name || ''
      });
      if (!parsedItems[index].unit_price) parsedItems[index].unit_price = Number(product?.default_sell_price || 0);
    }
    renderItems();
  }

  function productTotal() {
    return parsedItems.reduce((sum, item) => sum + TF.num(item.quantity) * TF.num(item.unit_price), 0);
  }

  function shippingFee() {
    return TF.$('fulfillmentMethod').value === 'jnt' ? TF.num(TF.$('shippingFee').value) : 0;
  }

  function updateConditions() {
    const jnt = TF.$('fulfillmentMethod').value === 'jnt';
    TF.$('shippingFee').disabled = !jnt;
    TF.$('courierCost').disabled = !jnt;
    if (!jnt) {
      TF.$('shippingFee').value = '0';
      TF.$('courierCost').value = '';
    }
    TF.$('releaseDateWrap').classList.toggle('hidden', TF.$('orderType').value !== 'made_to_order');
    updateTotals(true);
  }

  function updateTotals(syncPayment = false) {
    const products = productTotal();
    const shipping = shippingFee();
    const expected = products + shipping;
    TF.$('orderProductTotal').textContent = TF.money(products);
    TF.$('orderShippingTotal').textContent = TF.money(shipping);
    TF.$('orderExpectedTotal').textContent = TF.money(expected);
    TF.$('parsedSummary').textContent = `${parsedItems.length} categories • ${parsedItems.reduce((sum, item) => sum + TF.num(item.quantity), 0)} pieces • ${TF.money(products)}`;
    if (syncPayment) {
      const current = TF.num(TF.$('paymentAmount').value);
      if (!current || Math.abs(current - lastExpected) < 0.02) TF.$('paymentAmount').value = expected.toFixed(2);
    }
    lastExpected = expected;
    refreshNewOrderPaymentSummary();
  }

  async function compressPaymentProof(file) {
    if (!file || file.type === 'application/pdf' || !String(file.type || '').startsWith('image/')) return file;
    if (file.size <= 450000 || !('createImageBitmap' in window)) return file;
    let bitmap;
    try {
      bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) return file;
      let best = null;
      for (const longest of [1800, 1600, 1400, 1200]) {
        const scale = Math.min(1, longest / Math.max(bitmap.width, bitmap.height));
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        for (const quality of [0.84, 0.76, 0.68]) {
          const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
          if (!blob) continue;
          if (!best || blob.size < best.size) best = blob;
          if (blob.size <= 450000) break;
        }
        if (best && best.size <= 450000) break;
      }
      if (!best || best.size >= file.size) return file;
      const base = file.name.replace(/\.[^.]+$/, '') || 'payment-proof';
      return new File([best], `${base}.jpg`, { type: 'image/jpeg', lastModified: Date.now() });
    } catch (error) {
      console.warn('Payment proof compression skipped:', error);
      return file;
    } finally {
      if (bitmap?.close) bitmap.close();
    }
  }

  async function uploadProof(input) {
    const original = input.files?.[0];
    if (!original) return '';
    const file = await compressPaymentProof(original);
    if (file.size > 8 * 1024 * 1024) throw new Error('Payment proof is too large. Use a screenshot or file below 8 MB.');
    const safe = file.name.replace(/[^a-zA-Z0-9._-]/g, '-');
    const path = `${TF.state.session.user.id}/${TF.today()}/${crypto.randomUUID()}-${safe}`;
    const result = await TF.state.supa.storage.from('payment-proofs').upload(path, file, {
      contentType: file.type || 'application/octet-stream',
      upsert: false
    });
    if (result.error) throw result.error;
    return path;
  }

  function validateItems() {
    if (!parsedItems.length) throw new Error('Add at least one category.');
    for (const item of parsedItems) {
      const category = TF.state.categoryById.get(item.category_id);
      const product = representativeProduct(item.category_id, item.sku);
      if (!category) throw new Error('Select a valid category.');
      if (!product) throw new Error(`${category.name} is not configured for order saving.`);
      item.sku = product.code;
      item.category = category.name;
      item.category_code = category.code;
      if (TF.num(item.quantity) <= 0) throw new Error(`Invalid quantity for ${category.name}`);
      if (TF.num(item.unit_price) < 0) throw new Error(`Invalid unit price for ${category.name}`);
    }
    if (!TF.$('orderCustomer').value.trim()) throw new Error('Customer name is required.');
    if (TF.$('orderType').value === 'made_to_order' && !TF.$('expectedReleaseDate').value) throw new Error('Made-to-order needs an expected release date.');
  }

  async function duplicateWarning(fingerprint) {
    const result = await TF.state.supa.rpc('check_duplicate_order_v14', {
      p_phone: TF.$('orderPhone').value.trim(),
      p_customer_name: TF.$('orderCustomer').value.trim(),
      p_total_due: productTotal() + shippingFee(),
      p_order_date: TF.$('orderDate').value || TF.today(),
      p_form_fingerprint: fingerprint
    });
    if (result.error) throw result.error;
    const matches = result.data || [];
    if (!matches.length) return true;
    const list = matches.map((order) => `${order.order_number} — ${order.customer_name} — ${TF.money(order.total_due)} — ${order.order_date}`).join('\n');
    return window.confirm(`Possible duplicate order found:\n\n${list}\n\nSave this order anyway?`);
  }

  function activateNewOrderPaymentTab(slot){
    document.querySelectorAll('[data-new-payment-tab]').forEach((button)=>button.classList.toggle('active',Number(button.dataset.newPaymentTab)===slot));
    document.querySelectorAll('[data-new-payment-panel]').forEach((panel)=>panel.classList.toggle('hidden',Number(panel.dataset.newPaymentPanel)!==slot));
  }

  function newOrderPaymentSlot(slot){
    if(slot===1){
      return {
        slot,
        date:TF.$('paymentDate')?.value||TF.today(),
        amount:TF.num(TF.$('paymentAmount')?.value),
        method:TF.$('paymentMethod')?.value||'gcash',
        account:TF.$('paymentAccount')?.value||'',
        reference:TF.$('paymentReference')?.value.trim()||'',
        proofInput:TF.$('paymentProof')
      };
    }
    const panel=document.querySelector(`[data-new-payment-panel="${slot}"]`);
    if(!panel) return null;
    return {
      slot,
      date:panel.querySelector('[data-new-payment-date]')?.value||TF.today(),
      amount:TF.num(panel.querySelector('[data-new-payment-amount]')?.value),
      method:panel.querySelector('[data-new-payment-method]')?.value||'gcash',
      account:panel.querySelector('[data-new-payment-account]')?.value||'',
      reference:panel.querySelector('[data-new-payment-reference]')?.value.trim()||'',
      proofInput:panel.querySelector('[data-new-payment-proof]')
    };
  }

  function newOrderFilledPayments(){
    return [1,2,3,4,5].map(newOrderPaymentSlot).filter((slot)=>slot&&(
      slot.amount>0||slot.account||slot.reference||slot.proofInput?.files?.length
    ));
  }

  function refreshNewOrderPaymentSummary(){
    if(!has('newOrderPaymentSummary')) return;
    const rows=newOrderFilledPayments();
    const total=rows.reduce((sum,row)=>sum+TF.num(row.amount),0);
    TF.$('newOrderPaymentCount').textContent=`${rows.length}/5 filled`;
    TF.$('newOrderPaymentSummary').innerHTML=
      `<div><span>Order total</span><strong>${TF.money(productTotal()+shippingFee())}</strong></div>`+
      `<div><span>Payments entered</span><strong>${TF.money(total)}</strong></div>`+
      `<div><span>Remaining after entered payments</span><strong>${TF.money(Math.max(productTotal()+shippingFee()-total,0))}</strong></div>`;
  }

  function validatePaymentSubmission(method, accountId, reference, proofFile, amount) {
    if (TF.num(amount) <= 0) throw new Error('Enter the amount sent.');
    if (!accountId) throw new Error('Select the account where the customer says the payment entered.');
    if (method === 'gcash' && !String(reference || '').trim()) throw new Error('GCash reference number is required.');
    if (method === 'gcash' && !proofFile) throw new Error('Upload the GCash payment proof.');
  }

  async function saveOrder(submitPayment) {
    const button = submitPayment ? TF.$('saveSubmitBtn') : TF.$('saveAwaitingBtn');
    TF.setLoading(button, true, submitPayment ? 'Submitting…' : 'Saving…');
    try {
      validateItems();
      const paymentSlots = submitPayment ? newOrderFilledPayments() : [];
      if (submitPayment && !paymentSlots.length) throw new Error('Fill at least one payment tab first.');
      if (paymentSlots.length > 5) throw new Error('Maximum 5 payment records per order.');
      for(const slot of paymentSlots) validatePaymentSubmission(slot.method,slot.account,slot.reference,slot.proofInput?.files?.[0],slot.amount);
      const raw = TF.$('orderPaste').value.trim();
      const fingerprint = raw ? await TF.sha256(raw) : await TF.sha256(JSON.stringify({ phone: TF.$('orderPhone').value, date: TF.$('orderDate').value, items: parsedItems, total: productTotal() + shippingFee() }));
      if (!(await duplicateWarning(fingerprint))) return;
      const order = {
        raw_order_form: raw,
        form_fingerprint: fingerprint,
        customer_name: TF.$('orderCustomer').value.trim(),
        phone: TF.$('orderPhone').value.trim(),
        facebook_profile: TF.$('orderFacebook').value.trim(),
        address: TF.$('orderAddress').value.trim(),
        order_type: TF.$('orderType').value,
        fulfillment_method: TF.$('fulfillmentMethod').value,
        order_date: TF.$('orderDate').value || TF.today(),
        expected_release_date: TF.$('expectedReleaseDate').value || null,
        shipping_fee_due: shippingFee(),
        actual_courier_cost: TF.$('fulfillmentMethod').value === 'jnt' && TF.$('courierCost').value.trim() !== '' ? TF.num(TF.$('courierCost').value) : 0,
        notes: TF.$('orderNotes').value.trim()
      };
      const items = parsedItems.map((item) => ({
        sku: String(item.sku).toUpperCase(),
        size: String(item.size || '').toUpperCase(),
        quantity: TF.num(item.quantity),
        unit_price: TF.num(item.unit_price)
      }));
      let result;
      let savedOrderId='';
      let savedOrderNumber='';
      let submittedCount=0;
      let paymentErrors=[];

      if(submitPayment){
        const first=paymentSlots[0];
        const firstProof=await uploadProof(first.proofInput);
        const firstPayment={
          payment_date:first.date||TF.today(),
          amount:TF.num(first.amount),
          payment_method:first.method,
          cash_account_id:first.account,
          reference_number:first.reference,
          proof_storage_path:firstProof,
          notes:null
        };
        result=await TF.state.supa.rpc('create_order_with_payment_submission_v16',{p_order:order,p_items:items,p_payment:firstPayment});
        if(result.error) throw result.error;
        savedOrderId=result.data?.order_id||'';
        savedOrderNumber=result.data?.order_number||'';
        submittedCount=1;

        for(const slot of paymentSlots.slice(1)){
          try{
            const proofPath=await uploadProof(slot.proofInput);
            const extra=await TF.state.supa.rpc('submit_order_payment_v16',{
              p_order_id:savedOrderId,
              p_payment_date:slot.date||TF.today(),
              p_amount:TF.num(slot.amount),
              p_payment_method:slot.method,
              p_cash_account_id:slot.account,
              p_reference_number:slot.reference,
              p_proof_storage_path:proofPath,
              p_notes:null
            });
            if(extra.error) throw extra.error;
            submittedCount+=1;
          }catch(error){
            paymentErrors.push(`Payment ${slot.slot}: ${error.message||error}`);
          }
        }
        if(paymentErrors.length){
          console.warn('Some New Order payments were not submitted',paymentErrors);
          TF.toast(`Order saved. ${submittedCount} payment(s) submitted; ${paymentErrors.length} need manual retry from Orders.`,true);
        }
      }else{
        result=await TF.state.supa.rpc('create_daily_order_v14',{p_order:order,p_items:items,p_payment:null,p_confirm_payment:false});
        if(result.error) throw result.error;
        savedOrderId=result.data?.order_id||'';
        savedOrderNumber=result.data?.order_number||'';
      }
      if(submitPayment){
        if(paymentErrors.length) TF.toast(`Order saved. ${submittedCount} payment(s) submitted; ${paymentErrors.length} need manual retry from Orders.`,true);
        else TF.toast(`Order saved and ${submittedCount} payment${submittedCount===1?'':'s'} sent for verification`);
      }else{
        TF.toast('Order saved as Awaiting Payment');
      }
      resetForm();
      if (has('orderSaveSuccess')) {
        TF.$('orderEntry').classList.add('hidden');
        TF.$('orderSaveSuccess').classList.remove('hidden');
        TF.$('savedOrderMessage').textContent = savedOrderNumber
          ? `${savedOrderNumber} is now recorded.${paymentErrors.length ? ' Some extra payment tabs need to be retried from Orders.' : ''}`
          : 'The order is now recorded.';
        TF.$('viewSavedOrderBtn').href = savedOrderId ? `./orderpage.html?open=${encodeURIComponent(savedOrderId)}` : './orderpage.html';
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } else {
        await loadOrders();
        if (savedOrderId && has('orderDialog')) await openOrder(savedOrderId);
      }
    } catch (error) {
      TF.fail(error, 'Order not saved');
    } finally {
      TF.setLoading(button, false);
    }
  }

  function resetForm() {
    if (!isEntryPage()) return;
    editingOrderId = null;
    if (has('orderSaveSuccess')) TF.$('orderSaveSuccess').classList.add('hidden');
    TF.$('orderEntry').classList.remove('hidden');
    parsedItems = [];
    ['orderPaste', 'orderCustomer', 'orderPhone', 'orderFacebook', 'orderAddress', 'orderNotes', 'paymentReference'].forEach((id) => { TF.$(id).value = ''; });
    TF.$('paymentProof').value = '';
    document.querySelectorAll('[data-new-payment-panel]').forEach((panel)=>{
      if(panel.dataset.newPaymentPanel==='1') return;
      panel.querySelectorAll('input').forEach((input)=>{ if(input.type==='date') input.value=TF.today(); else input.value=''; });
      panel.querySelectorAll('select').forEach((select)=>{ if(select.hasAttribute('data-new-payment-method')) select.value='gcash'; else select.value=''; });
    });
    if(has('newOrderPaymentTabs')) activateNewOrderPaymentTab(1);
    refreshNewOrderPaymentSummary();
    TF.$('orderDate').value = TF.today();
    TF.$('paymentDate').value = TF.today();
    TF.$('orderType').value = 'regular';
    TF.$('fulfillmentMethod').value = 'unselected';
    TF.$('expectedReleaseDate').value = '';
    TF.$('shippingFee').value = '0';
    TF.$('courierCost').value = '';
    TF.$('paymentAmount').value = '';
    TF.$('parseWarnings').classList.add('hidden');
    TF.$('editOrderBanner').classList.add('hidden');
    TF.$('saveAwaitingBtn').classList.remove('hidden');
    TF.$('saveSubmitBtn').classList.toggle('hidden', !TF.can('create_orders'));
    TF.$('saveEditBtn').classList.add('hidden');
    ['paymentDate', 'paymentAmount', 'paymentMethod', 'paymentAccount', 'paymentReference', 'paymentProof', 'orderDate'].forEach((id) => { TF.$(id).disabled = false; });
    document.querySelectorAll('[data-new-payment-panel] input,[data-new-payment-panel] select').forEach((el)=>{el.disabled=false;});
    renderItems();
    updateConditions();
  }

  async function startEdit(order) {
    if(closed(order))throw new Error('Closed orders are read-only.');
    if (!TF.can('edit_orders')) throw new Error('You do not have permission to edit orders.');
    if (!isEntryPage()) {
      window.location.href = `./new-order.html?edit=${encodeURIComponent(order.id)}`;
      return;
    }
    if (['packing', 'ready_to_ship', 'shipped', 'delivered', 'cancelled', 'refunded'].includes(order.status)) throw new Error('Items cannot be changed after inventory has been committed. Status and tracking can still be updated.');
    const result = await TF.state.supa.from('order_items').select('*').eq('order_id', order.id).order('line_number');
    if (result.error) throw result.error;
    editingOrderId = order.id;
    parsedItems = summarizeStoredItems((result.data || []).filter((item) => !item.is_system_included)).map((item) => ({
      category_id: item.category_id,
      category_code: item.category_code,
      category: item.category,
      sku: representativeProduct(item.category_id, item.sku)?.code || item.sku,
      quantity: item.quantity,
      unit_price: item.unit_price,
      name: item.category
    }));
    TF.$('orderPaste').value = order.raw_order_form || '';
    TF.$('orderCustomer').value = order.customer_name || '';
    TF.$('orderPhone').value = order.phone || '';
    TF.$('orderFacebook').value = order.facebook_profile || '';
    TF.$('orderAddress').value = order.address || '';
    TF.$('orderDate').value = order.order_date || TF.today();
    TF.$('orderType').value = order.order_type || 'regular';
    TF.$('fulfillmentMethod').value = order.fulfillment_method || 'unselected';
    TF.$('expectedReleaseDate').value = order.expected_release_date || '';
    TF.$('shippingFee').value = TF.num(order.shipping_fee_due).toFixed(2);
    TF.$('courierCost').value = order.courier_cost_finalized ? TF.num(order.actual_courier_cost).toFixed(2) : '';
    TF.$('orderNotes').value = order.notes || '';
    TF.$('editOrderBanner').classList.remove('hidden');
    TF.$('editOrderLabel').textContent = `Editing ${order.order_number}. Payment records are not changed.`;
    TF.$('saveAwaitingBtn').classList.add('hidden');
    TF.$('saveSubmitBtn').classList.add('hidden');
    TF.$('saveEditBtn').classList.remove('hidden');
    ['paymentDate', 'paymentAmount', 'paymentMethod', 'paymentAccount', 'paymentReference', 'paymentProof'].forEach((id) => { TF.$(id).disabled = true; });
    document.querySelectorAll('[data-new-payment-panel] input,[data-new-payment-panel] select').forEach((el)=>{el.disabled=true;});
    renderItems();
    updateConditions();
    if (has('orderDialog') && TF.$('orderDialog').open) TF.$('orderDialog').close();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function saveEdit() {
    if (!editingOrderId) return;
    const button = TF.$('saveEditBtn');
    TF.setLoading(button, true, 'Saving…');
    try {
      validateItems();
      const order = {
        raw_order_form: TF.$('orderPaste').value.trim(),
        customer_name: TF.$('orderCustomer').value.trim(),
        phone: TF.$('orderPhone').value.trim(),
        facebook_profile: TF.$('orderFacebook').value.trim(),
        address: TF.$('orderAddress').value.trim(),
        order_type: TF.$('orderType').value,
        fulfillment_method: TF.$('fulfillmentMethod').value,
        expected_release_date: TF.$('expectedReleaseDate').value || null,
        shipping_fee_due: shippingFee(),
        actual_courier_cost: TF.$('fulfillmentMethod').value === 'jnt' && TF.$('courierCost').value.trim() !== '' ? TF.num(TF.$('courierCost').value) : 0,
        notes: TF.$('orderNotes').value.trim()
      };
      const items = parsedItems.map((item) => ({ sku: String(item.sku).toUpperCase(), size: String(item.size || '').toUpperCase(), quantity: TF.num(item.quantity), unit_price: TF.num(item.unit_price) }));
      const result = await TF.state.supa.rpc('update_order_v3', { p_order_id: editingOrderId, p_order: order, p_items: items });
      if (result.error) throw result.error;
      const shippingResult = await TF.state.supa.rpc('update_order_shipping', {
        p_order_id: editingOrderId,
        p_fulfillment_method: order.fulfillment_method,
        p_shipping_fee_due: order.shipping_fee_due,
        p_actual_courier_cost: TF.$('courierCost').value.trim() === '' ? null : TF.num(TF.$('courierCost').value)
      });
      if (shippingResult.error) throw shippingResult.error;
      TF.toast('Order changes saved');
      const savedId = editingOrderId;
      resetForm();
      if (has('orderSaveSuccess')) {
        TF.$('orderEntry').classList.add('hidden');
        TF.$('orderSaveSuccess').classList.remove('hidden');
        TF.$('savedOrderMessage').textContent = 'Order changes were saved successfully.';
        TF.$('viewSavedOrderBtn').href = `./orderpage.html?open=${encodeURIComponent(savedId)}`;
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } else {
        await loadOrders();
      }
    } catch (error) {
      TF.fail(error, 'Order changes not saved');
    } finally {
      TF.setLoading(button, false);
    }
  }

  function statusGroup(order) {
    return simpleStatus(order);
  }

  function fulfillmentState(order) {
    if(closed(order))return null;
    return fulfillmentStateByOrder.get(order.id) || null;
  }

  function isLateInputOrder(order) {
    return !dispatchDone(order) && order?.status !== 'delivered' && Boolean(fulfillmentState(order)?.late_input);
  }

  function isDelayedOrder(order) {
    return !dispatchDone(order) && order?.status !== 'delivered' && Boolean(fulfillmentState(order)?.delayed);
  }

  function isHeldOrder(order) {
    return Boolean(fulfillmentState(order)?.on_hold);
  }

  function isPartiallyShippedOrder(order) {
    const rows=fulfillmentShipmentsByOrder.get(order.id)||[];
    if(rows.length<2) return false;
    const shipped=rows.filter(row=>['shipped','delivered'].includes(row.status)).length;
    return shipped>0 && shipped<rows.length;
  }


  // Dispatch shop proof means an original/parcel photo linked to the exact order ID,
  // not a payment screenshot, waybill-only photo, or a missing-item photo.
  const photoEligible=order=>!closed(order)&&['jnt','lalamove'].includes(order.fulfillment_method);
  const photoCompletedMode=()=>TF.$('orderFilter')?.value==='delivered';
  const activePhotoEligible=order=>!dispatchDone(order)&&photoEligible(order)&&order.status!=='delivered';
  function photoMissing(order){
    if(photoCompletedMode())return photoCompleted.phase==='ready'&&photoCompleted.ids.has(order.id);
    return photoActive.phase==='ready'&&activePhotoEligible(order)&&!photoActive.ids.has(order.id);
  }
  function photoNotice(){
    const el=TF.$('dispatchPhotoNotice');if(!el)return;
    el.classList.toggle('hidden',orderWorkflowTab!=='no-photo');
    if(orderWorkflowTab!=='no-photo')return;
    const completed=photoCompletedMode(),state=completed?photoCompleted:photoActive;
    const title=TF.$('dispatchPhotoHeadline'),message=TF.$('dispatchPhotoMessage');
    const refresh=TF.$('refreshDispatchPhotoBtn');refresh.disabled=Boolean(photoActiveRequest&&!completed)||state.phase==='loading';
    if(state.phase==='error'){
      title.textContent='Dispatch photo check unavailable';
      message.textContent=!completed&&state.quota?'Dispatch has reached its daily database read limit. Photo status cannot be verified until Dispatch resumes.':'No orders are classified as missing until Dispatch responds. Refresh Photos to retry.';
    }else if(state.phase==='limit'){
      title.textContent='Choose a smaller delivered-order date range';
      message.textContent=`${state.total} matching delivered orders. Choose a date range or search for at most ${completedPhotoLimit} orders per completed-order audit.`;
    }else if(state.phase!=='ready'){
      title.textContent=completed?'Checking completed orders…':'Checking Dispatch photos…';
      message.textContent=completed?'Comparing each selected delivered order with its linked parcel photos.':'Reading the live Dispatch parcel-proof index. Missing orders appear only after a complete check.';
    }else if(completed){
      title.textContent=`${state.ids.size.toLocaleString()} delivered orders without linked parcel photos`;
      message.textContent=`${state.total-state.unknown} of ${state.total} checked${state.unknown?', '+state.unknown+' could not be checked and are excluded':''}. Refresh Photos to check again.`;
    }else{
      title.textContent='Active J&T / Lalamove orders without linked parcel photos';
      message.textContent='Includes orders still awaiting payment or packing. A missing photo alone does not mean the parcel was packed or shipped. Choose Status → Delivered to audit completed orders by date. Walk-ins and cancelled/refunded orders are excluded.'+(state.checkedAt?' Last checked '+TF.formatDateTime(state.checkedAt)+'.':'');
    }
  }
  async function refreshActivePhotoIndex(force=false){
    if(photoActiveRequest)return photoActiveRequest;
    if(!isListPage()||!has('ordersTabNoPhoto'))return;
    if(photoActive.phase!=='ready')photoActive={phase:'loading',ids:new Set(),checkedAt:null};
    refreshWorkflowTabs();photoNotice();
    photoActiveRequest=(async()=>{
      try{
        if(!window.NumbersDispatch?.packedAlerts)throw new Error('Dispatch connection unavailable');
        const rows=await window.NumbersDispatch.packedAlerts(force);
        photoActive={phase:'ready',ids:new Set(rows.keys()),checkedAt:new Date().toISOString()};
      }catch(error){
        console.warn('Dispatch proof index unavailable:',error.message);
        photoActive={phase:'error',ids:new Set(),checkedAt:null,quota:/daily row read limit|free tier daily|D1.*limit/i.test(error.message)};
      }
    })().finally(()=>{
      photoActiveRequest=null;
      if(orderWorkflowTab==='no-photo'&&!photoCompletedMode())renderOrders();else refreshWorkflowTabs();
    });
    return photoActiveRequest;
  }
  function syncCompletedPhotoAudit(force=false){
    if(orderWorkflowTab!=='no-photo'||!photoCompletedMode())return;
    const candidates=filterRows(true),key=candidates.map(o=>o.id).sort().join(',');
    if(!force&&photoCompleted.key===key&&photoCompleted.phase!=='idle')return;
    const generation=++photoAuditGeneration;
    photoCompleted={phase:'loading',key,ids:new Set(),unknown:0,total:candidates.length};
    if(candidates.length>completedPhotoLimit){photoCompleted.phase='limit';return;}
    if(!candidates.length){photoCompleted.phase='ready';return;}
    const missing=new Set();let unknown=0,index=0,stop=false;
    async function scan(){
      while(!stop&&index<candidates.length&&generation===photoAuditGeneration&&orderWorkflowTab==='no-photo'&&photoCompletedMode()){
        const order=candidates[index++];
        try{if(!await window.NumbersDispatch.checkParcelProof(order.id))missing.add(order.id);}
        catch(error){unknown++;if([401,403,429,500,502,503,504].includes(error?.status))stop=true;}
      }
    }
    Promise.all(Array.from({length:Math.min(4,candidates.length)},scan)).then(()=>{
      if(generation!==photoAuditGeneration)return;
      unknown+=candidates.length-index;
      photoCompleted={phase:unknown===candidates.length?'error':'ready',key,ids:missing,unknown,total:candidates.length};
      if(orderWorkflowTab==='no-photo'&&photoCompletedMode())renderOrders();
    });
  }
  function workflowMatches(order) {
    if (orderWorkflowTab === 'delayed') return isDelayedOrder(order);
    if (orderWorkflowTab === 'late') return isLateInputOrder(order);
    if (orderWorkflowTab === 'hold') return isHeldOrder(order);
    if (orderWorkflowTab === 'no-photo') return photoEligible(order)&&(photoCompletedMode()?order.status==='delivered':order.status!=='delivered');
    return true;
  }

  function workflowBadges(order) {
    if(closed(order))return '';
    const badges=[];
    if (!isOldOrder(order)&&isListedForPacking(order)) badges.push('<span class="order-ops-badge listed">✓ Listed in Notebook</span>');
    if (orderWorkflowTab==='no-photo'&&photoMissing(order)) badges.push('<span class="order-ops-badge no-photo">No linked parcel photo</span>');
    if (isHeldOrder(order)) badges.push('<span class="order-ops-badge hold">NEEDS ATTENTION</span>');
    if (isPartiallyShippedOrder(order)) badges.push('<span class="order-ops-badge late">PARTIALLY SHIPPED</span>');
    if (isDelayedOrder(order)) badges.push('<span class="order-ops-badge delay">DELAYED</span>');
    if (isLateInputOrder(order)) badges.push('<span class="order-ops-badge late">LATE INPUT</span>');
    return badges.join('');
  }

  function refreshWorkflowTabs() {
    if (!has('ordersTabAll')) return;
    const counts={
      all:orders.filter(o=>!closed(o)&&!dispatchDone(o)&&o.status!=='delivered').length,
      delayed:orders.filter(isDelayedOrder).length,
      late:orders.filter(isLateInputOrder).length,
      hold:orders.filter(isHeldOrder).length
    };
    TF.$('ordersTabAll').textContent=counts.all.toLocaleString();
    const filter=TF.$('orderFilter');
    const option=filter?.querySelector('option[value="delivered"]');
    if(option)option.textContent='Delivered (incl. internal Dispatch)';
    const coverage=TF.$('ordersDataCoverage');
    if(coverage){
      let note=TF.$('dispatchDoneSummary');
      if(!note){note=document.createElement('div');note.id='dispatchDoneSummary';note.className='muted';coverage.after(note);}
      const count=orders.filter(dispatchDone).length;
      note.textContent=count?count+' Delivered · Dispatch (internal). Use the Delivered filter to review. Courier receipt and payment are tracked separately.':'';
    }
    TF.$('ordersTabDelayed').textContent=counts.delayed.toLocaleString();
    TF.$('ordersTabLate').textContent=counts.late.toLocaleString();
    TF.$('ordersTabHold').textContent=counts.hold.toLocaleString();
    if(has('ordersTabNoPhoto')){
      const completed=orderWorkflowTab==='no-photo'&&photoCompletedMode();
      const state=completed?photoCompleted:photoActive;
      TF.$('ordersTabNoPhoto').textContent=state.phase==='ready'
        ?(completed?state.ids.size:orders.filter(o=>activePhotoEligible(o)&&!photoActive.ids.has(o.id)).length).toLocaleString()
        :state.phase==='error'||state.phase==='limit'?'!':'…';
    }
    if (TF.$('ordersKpiTotal')) TF.$('ordersKpiTotal').textContent=counts.all.toLocaleString();
    if (TF.$('ordersKpiReady')) TF.$('ordersKpiReady').textContent=orders.filter(order=>!dispatchDone(order)&&['confirmed','ready_to_pack'].includes(order.status)&&isListedForPacking(order)&&!isHeldOrder(order)&&['paid','overpaid'].includes(order.payment_status)&&TF.num(order.pending_payment_count)<=0).length.toLocaleString();
    if (TF.$('ordersKpiPacking')) TF.$('ordersKpiPacking').textContent=orders.filter(order=>!dispatchDone(order)&&order.status==='packing'&&!isHeldOrder(order)).length.toLocaleString();
    if (TF.$('ordersKpiPacked')) TF.$('ordersKpiPacked').textContent=orders.filter(order=>!dispatchDone(order)&&order.status==='ready_to_ship').length.toLocaleString();
    if (TF.$('ordersKpiHold')) TF.$('ordersKpiHold').textContent=counts.hold.toLocaleString();
    document.querySelectorAll('[data-order-workflow]').forEach((button)=>button.classList.toggle('active',button.dataset.orderWorkflow===orderWorkflowTab));
  }


  function filterRange() {
    const preset = TF.$('orderDatePreset').value;
    if (preset === 'custom') return { start: TF.$('orderStartDate').value, end: TF.$('orderEndDate').value };
    return TF.presetRange(preset);
  }

  function dateMatch(order, start, end) {
    if (!start && !end) return true;
    const basis = TF.$('orderDateBasis').value;
    if (basis === 'payment') return (paymentDatesByOrder.get(order.id) || []).some((date) => TF.dateInRange(date, start, end));
    if (basis === 'shipped') return TF.dateInRange(order.shipped_at, start, end);
    if (basis === 'delivered') return TF.dateInRange(order.delivered_at, start, end);
    return TF.dateInRange(order.order_date, start, end);
  }

  function filterState() {
    return {
      search: TF.$('orderSearch').value,
      date_basis: TF.$('orderDateBasis').value,
      date_preset: TF.$('orderDatePreset').value,
      start_date: TF.$('orderStartDate').value,
      end_date: TF.$('orderEndDate').value,
      status: TF.$('orderFilter').value,
      payment: TF.$('orderPaymentFilter').value,
      fulfillment: TF.$('orderFulfillmentFilter').value,
      sort: TF.$('orderSort').value
    };
  }

  function applyFilterState(state = {}) {
    const assign = (id, value) => { if (value !== undefined && TF.$(id)) TF.$(id).value = value; };
    assign('orderSearch', state.search || '');
    assign('orderDateBasis', state.date_basis || 'order');
    assign('orderDatePreset', state.date_preset || 'all');
    assign('orderStartDate', state.start_date || '');
    assign('orderEndDate', state.end_date || '');
    assign('orderFilter', state.status || 'all');
    assign('orderPaymentFilter', state.payment || 'all');
    assign('orderFulfillmentFilter', state.fulfillment || 'all');
    assign('orderSort', state.sort || 'newest_order');
    updateOrderDateControls();
  }

  function savedFilters() {
    try { return JSON.parse(localStorage.getItem(SAVED_FILTERS_KEY) || '[]'); }
    catch { return []; }
  }

  function renderSavedFilters() {
    if (!has('savedFiltersSelect')) return;
    const filters = savedFilters();
    TF.$('savedFiltersSelect').innerHTML = '<option value="">Saved filters</option>' + filters.map((filter, index) => `<option value="${index}">${TF.esc(filter.name)}</option>`).join('');
  }

  function saveCurrentFilter() {
    const name = prompt('Name this filter:');
    if (!name?.trim()) return;
    const filters = savedFilters();
    const existing = filters.findIndex((filter) => filter.name.toLowerCase() === name.trim().toLowerCase());
    const record = { name: name.trim(), state: filterState() };
    if (existing >= 0) filters[existing] = record; else filters.push(record);
    localStorage.setItem(SAVED_FILTERS_KEY, JSON.stringify(filters.slice(-20)));
    renderSavedFilters();
    TF.toast('Filter saved on this browser');
  }

  function deleteSavedFilter() {
    const value = TF.$('savedFiltersSelect').value;
    if (value === '') return TF.toast('Choose a saved filter first', true);
    const filters = savedFilters();
    filters.splice(Number(value), 1);
    localStorage.setItem(SAVED_FILTERS_KEY, JSON.stringify(filters));
    renderSavedFilters();
    TF.toast('Saved filter deleted');
  }

  function sortRows(rows) {
    const sort = TF.$('orderSort').value;
    const earliestPayment = (order) => (paymentDatesByOrder.get(order.id) || [])[0] || '';
    const latestPayment = (order) => { const dates = paymentDatesByOrder.get(order.id) || []; return dates[dates.length - 1] || ''; };
    return [...rows].sort((a, b) => {
      if (sort === 'oldest_order') return String(a.order_date || '').localeCompare(String(b.order_date || '')) || String(a.created_at).localeCompare(String(b.created_at));
      if (sort === 'oldest_payment') return earliestPayment(a).localeCompare(earliestPayment(b)) || String(a.order_date || '').localeCompare(String(b.order_date || ''));
      if (sort === 'newest_payment') return latestPayment(b).localeCompare(latestPayment(a)) || String(b.order_date || '').localeCompare(String(a.order_date || ''));
      if (sort === 'oldest_status') return String(a.last_status_at || a.updated_at || '').localeCompare(String(b.last_status_at || b.updated_at || ''));
      return String(b.order_date || '').localeCompare(String(a.order_date || '')) || String(b.created_at).localeCompare(String(a.created_at));
    });
  }

  function filterRows(ignorePhoto=false) {
    const query = TF.$('orderSearch').value.trim().toLowerCase();
    const statusFilter = TF.$('orderFilter').value;
    const paymentFilter = TF.$('orderPaymentFilter').value;
    const fulfillment = TF.$('orderFulfillmentFilter').value;
    const { start, end } = filterRange();
    const rows = orders.filter((order) => {
      const searchMatch = !query || [order.order_number, order.customer_name, order.phone, order.facebook_profile, order.tracking_number, ...(fulfillmentShipmentsByOrder.get(order.id)||[]).map(p=>p.tracking_number), order.latest_payment_account_name, order.status, fulfillmentText(order)].some((value) => String(value || '').toLowerCase().includes(query));
      if(closed(order)){
        return orderWorkflowTab==='all' && paymentFilter==='all' &&
          (statusFilter==='closed'||(statusFilter==='all'&&Boolean(query))) &&
          searchMatch && dateMatch(order,start,end) && (fulfillment==='all'||fulfillment===order.fulfillment_method);
      }
      if(statusFilter==='closed'||!workflowMatches(order))return false;
      if (!searchMatch || !dateMatch(order, start, end)) return false;
      if (fulfillment !== 'all' && order.fulfillment_method !== fulfillment) return false;
      const internal=dispatchDone(order);
      if(orderWorkflowTab==='all' && statusFilter==='all' && !query && paymentFilter==='all' && (internal||order.status==='delivered'))return false;
      if(internal && ['pending','processing','packing','ready_to_ship','unlisted','listed','packed'].includes(statusFilter))return false;
      if(statusFilter!=='all'){
        const parcels=fulfillmentShipmentsByOrder.get(order.id)||[];
        const stages={
          delivered:internal||order.status==='delivered',
          unlisted:isUnlisted(order),
          listed:isListedForPacking(order)&&['draft','payment_review','confirmed','ready_to_pack'].includes(order.status),
          needs_waybill:parcels.some(p=>p.status==='needs_waybill'),
          awaiting_tracking:parcels.some(p=>['awaiting_pickup','awaiting_tracking'].includes(p.status)),
          tracked:Boolean(order.tracking_number)||parcels.some(p=>p.tracking_number)
        };
        if(!(stages[statusFilter]??(order.status===statusFilter||simpleStatus(order)===statusFilter)))return false;
      }
      if (paymentFilter === 'verification' && TF.num(order.pending_payment_count) <= 0) return false;
      if (paymentFilter === 'unpaid' && (TF.num(order.pending_payment_count) > 0 || order.payment_status !== 'unpaid')) return false;
      if (paymentFilter === 'partial' && (TF.num(order.pending_payment_count) > 0 || order.payment_status !== 'partial')) return false;
      if (paymentFilter === 'paid' && !['paid', 'overpaid'].includes(order.payment_status)) return false;
      if (orderWorkflowTab==='no-photo'&&!ignorePhoto&&!photoMissing(order))return false;
      return true;
    });
    return sortRows(rows);
  }

  function orderAge(order) {
    if(closed(order))return 'Record only';
    let base = order.order_date;
    let label = 'Ordered';
    if (['confirmed', 'ready_to_pack', 'packing', 'waiting_stock', 'ready_to_ship'].includes(order.status) && order.latest_payment_date) { base = order.latest_payment_date; label = 'Paid'; }
    if (['packing', 'waiting_stock', 'ready_to_ship', 'shipped'].includes(order.status) && order.last_status_at) { base = order.last_status_at; label = 'Updated'; }
    const days = TF.daysBetween(base);
    return days === 0 ? `${label} today` : `${label} ${days} day${days === 1 ? '' : 's'} ago`;
  }

  function primaryStatus(order) {
    return simpleStatus(order);
  }

  function compactStatusPill(order) {
    return simpleStatusPill(order);
  }

  function categorySummary(order) {
    const items = orderItemsByOrder.get(order.id) || [];
    const grouped = new Map();
    items.forEach((item) => {
      const category = TF.state.categoryById.get(item.category_id);
      const name = String(category?.name || item.product_name || item.sku || 'Item').trim();
      grouped.set(name, (grouped.get(name) || 0) + TF.num(item.quantity));
    });
    const names = [...grouped.keys()];
    if (!names.length) return 'Category items';
    if (names.length === 1) return names[0];
    if (names.length === 2) return names.join(' + ');
    return `${names[0]} +${names.length - 1} more`;
  }

  function quickMenuActions(order) {
    const actions = [];
    if (order.facebook_profile) actions.push(`<a href="${TF.esc(facebookUrl(order.facebook_profile))}" target="_blank" rel="noopener noreferrer">Open Facebook</a>`);
    if (TF.num(order.pending_payment_count) > 0 && TF.can('confirm_payments')) actions.push(`<button type="button" data-action="pay" data-id="${order.id}">Review Payment</button>`);
    if (!TF.num(order.pending_payment_count) && (TF.can('create_orders') || TF.can('edit_orders')) && ['unpaid', 'partial'].includes(order.payment_status) && !['cancelled', 'refunded'].includes(order.status)) actions.push(`<button type="button" data-action="pay" data-id="${order.id}">Submit Payment</button>`);
    if (TF.can('edit_orders')) {
      if (isHeldOrder(order)) actions.push(`<button type="button" data-action="releaseHold" data-id="${order.id}">Release Hold</button>`);
      else if (!['cancelled','refunded','delivered'].includes(order.status)) actions.push(`<button type="button" data-action="hold" data-id="${order.id}">Put On Hold</button>`);

      if (isDelayedOrder(order)) actions.push(`<button type="button" data-action="clearDelayed" data-id="${order.id}">Clear Delayed</button>`);
      else if (!['cancelled','refunded','delivered'].includes(order.status)) actions.push(`<button type="button" data-action="markDelayed" data-id="${order.id}">Mark Delayed</button>`);

      if (isLateInputOrder(order)) actions.push(`<button type="button" data-action="clearLateInput" data-id="${order.id}">Clear Late Input</button>`);
      else if (!['cancelled','refunded','delivered'].includes(order.status)) actions.push(`<button type="button" data-action="markLateInput" data-id="${order.id}">Mark Late Input</button>`);
    }
    if (TF.can('update_tracking') && simpleStatus(order) === 'processing') {
      if (isJnt(order) && !order.tracking_number) actions.push(`<button type="button" data-action="openTracking" data-id="${order.id}">Add J&T Tracking</button>`);
      else actions.push(`<button type="button" data-action="complete" data-id="${order.id}">Mark Delivered</button>`);
    }
    if (isJnt(order) && order.tracking_number) actions.push(`<button type="button" data-action="openTracking" data-id="${order.id}">Edit J&T Tracking</button>`);
    return actions.join('') || '<span class="order-menu-empty">No quick actions</span>';
  }

  function isListedForPacking(order) {
    return Boolean(fulfillmentState(order)?.listed_at);
  }

  function isUnlisted(order) {
    return ['draft','payment_review','confirmed','ready_to_pack'].includes(order.status) && !isListedForPacking(order);
  }

  function shipmentForOrder(order) {
    return (fulfillmentShipmentsByOrder.get(order.id) || []).sort((a,b)=>a.parcel_number-b.parcel_number)[0] || null;
  }

  function workflowStatusPill(order) {
    if(dispatchDone(order))return '<span class="pill simple-order-status ok">Delivered · Dispatch (internal)</span>';
    if(closed(order))return TF.statusPill(order.status);
    if (isOldOrder(order)) return simpleStatusPill(order);
    if (isHeldOrder(order)) return '<span class="workflow-status hold">On Hold</span>';
    if (isUnlisted(order)) return '<span class="workflow-status waiting-payment">Not Listed</span>';
    if (order.status === 'packing') return '<span class="workflow-status packing">Packing</span>';
    if(order.status==='shipped'&&isJnt(order)&&order.tracking_number)return '<span class="workflow-status ready">Tracking Available</span>';
    if(order.status==='ready_to_ship'&&isJnt(order)&&(fulfillmentShipmentsByOrder.get(order.id)||[]).some(p=>['awaiting_pickup','awaiting_tracking'].includes(p.status)))return '<span class="workflow-status packed">Awaiting Tracking</span>';
    if (order.status === 'ready_to_ship') return '<span class="workflow-status packed">Packed</span>';
    if (['draft','payment_review','confirmed','ready_to_pack'].includes(order.status) && isListedForPacking(order) && (!['paid','overpaid'].includes(order.payment_status) || TF.num(order.pending_payment_count)>0 || !['confirmed','ready_to_pack'].includes(order.status))) {
      return '<span class="workflow-status ready">Listed</span>';
    }
    if (['confirmed','ready_to_pack'].includes(order.status) && isListedForPacking(order)) return '<span class="workflow-status ready">Ready to Pack</span>';
    return simpleStatusPill(order);
  }

  function secondaryWorkflowActions(order) {
    if(dispatchDone(order))return '';
    if (!TF.can('edit_orders') || ['cancelled','refunded','delivered'].includes(order.status)) return '';
    const delayed = isDelayedOrder(order)
      ? `<button class="order-mini-action active-delay" data-action="clearDelayed" data-id="${order.id}">Clear Delayed</button>`
      : `<button class="order-mini-action" data-action="markDelayed" data-id="${order.id}">◷ Mark Delayed</button>`;
    const late = isLateInputOrder(order)
      ? `<button class="order-mini-action active-late" data-action="clearLateInput" data-id="${order.id}">Clear Late Input</button>`
      : `<button class="order-mini-action" data-action="markLateInput" data-id="${order.id}">△ Mark Late Input</button>`;
    const notebook = TF.can('edit_orders') && !isOldOrder(order) && !isListedForPacking(order) && (!['paid','overpaid'].includes(order.payment_status)||TF.num(order.pending_payment_count)>0||!hasFulfillment(order)) && ['draft','payment_review','confirmed','ready_to_pack'].includes(order.status)
      ? `<button class="order-mini-action notebook-action" data-action="listNotebook" data-id="${order.id}">▣ Mark as Listed</button>`
      : '';
    const hold = isHeldOrder(order)
      ? ''
      : `<button class="order-mini-action" data-action="hold" data-id="${order.id}">Ⅱ Put On Hold</button>`;
    return `<div class="order-mini-actions">${notebook}${delayed}${late}${hold}</div>`;
  }

  async function listFromOrders(order,button) {
    if(isListedForPacking(order))return;
    if (!confirm(`Mark ${order.order_number} as listed in the preparing notebook? Payment verification is separate.`)) return;
    if(button)button.disabled=true;
    try{
      const result = await TF.state.supa.rpc('fulfillment_action_v2',{p_order_id:order.id,p_action:'list'});
      if (result.error) throw result.error;
      if(result.data?.ok!==true)throw new Error('Notebook listing could not be confirmed. Refresh and retry.');
      const saved=await TF.state.supa.from('fulfillment_order_state_v2').select('*').eq('order_id',order.id).maybeSingle();
      if(saved.error||!saved.data?.listed_at)throw new Error('Listing was submitted but could not be verified. Refresh the order before retrying.');
      fulfillmentStateByOrder.set(order.id,saved.data);
      renderOrders();
      TF.toast(`${order.order_number} listed in notebook`);
    }finally{if(button)button.disabled=false;}
  }

  async function startPackingFromOrders(order) {
    if (!isListedForPacking(order)) throw new Error('List this order in the notebook first.');
    if (!hasFulfillment(order)) throw new Error('Set fulfillment first.');
    if (!['paid','overpaid'].includes(order.payment_status) || TF.num(order.pending_payment_count)>0) throw new Error('Verify full payment first.');
    if (TF.num(order.shortage_quantity)>0) throw new Error('This order is still short on stock.');
    await quickStatus(order,'packing');
  }

  async function markPackedFromOrders(order) {
    if (!confirm(`Mark ${order.order_number} as fully packed?`)) return;
    const result = await TF.state.supa.rpc('update_order_operations_v14',{
      p_order_id:order.id,
      p_status:'ready_to_ship',
      p_fulfillment_method:order.fulfillment_method,
      p_tracking_number:isJnt(order)?(order.tracking_number||''):'',
      p_actual_courier_cost:order.courier_cost_finalized?order.actual_courier_cost:null,
      p_shipped_date:null,
      p_delivered_date:null,
      p_customer_update_note:order.customer_update_note||'',
      p_status_note:`Packing completed from Orders by ${TF.state.profile?.full_name||TF.state.profile?.email||'Staff'}`
    });
    if (result.error) throw result.error;
    TF.toast(`${order.order_number} marked packed`);
    await loadOrders();
  }

  function parcelActions(order) {
    const rows=fulfillmentShipmentsByOrder.get(order.id)||[];
    if(!TF.can('update_tracking'))return '<small>Awaiting shipping staff</small>';
    return rows.map(p=>{
      const prefix=rows.length>1?'#'+p.parcel_number+' · ':'';
      if(p.tracking_number)return '<small>'+prefix+TF.esc(p.tracking_number)+'</small>';
      const needs=p.status==='needs_waybill';
      return `<button class="workflow-primary" data-action="parcelStep" data-id="${order.id}" data-parcel="${p.id}">${prefix}${needs?'Create Waybill':'Add Tracking'}</button>`;
    }).join('')||'<small>No parcel found · Refresh</small>';
  }

  async function parcelStep(order,button){
    const p=fulfillmentShipmentsByOrder.get(order.id)?.find(r=>r.id===button.dataset.parcel);
    if(!p||isHeldOrder(order)||!TF.can('update_tracking'))return;
    const label=order.order_number+' · Parcel '+p.parcel_number;
    let result;
    if(p.status==='needs_waybill'){
      const jt=prompt(label+' — Confirm waybill already created in J&T. Enter J&T order number (optional).');
      if(jt===null)return;
      result=await TF.state.supa.rpc('fulfillment_action_v2',{p_action:'waybill',p_order_id:order.id,p_shipment_row_id:p.id,p_jt_order_number:jt.trim()||null});
    }else{
      const tn=prompt(label+' — Actual J&T tracking number')?.trim();
      if(!tn)return;
      const pickup=p.status==='awaiting_pickup';
      if(pickup&&!confirm('Confirm J&T physically picked up this parcel and save '+tn+'?'))return;
      result=await TF.state.supa.rpc('tracking_action_v1',{p_id:p.id,p_action:pickup?'pickup_ship':'ship',p_expected:null,p_value:tn});
    }
    if(result.error)throw result.error;
    TF.toast(p.status==='needs_waybill'?'Waybill recorded · Awaiting Tracking':'Tracking saved');
    await loadOrders();
  }

  function primaryOrderAction(order) {
    if(dispatchDone(order))return '<span class="action-state completed">Packing complete</span>';
    if(closed(order))return '<span class="action-state cancelled">Record only</span>';
    if (isOldOrder(order)) {
      if (['cancelled','refunded'].includes(order.status)) return '<span class="action-state cancelled">Cancelled</span>';
      return `<button class="workflow-primary" data-action="view" data-id="${order.id}">${TF.can('update_tracking')?'Update Status':'View Order'}</button>`;
    }
    if (['cancelled','refunded'].includes(order.status)) return '<span class="action-state cancelled">Cancelled</span>';
    if (isHeldOrder(order)) return `<button class="workflow-primary hold-action" data-action="releaseHold" data-id="${order.id}">▶ Release Hold</button>`;
    if(['confirmed','ready_to_pack','packing'].includes(order.status)&&!TF.can('edit_orders'))return '<small>Awaiting packing staff</small>';
    if (simpleStatus(order)==='delivered') return '<span class="action-state completed">Completed</span>';
    if (TF.num(order.pending_payment_count)>0) {
      if (isListedForPacking(order)) return '<span class="workflow-primary waiting-payment-action">Waiting Payment Verification</span>';
      return `<button class="workflow-primary" data-action="pay" data-id="${order.id}">Review Payment</button>`;
    }
    if ((TF.can('create_orders')||TF.can('edit_orders')) && ['unpaid','partial'].includes(order.payment_status)) {
      if (isListedForPacking(order)) return '<span class="workflow-primary waiting-payment-action">Waiting Payment</span>';
      return `<button class="workflow-primary" data-action="pay" data-id="${order.id}">Submit Payment</button>`;
    }

    if (['confirmed','ready_to_pack'].includes(order.status)) {
      if (!hasFulfillment(order)) return `<button class="workflow-primary" data-action="view" data-id="${order.id}">Set Fulfillment</button>`;
      if (!isListedForPacking(order)) return `<button class="workflow-primary" data-action="listNotebook" data-id="${order.id}">▣ Mark as Listed</button>`;
      return `<button class="workflow-primary" data-action="startPackingV2" data-id="${order.id}">◇ Start Packing</button>`;
    }
    if (order.status==='packing') return `<button class="workflow-primary" data-action="markPackedV2" data-id="${order.id}">✓ Mark Packed</button>`;
    if (order.status==='ready_to_ship' && isJnt(order)) return parcelActions(order);
    if (simpleStatus(order)==='processing') {
      if (isJnt(order) && !order.tracking_number) return parcelActions(order);
      return `<button class="workflow-primary" data-action="complete" data-id="${order.id}">Mark Delivered</button>`;
    }
    return `<button class="btn small order-view-btn" data-action="view" data-id="${order.id}">View</button>`;
  }

  function orderActions(order) {
    return `<div class="workflow-action-cell">
      ${primaryOrderAction(order)}
      <button class="workflow-view-link" data-action="view" data-id="${order.id}">View details</button>
    </div>`;
  }

  function updateBulkBar() {
    if (!has('bulkOrderBar')) return;
    const count = selectedOrderIds.size;
    TF.$('bulkOrderBar').classList.toggle('hidden', count === 0);
    TF.$('bulkSelectedCount').textContent = `${count} selected`;
  }

  function mobileOrderCard(order) {
    const paid=['paid','overpaid'].includes(order.payment_status);
    const paymentLabel=closed(order)?'':TF.num(order.pending_payment_count)>0
      ? '<span class="mobile-chip payment-review">For Verification</span>'
      : `<span class="mobile-chip ${paid?'paid':order.payment_status==='partial'?'partial':'unpaid'}">${TF.esc(TF.statusLabel(order.payment_status))}</span>`;

    return `<article class="mobile-order-card ${isHeldOrder(order)?'is-held':''}" data-open-row="${order.id}">
      <div class="mobile-order-card-head">
        <div>
          <strong class="mobile-order-number">${TF.esc(order.order_number)}</strong>
          <small>${TF.formatDate(order.order_date)} · ${TF.esc(orderAge(order))}</small>
        </div>
        <strong class="mobile-order-total">${TF.money(order.total_due)}</strong>
      </div>

      <div class="mobile-order-customer">
        <div class="mobile-avatar">${TF.esc((order.customer_name||'?').slice(0,1).toUpperCase())}</div>
        <div><strong>${TF.esc(order.customer_name||'—')}</strong><small>${TF.esc(order.phone||'No phone')}</small></div>
        <button class="mobile-details-chevron" type="button" data-action="view" data-id="${order.id}" aria-label="View order">›</button>
      </div>

      <div class="mobile-order-chips">
        ${fulfillmentBadge(order)}
        ${workflowStatusPill(order)}
        ${paymentLabel}
        ${!isOldOrder(order)&&isListedForPacking(order)?'<span class="order-ops-badge listed">✓ Listed in Notebook</span>':''}
        ${orderWorkflowTab==='no-photo'&&photoMissing(order)?'<span class="order-ops-badge no-photo">No linked parcel photo</span>':''}
        ${isDelayedOrder(order)?'<span class="mobile-chip delayed">Delayed</span>':''}
        ${isLateInputOrder(order)?'<span class="mobile-chip late">Late Input</span>':''}
      </div>

      <div class="mobile-order-stats">
        <div><span>Items</span><strong>${TF.num(order.total_quantity).toLocaleString()} pcs</strong></div>
        <div><span>Paid</span><strong>${TF.money(order.verified_total_paid)}</strong></div>
        <div><span>Balance</span><strong>${TF.money(order.remaining_balance)}</strong></div>
      </div>

      <section class="mobile-next-action">
        <div><span>Next Action</span><small>${isHeldOrder(order)?'This order needs attention before continuing.':'Tap once to move this order to the next workflow step.'}</small></div>
        ${primaryOrderAction(order)}
      </section>

      ${secondaryWorkflowActions(order)}
      <button class="mobile-open-details" type="button" data-action="view" data-id="${order.id}">View complete order details</button>
    </article>`;
  }

  function renderOrders() {
    if (!isListPage() || !ordersLoaded) return;
    if(orderWorkflowTab==='no-photo'&&photoCompletedMode())syncCompletedPhotoAudit();
    refreshWorkflowTabs();photoNotice();
    if(orderWorkflowTab==='no-photo'){
      const state=photoCompletedMode()?photoCompleted:photoActive;
      if(state.phase!=='ready'){
        TF.$('orderResultCount').textContent=state.phase==='loading'||state.phase==='idle'?'Checking photos…':'Photo check unavailable';
        TF.$('ordersTable').innerHTML='<div class="empty">'+TF.esc(state.phase==='limit'?'Narrow the date range to check delivered orders.':state.phase==='error'?'Dispatch could not be checked. Refresh Photos to retry.':'Checking Dispatch photos…')+'</div>';
        visibleOrders=[];selectedOrderIds.clear();updateBulkBar();return;
      }
    }
    const matches = filterRows();
    const filterKey=JSON.stringify([orderWorkflowTab,...['orderSearch','orderDateBasis','orderDatePreset','orderFilter','orderPaymentFilter','orderFulfillmentFilter','orderSort','orderStartDate','orderEndDate'].map(id=>TF.$(id)?.value)]);
    if(filterKey!==lastFilterKey){orderPage=0;lastFilterKey=filterKey;}
    const pageCount=Math.max(1,Math.ceil(matches.length/orderPageSize));
    orderPage=Math.min(orderPage,pageCount-1);
    const rows=matches.slice(orderPage*orderPageSize,(orderPage+1)*orderPageSize);
    visibleOrders=rows.filter(o=>!closed(o));
    if(orderWorkflowTab==='no-photo'){const matchingIds=new Set(matches.map(o=>o.id));for(const id of selectedOrderIds)if(!matchingIds.has(id))selectedOrderIds.delete(id);}
    [...selectedOrderIds].forEach((id) => { if (!orders.some((order) => order.id === id && !closed(order))) selectedOrderIds.delete(id); });
    TF.$('orderResultCount').textContent = `${matches.length.toLocaleString()} order${matches.length === 1 ? '' : 's'}`;
    TF.$('ordersTable').className = 'table-wrap orders-clean-table-wrap';
    TF.$('ordersTable').innerHTML = `
      <div class="mobile-order-list">
        ${rows.map(mobileOrderCard).join('') || '<div class="empty">No orders found.</div>'}
      </div>
      <table class="orders-clean-table simple-orders-table">
        <colgroup>
          <col class="col-select"><col class="col-order"><col class="col-customer"><col class="col-fulfillment"><col class="col-status"><col class="col-payment"><col class="col-items"><col class="col-total"><col class="col-tracking"><col class="col-date"><col class="col-actions">
        </colgroup>
        <thead><tr>
          <th><input id="selectAllOrders" ${visibleOrders.length?"":"disabled"} type="checkbox" aria-label="Select all visible orders" ${visibleOrders.length && visibleOrders.every((row) => selectedOrderIds.has(row.id)) ? 'checked' : ''}></th>
          <th>Order</th><th>Customer</th><th>Fulfillment</th><th>Status</th><th>Payment</th><th>Items</th><th>Total</th><th>Tracking</th><th>Date</th><th>Action</th>
        </tr></thead>
        <tbody>${rows.map((order) => {
          const alert = !closed(order)&&(order.paid_not_shipped_alert || needsTracking(order));
          const paid = ['paid', 'overpaid'].includes(order.payment_status);
          return `<tr data-open-row="${order.id}" class="clean-order-row ${alert ? 'attention-row' : ''} ${['cancelled', 'refunded'].includes(order.status) ? 'cancelled-order-row' : ''}">
            <td data-label="Select"><input type="checkbox" data-select-order="${order.id}" ${closed(order)?"disabled":""} ${selectedOrderIds.has(order.id) ? 'checked' : ''}></td>
            <td data-label="Order"><strong class="order-number-text">${TF.esc(order.order_number)}</strong><small>${TF.formatDate(order.order_date)}</small>${workflowBadges(order)}${secondaryWorkflowActions(order)}${['cancelled', 'refunded'].includes(order.status) ? '<span class="cancelled-mini">Cancelled</span>' : ''}</td>
            <td data-label="Customer"><strong class="customer-name-text">${TF.esc(order.customer_name)}</strong><div class="customer-subline"><span>${TF.esc(order.phone || 'No phone')}</span>${order.facebook_profile ? `<a class="facebook-mini-link" href="${TF.esc(facebookUrl(order.facebook_profile))}" target="_blank" rel="noopener noreferrer" title="Open Facebook profile">f</a>` : ''}</div></td>
            <td data-label="Fulfillment">${fulfillmentBadge(order)}</td>
            <td data-label="Status">${workflowStatusPill(order)}</td>
            <td data-label="Payment">${closed(order)?"Archived":TF.num(order.pending_payment_count) > 0
              ? `<span class="payment-state is-submitted">For Verification</span><small>${TF.esc(order.latest_submission_account_name || 'Submitted account')}</small>`
              : `<span class="payment-state ${paid ? 'is-paid' : order.payment_status === 'partial' ? 'is-partial' : 'is-unpaid'}">${TF.esc(TF.statusLabel(order.payment_status))}</span><small>${TF.esc(order.latest_payment_account_name || 'No account')}</small>`}</td>
            <td data-label="Items"><strong>${TF.num(order.total_quantity).toLocaleString()} ${TF.num(order.total_quantity) === 1 ? 'pc' : 'pcs'}</strong><small title="${TF.esc(categorySummary(order))}">${TF.esc(categorySummary(order))}</small></td>
            <td data-label="Total"><strong>${TF.money(order.total_due)}</strong><small>${paid ? `${TF.money(order.verified_total_paid)} paid` : `${TF.money(order.verified_total_paid)} received`}</small></td>
            <td data-label="Tracking">${closed(order)?"—":isJnt(order) ? (order.tracking_number ? `<code class="tracking-code">${TF.esc(order.tracking_number)}</code>` : `<span class="tracking-empty">No tracking yet</span>`) : `<span class="tracking-not-required">Not required</span>`}</td>
            <td data-label="Date"><strong>${TF.formatDate(order.order_date)}</strong><small>${TF.esc(orderAge(order))}</small></td>
            <td data-label="Action">${orderActions(order)}</td>
          </tr>`;
        }).join('') || '<tr><td colspan="11" class="empty">No orders found.</td></tr>'}</tbody>
      </table>
      <div class="card-body" style="display:flex;align-items:center;justify-content:center;gap:12px;flex-wrap:wrap"><button class="btn" type="button" data-order-page="prev" ${orderPage===0?'disabled':''}>Previous</button><span class="muted">${matches.length?orderPage*orderPageSize+1:0}–${Math.min((orderPage+1)*orderPageSize,matches.length)} of ${matches.length.toLocaleString()} · Page ${orderPage+1} / ${pageCount}</span><button class="btn" type="button" data-order-page="next" ${orderPage+1>=pageCount?'disabled':''}>Next</button></div>`;
    updateBulkBar();
  }

  async function fetchAllRows(table, columns, options = {}) {
    const pageSize = 500;
    const rows = [];
    for (let from = 0; from < 200000; from += pageSize) {
      let query = TF.state.supa.from(table).select(columns);
      if (options.ids) query=query.in('order_id',options.ids);
      if (options.eq) {
        for (const [column, value] of Object.entries(options.eq)) query = query.eq(column, value);
      }
      if (options.order) {
        for (const rule of options.order) query = query.order(rule.column, { ascending: rule.ascending });
      }
      const result = await query.range(from, from + pageSize - 1);
      if (result.error) throw new Error(table+': '+result.error.message);
      const page = result.data || [];
      rows.push(...page);
      if (page.length < pageSize) break;
    }
    return rows;
  }

  async function fetchOrderScope(editId) {
    const rows=[];
    const size=500;
    for(let offset=0;offset<200000;offset+=size){
      const result=await TF.state.supa.rpc('list_orders_split_v1',{p_scope:newOperation?'current':'legacy',p_offset:offset,p_limit:size,p_order_id:editId||null});
      if(result.error)throw new Error('Orders: '+result.error.message);
      const page=result.data||[];
      rows.push(...page);
      if(page.length<size||editId)return rows;
    }
    throw new Error('Orders exceed the supported load limit.');
  }

  async function loadOrders() {
    const params = new URLSearchParams(location.search);
    const editId = params.get('edit');
    const openId = params.get('open');
    const needsData = isListPage() || Boolean(editId) || Boolean(openId) || has('orderDialog');
    if (!needsData) return;
    const version=++orderLoadVersion;
    if(isListPage()) {ordersLoaded=false;TF.$('ordersDataCoverage').textContent='Loading orders…';TF.$('ordersTable').textContent='Loading orders…';}
    try {
    if(openId && isListPage()) {
      const lookup=await TF.state.supa.from('v_order_ops_scope_v1').select('ops_scope').eq('order_id',openId).maybeSingle();
      if(lookup.error)throw lookup.error;
      if(!lookup.data)throw new Error('Order not found');
      const correctScope=lookup.data.ops_scope==='current';
      if(correctScope!==newOperation){ if(correctScope)params.set('scope','new');else params.delete('scope');location.replace('./orderpage.html?'+params.toString());return; }
    }
    const orderRows=await fetchOrderScope(editId);
    if(version!==orderLoadVersion)return;
    const relatedIds=(newOperation||editId)&&orderRows.length<=100?orderRows.map(r=>r.id):null;
    const related=(table,columns,options)=>relatedIds?.length===0?Promise.resolve([]):fetchAllRows(table,columns,{...options,ids:relatedIds});
    const [paymentRows, itemRows, fulfillmentRows, shipmentRows, doneRows] = await Promise.all([
      related('payments', 'order_id,payment_date,status', {
        eq: { status: 'verified' },
        order: [{ column: 'payment_date', ascending: true },{column:'id',ascending:true}]
      }),
      related('order_items', 'order_id,category_id,product_name,sku,quantity', {
        order: [
          { column: 'order_id', ascending: true },
          { column: 'line_number', ascending: true },{column:'id',ascending:true}
        ]
      }),
      related('fulfillment_order_state_v2', '*', {
        order: [{ column: 'order_id', ascending: true }]
      }),
      related('fulfillment_shipments_v2', 'id,order_id,status,parcel_number,tracking_number', {
        order: [{ column: 'parcel_number', ascending: true },{column:'id',ascending:true}]
      })
      ,related('fulfillment_events_v2','order_id',{eq:{action:'internal_delivered_dispatch'},order:[{column:'id',ascending:true}]})
    ]);
    if(version!==orderLoadVersion)return;
    dispatchDoneIds=new Set(doneRows.map(row=>row.order_id));
    orders = orderRows;
    ordersLoaded=true;
    fulfillmentStateByOrder = new Map(fulfillmentRows.map((row) => [row.order_id,row]));
    fulfillmentShipmentsByOrder = new Map();
    shipmentRows.forEach((row)=>{
      const current=fulfillmentShipmentsByOrder.get(row.order_id)||[];
      current.push(row);
      fulfillmentShipmentsByOrder.set(row.order_id,current);
    });
    if (has('ordersDataCoverage')) {
      const dates = orders.map((order) => TF.isoDate(order.order_date)).filter(Boolean).sort();
      TF.$('ordersDataCoverage').textContent = dates.length
        ? orders.length.toLocaleString() + ' loaded • ' + TF.formatDate(dates[0]) + ' → ' + TF.formatDate(dates[dates.length - 1])
        : 'No order dates loaded';
    }
    orderItemsByOrder = new Map();
    itemRows.forEach((item) => {
      const current = orderItemsByOrder.get(item.order_id) || [];
      current.push(item);
      orderItemsByOrder.set(item.order_id, current);
    });
    paymentDatesByOrder = new Map();
    paymentRows.forEach((payment) => {
      const dates = paymentDatesByOrder.get(payment.order_id) || [];
      if (!dates.includes(payment.payment_date)) dates.push(payment.payment_date);
      paymentDatesByOrder.set(payment.order_id, dates.sort());
    });
    if (isListPage()) {renderOrders();refreshActivePhotoIndex();}
    if (editId && isEntryPage()) {
      const order = orders.find((row) => row.id === editId);
      history.replaceState({}, '', './new-order.html');
      if (!order) throw new Error('Order to edit was not found.');
      await startEdit(order);
      return;
    }
    const focus = params.get('focus');
    if (openId && has('orderDialog')) {
      history.replaceState({}, '', orderListUrl);
      await openOrder(openId, focus === 'payment', focus === 'tracking');
    }
    } catch(error){if(version===orderLoadVersion&&isListPage()){ordersLoaded=false;TF.$('ordersTable').textContent='Could not load orders. Click Refresh to retry.';TF.$('ordersDataCoverage').textContent='Orders unavailable';}throw error;}
  }

  function itemText(items) {
    return summarizeStoredItems(items).map((item) => `${item.category} ×${item.quantity} — ${TF.money(item.line_total)}`).join('\n');
  }

  function customerUpdate(order) {
    const status = simpleStatus(order);
    const method = fulfillmentText(order);
    const tracking = isJnt(order) && order.tracking_number ? `
Tracking number: ${order.tracking_number}` : '';
    if (TF.num(order.pending_payment_count) > 0) return `Hi! Nareceive na po namin ang payment details for ${order.order_number}. For verification pa po ito. We’ll update you once confirmed.`;
    if (status === 'pending') return `Hi! Pending pa po ang order ${order.order_number}. We’ll update you once processing na.`;
    if (status === 'processing') return isJnt(order)
      ? `Hi! Processing na po ang order ${order.order_number} for J&T.${tracking}`
      : `Hi! Processing na po ang order ${order.order_number} for ${method}. No tracking number is needed for this method.`;
    return isJnt(order)
      ? `Hi! Delivered na po ang order ${order.order_number}.${tracking}
Thank you for ordering!`
      : `Hi! Completed na po ang order ${order.order_number} through ${method}. Thank you for ordering!`;
  }

  function updateOperationTrackingRule() {
    if (!has('operationMethod') || !has('operationTracking')) return;
    const jnt = isJnt(TF.$('operationMethod').value);
    const input = TF.$('operationTracking');
    input.disabled = !jnt;
    input.readOnly = Boolean(activeOrder && !isOldOrder(activeOrder) && jnt);
    input.placeholder = jnt ? 'Enter J&T tracking when available' : 'Not required for this method';
    if (!jnt) input.value = '';
    TF.$('operationTrackingWrap')?.classList.toggle('tracking-disabled-field', !jnt);
    const help = TF.$('operationTrackingHelp');
    if (help) help.textContent = input.readOnly ? 'Add tracking on the order row. Make corrections in Tracking Monitor.' : jnt ? 'Only J&T orders use a tracking number.' : `${fulfillmentText(TF.$('operationMethod').value)} orders do not need a tracking number.`;
  }

  async function proofButton(path) {
    if (!path) return '';
    const result = await TF.state.supa.storage.from('payment-proofs').createSignedUrl(path, 3600);
    if (result.error || !result.data?.signedUrl) return '<span class="muted">Proof unavailable</span>';
    return `<a class="btn small" href="${TF.esc(result.data.signedUrl)}" target="_blank" rel="noopener noreferrer">View Proof</a>`;
  }

  async function renderPaymentSubmissions(payments) {
    const pending = payments.filter((payment) => payment.status === 'submitted');
    TF.$('pendingPaymentCount').textContent = closed(activeOrder)?'Record only':`${pending.length} waiting`;
    const cards = [];
    for (const payment of payments) {
      const proof = await proofButton(payment.proof_storage_path);
      const reviewActions = !closed(activeOrder) && payment.status === 'submitted' && payment.can_current_user_review
        ? `<button class="btn primary small" data-review-payment="confirm" data-payment-id="${payment.payment_id}">Confirm</button><button class="btn danger small" data-review-payment="reject" data-payment-id="${payment.payment_id}">Reject</button>`
        : '';
      cards.push(`<article class="payment-submission-card ${TF.esc(payment.status)}">
        <div class="payment-submission-head"><div><strong>${TF.money(payment.amount)}</strong><span>${TF.statusPill(payment.status)}</span></div><small>${TF.formatDate(payment.payment_date)} • ${TF.esc(payment.cash_account_name || 'Unknown account')}</small></div>
        <div class="payment-submission-grid">
          <div><span>Reference</span><strong>${TF.esc(payment.reference_number || '—')}</strong></div>
          <div><span>Submitted by</span><strong>${TF.esc(payment.submitted_by_name || payment.submitted_by_email || '—')}</strong></div>
          <div><span>Submitted</span><strong>${TF.formatDateTime(payment.submitted_at)}</strong></div>
          <div><span>Reviewed by</span><strong>${TF.esc(payment.reviewed_by_name || payment.reviewed_by_email || '—')}</strong></div>
        </div>
        ${payment.notes ? `<p class="payment-submission-note">${TF.esc(payment.notes)}</p>` : ''}
        ${payment.rejection_reason ? `<div class="notice danger">Rejected: ${TF.esc(payment.rejection_reason)}</div>` : ''}
        <div class="payment-submission-actions">${proof}${reviewActions}</div>
      </article>`);
    }
    TF.$('paymentSubmissionsList').innerHTML = cards.join('') || '<div class="empty">No payment details submitted yet.</div>';
  }

  function activePaymentCount(payments) {
    return (payments || []).filter((payment) => payment.status !== 'rejected').length;
  }

  function paymentSlotValues(slot) {
    const panel = TF.$('paymentSlotPanels')?.querySelector(`[data-payment-slot-panel="${slot}"]`);
    if (!panel) return null;
    return {
      slot,
      date: panel.querySelector('[data-slot-date]')?.value || TF.today(),
      amount: TF.num(panel.querySelector('[data-slot-amount]')?.value),
      account: panel.querySelector('[data-slot-account]')?.value || '',
      method: panel.querySelector('[data-slot-method]')?.value || 'gcash',
      reference: panel.querySelector('[data-slot-reference]')?.value.trim() || '',
      proofInput: panel.querySelector('[data-slot-proof]'),
      notes: panel.querySelector('[data-slot-notes]')?.value.trim() || ''
    };
  }

  function filledPaymentSlots() {
    const panels = Array.from(TF.$('paymentSlotPanels')?.querySelectorAll('[data-payment-slot-panel]') || []);
    return panels.map((panel) => paymentSlotValues(Number(panel.dataset.paymentSlotPanel)))
      .filter((slot) => slot && (
        slot.amount > 0 || slot.account || slot.reference || slot.proofInput?.files?.length || slot.notes
      ));
  }

  function refreshPaymentBatchSummary() {
    if (!activeOrder || !has('paymentBatchSummary')) return;
    const verified = TF.num(activeOrder.verified_total_paid);
    const submittedExisting = activePaymentRecords
      .filter((payment) => payment.status === 'submitted')
      .reduce((sum, payment) => sum + TF.num(payment.amount), 0);
    const draft = filledPaymentSlots().reduce((sum, slot) => sum + TF.num(slot.amount), 0);
    const remaining = Math.max(TF.num(activeOrder.remaining_balance), 0);
    TF.$('paymentBatchSummary').innerHTML =
      `<div><span>Order total</span><strong>${TF.money(activeOrder.total_due)}</strong></div>` +
      `<div><span>Verified</span><strong>${TF.money(verified)}</strong></div>` +
      `<div><span>Already for verification</span><strong>${TF.money(submittedExisting)}</strong></div>` +
      `<div><span>New payment tabs</span><strong>${TF.money(draft)}</strong></div>` +
      `<div><span>Verified balance</span><strong>${TF.money(remaining)}</strong></div>` +
      `<div><span>Available for new tabs</span><strong>${TF.money(Math.max(remaining - submittedExisting, 0))}</strong></div>`;
  }

  function activatePaymentSlot(slot) {
    document.querySelectorAll('button[data-payment-slot-tab]').forEach((button) => button.classList.toggle('active', Number(button.dataset.paymentSlotTab) === slot));
    document.querySelectorAll('#paymentSlotPanels [data-payment-slot-panel]').forEach((panel) => panel.classList.toggle('hidden', Number(panel.dataset.paymentSlotPanel) !== slot));
  }

  function renderPaymentBatch(payments, balance) {
    activePaymentRecords = payments || [];
    const used = activePaymentCount(activePaymentRecords);
    const available = Math.max(0, 5 - used);
    const section = TF.$('addPaymentSection');
    const canAdd = (TF.can('create_orders') || TF.can('edit_orders') || TF.can('confirm_payments'))
      && balance > 0
      && activeOrder
      && !['cancelled','refunded','delivered'].includes(activeOrder.status)
      && available > 0;

    section.classList.toggle('hidden', !canAdd);
    if (!canAdd) {
      if (available <= 0 && balance > 0) {
        TF.$('paymentBatchSummary').innerHTML = '<div class="notice warn">This order already has 5 active payment records. Resolve/reject an incorrect payment before adding another.</div>';
      }
      return;
    }

    TF.$('paymentSlotTabs').innerHTML = Array.from({length:available}, (_, index) =>
      `<button type="button" class="payment-slot-tab ${index === 0 ? 'active' : ''}" data-payment-slot-tab="${index + 1}">Payment ${used + index + 1}</button>`
    ).join('');

    TF.$('paymentSlotPanels').innerHTML = Array.from({length:available}, (_, index) => {
      const slot=index+1;
      return `<section class="payment-slot-panel ${index === 0 ? '' : 'hidden'}" data-payment-slot-panel="${slot}">
        <div class="form-grid cols-3">
          <label>Actual payment date<input data-slot-date type="date" value="${TF.today()}"></label>
          <label>Amount sent<input data-slot-amount type="number" min="0" step="0.01" placeholder="0.00"></label>
          <label>Claimed receiving account<select data-slot-account>${TF.accountOptions(true)}</select></label>
          <label>Payment method<select data-slot-method><option value="gcash">GCash</option><option value="cash">Cash</option><option value="bank">Bank</option><option value="other">Other</option></select></label>
          <label>Reference number<input data-slot-reference placeholder="Required for GCash"></label>
          <label>Payment proof<input data-slot-proof type="file" accept="image/*,application/pdf"><small class="field-help">One proof for this transfer.</small></label>
          <label class="span-3">Note<textarea data-slot-notes placeholder="Optional note for the account handler"></textarea></label>
        </div>
      </section>`;
    }).join('');

    document.querySelectorAll('button[data-payment-slot-tab]').forEach((button) => button.addEventListener('click', () => activatePaymentSlot(Number(button.dataset.paymentSlotTab))));
    TF.$('paymentSlotPanels').addEventListener('input', refreshPaymentBatchSummary);
    TF.$('paymentSlotPanels').addEventListener('change', refreshPaymentBatchSummary);
    refreshPaymentBatchSummary();
  }

  async function openOrder(id, focusPayment = false, focusTracking = false) {
    const order = orders.find((row) => row.id === id);
    if (!order) return;
    const [itemsResult, activityResult, paymentsResult] = await Promise.all([
      TF.state.supa.from('order_items').select('*').eq('order_id', id).order('line_number'),
      TF.state.supa.from('v_order_activity_v14').select('*').eq('order_id', id).order('created_at', { ascending: false }).limit(100),
      TF.state.supa.from('v_payment_verification_queue_v16').select('*').eq('order_id', id).order('submitted_at', { ascending: false, nullsFirst: false }).order('payment_date', { ascending: false })
    ]);
    if (itemsResult.error || activityResult.error || paymentsResult.error) throw itemsResult.error || activityResult.error || paymentsResult.error;
    activeOrder = order;
    activeItems = summarizeStoredItems(itemsResult.data || []);
    TF.$('detailTitle').textContent = `${order.order_number} — ${order.customer_name}`;
    TF.$('detailStatus').innerHTML = closed(order)?workflowStatusPill(order)+' · Read-only record':`${workflowStatusPill(order)} ${TF.num(order.pending_payment_count) > 0 ? TF.statusPill('submitted') : TF.statusPill(order.payment_status)}`;
    TF.$('detailCustomer').textContent = order.customer_name || '—';
    TF.$('detailPhone').textContent = order.phone || '—';
    TF.$('detailFacebook').innerHTML = order.facebook_profile ? `${TF.esc(order.facebook_profile)}<br>${facebookLink(order.facebook_profile, 'Open Facebook / Messenger')}` : '—';
    TF.$('detailAddress').textContent = order.address || '—';
    TF.$('detailOrderDate').textContent = TF.formatDate(order.order_date);
    TF.$('detailPieces').textContent = TF.num(order.total_quantity).toLocaleString();
    TF.$('detailTotal').textContent = TF.money(order.total_due);
    TF.$('detailPaid').textContent = TF.money(order.verified_total_paid);
    TF.$('detailAccount').textContent = order.latest_payment_account_name || '—';
    if (has('detailFulfillment')) TF.$('detailFulfillment').innerHTML = fulfillmentBadge(order);
    TF.$('detailTracking').textContent = isJnt(order) ? (order.tracking_number || 'Not available yet') : 'Not required';
    TF.$('detailItems').innerHTML = activeItems.map((item) => `<div class="simple-line"><strong>${TF.esc(item.category)}</strong><span>${TF.num(item.quantity)} ${unitLabel(item.category_code, TF.num(item.quantity))} • ${TF.money(item.line_total)}</span></div>`).join('') || '<div class="empty">No items.</div>';
    const balance = Math.max(TF.num(order.remaining_balance), 0);
    TF.$('detailBalance').textContent = `Verified balance ${TF.money(balance)}`;
    await renderPaymentSubmissions(paymentsResult.data || []);
    renderPaymentBatch(paymentsResult.data || [], balance);
    TF.$('operationStatus').value = simpleStatus(order);
    for(const option of TF.$('operationStatus').options){option.disabled=!isOldOrder(order)&&option.value!==simpleStatus(order)&&!(option.value==='delivered'&&order.status==='shipped');}
    TF.$('operationMethod').value = order.fulfillment_method || 'unselected';
    TF.$('operationTracking').value = isJnt(order) ? (order.tracking_number || '') : '';
    updateOperationTrackingRule();
    TF.$('operationShippedDate').value = order.shipped_at ? String(order.shipped_at).slice(0, 10) : '';
    TF.$('operationDeliveredDate').value = order.delivered_at ? String(order.delivered_at).slice(0, 10) : '';
    TF.$('operationCourierCost').value = order.courier_cost_finalized ? TF.num(order.actual_courier_cost).toFixed(2) : '';
    TF.$('operationCustomerNote').value = order.customer_update_note || '';
    TF.$('operationStatusNote').value = '';
    TF.$('customerUpdatePreview').textContent = customerUpdate(order);
    TF.$('activityList').innerHTML = (activityResult.data || []).map((activity) => `<div class="timeline-item"><span></span><div><strong>${TF.esc(activity.action.replaceAll('_', ' '))}</strong><small>${TF.formatDateTime(activity.created_at)} • ${TF.esc(activity.full_name || activity.email || 'System')}</small>${activity.old_status !== activity.new_status && simpleStatusFromRaw(activity.old_status) !== simpleStatusFromRaw(activity.new_status) ? `<p>${simpleStatusLabel(simpleStatusFromRaw(activity.old_status))} → ${simpleStatusLabel(simpleStatusFromRaw(activity.new_status))}</p>` : ''}</div></div>`).join('') || '<div class="empty">No activity history yet.</div>';
    TF.$('detailRaw').textContent = order.raw_order_form || 'No original form saved.';
    TF.$('editOrderBtn').classList.toggle('hidden', !TF.can('edit_orders') || ['packing', 'ready_to_ship', 'shipped', 'delivered', 'cancelled', 'refunded'].includes(order.status));
    TF.$('cancelOrderBtn').classList.toggle('hidden', !TF.isManagement() || ['cancelled', 'refunded', 'delivered'].includes(order.status));
    for(const id of ['operationsForm','customerUpdatePreview']){
      TF.$(id).closest('section').classList.toggle('record-hidden',closed(order));
    }
    TF.$('orderDialog').showModal();
    window.NumbersDispatch?.show(order.id);
    if (focusPayment) {
      const pendingCard = TF.$('paymentSubmissionsList').querySelector('.payment-submission-card.submitted');
      if (pendingCard) pendingCard.scrollIntoView({ block: 'center' });
      else if (!TF.$('addPaymentSection').classList.contains('hidden')) TF.$('paymentSlotPanels')?.querySelector('[data-slot-amount]')?.focus();
    }
    if (focusTracking) { if (isJnt(order)) TF.$('operationTracking').focus(); else TF.$('operationStatus').focus(); }
  }

  async function submitPaymentBatch(event) {
    event.preventDefault();
    if (!activeOrder) return;
    const button = TF.$('submitPaymentBatchBtn');
    const slots = filledPaymentSlots();
    if (!slots.length) { TF.toast('Fill at least one payment tab first', true); return; }

    const used = activePaymentCount(activePaymentRecords);
    if (used + slots.length > 5) { TF.toast('Maximum 5 active payment records per order', true); return; }

    const remaining = Math.max(TF.num(activeOrder.remaining_balance), 0);
    const alreadySubmitted = activePaymentRecords
      .filter((payment) => payment.status === 'submitted')
      .reduce((sum, payment) => sum + TF.num(payment.amount), 0);
    const availableForNew = Math.max(remaining - alreadySubmitted, 0);
    const totalDraft = slots.reduce((sum, slot) => sum + TF.num(slot.amount), 0);
    if (totalDraft > availableForNew + 0.02) {
      TF.toast(`New payments total ${TF.money(totalDraft)} but only ${TF.money(availableForNew)} remains after pending verification payments`, true);
      return;
    }

    for (const slot of slots) {
      validatePaymentSubmission(slot.method, slot.account, slot.reference, slot.proofInput?.files?.[0], slot.amount);
    }

    if (!confirm(`Submit ${slots.length} payment record${slots.length === 1 ? '' : 's'} for verification?`)) return;

    TF.setLoading(button,true,'Submitting…');
    let submitted=0;
    try {
      for (const slot of slots) {
        button.textContent = `Submitting ${submitted + 1}/${slots.length}…`;
        const proof = await uploadProof(slot.proofInput);
        const result = await TF.state.supa.rpc('submit_order_payment_v16', {
          p_order_id: activeOrder.id,
          p_payment_date: slot.date || TF.today(),
          p_amount: TF.num(slot.amount),
          p_payment_method: slot.method,
          p_cash_account_id: slot.account,
          p_reference_number: slot.reference,
          p_proof_storage_path: proof,
          p_notes: slot.notes || null
        });
        if (result.error) throw result.error;
        submitted += 1;
      }
      TF.toast(`${submitted} payment${submitted === 1 ? '' : 's'} sent for verification`);
      const orderId=activeOrder.id;
      TF.$('orderDialog').close();
      await loadOrders();
      await openOrder(orderId,true,false);
    } catch (error) {
      if (submitted) TF.toast(`${submitted} payment(s) were saved before the next submission failed`, true);
      throw error;
    } finally {
      TF.setLoading(button,false);
    }
  }

  async function reviewPayment(button) {
    const paymentId = button.dataset.paymentId;
    const decision = button.dataset.reviewPayment;
    const reason = decision === 'reject' ? prompt('Why is this payment being rejected?') : null;
    if (decision === 'reject' && !reason?.trim()) return;
    if (decision === 'confirm' && !confirm('Confirm that this payment is visible in the selected account?')) return;
    TF.setLoading(button, true, decision === 'confirm' ? 'Confirming…' : 'Rejecting…');
    try {
      const orderId = activeOrder?.id;
      const result = await TF.state.supa.rpc('review_submitted_payment_v16', {
        p_payment_id: paymentId,
        p_decision: decision,
        p_rejection_reason: reason
      });
      if (result.error) throw result.error;
      TF.toast(decision === 'confirm' ? 'Payment verified and inventory updated' : 'Payment submission rejected');
      TF.$('orderDialog').close();
      await loadOrders();
      if (orderId) await openOrder(orderId, true, false);
    } catch (error) {
      TF.fail(error, 'Payment review failed');
    } finally {
      TF.setLoading(button, false);
    }
  }

  async function saveOperations(event) {
    event.preventDefault();
    if (!activeOrder) return;
    const button = event.submitter;
    TF.setLoading(button, true, 'Saving…');
    try {
      const method = TF.$('operationMethod').value;
      const desired = TF.$('operationStatus').value;
      if(!isOldOrder(activeOrder)&&desired!==simpleStatus(activeOrder)&&!(desired==='delivered'&&activeOrder.status==='shipped'))throw new Error('Use the new packing and shipment workflow for this order.');
      const tracking = isJnt(method) ? TF.$('operationTracking').value.trim() : '';
      if (['processing', 'delivered'].includes(desired) && !hasFulfillment(method)) throw new Error('Select J&T, Lalamove, or Walk-in / Pickup first.');
      if (desired === 'processing' && (!['paid', 'overpaid'].includes(activeOrder.payment_status) || TF.num(activeOrder.pending_payment_count) > 0)) throw new Error('Verify the full payment before starting processing.');
      if (desired === 'processing' && TF.num(activeOrder.shortage_quantity) > 0) throw new Error('This order is still short on stock.');
      if (desired === 'delivered' && (!['paid', 'overpaid'].includes(activeOrder.payment_status) || TF.num(activeOrder.pending_payment_count) > 0)) throw new Error('Verify the full payment before marking delivered.');
      if (desired === 'delivered' && TF.num(activeOrder.shortage_quantity) > 0) throw new Error('This order is still short on stock.');
      if (desired === 'delivered' && isJnt(method) && !tracking) throw new Error('Add the J&T tracking number before marking the order delivered.');

      const common = {
        p_order_id: activeOrder.id,
        p_fulfillment_method: method,
        p_tracking_number: tracking,
        p_actual_courier_cost: TF.$('operationCourierCost').value.trim() === '' ? null : TF.num(TF.$('operationCourierCost').value),
        p_customer_update_note: TF.$('operationCustomerNote').value,
        p_status_note: TF.$('operationStatusNote').value || `Simple status updated to ${simpleStatusLabel(desired)}`
      };

      if (desired === 'delivered') {
        if (activeOrder.status !== 'shipped' && activeOrder.status !== 'delivered') {
          const shippedResult = await TF.state.supa.rpc('update_order_operations_v14', {
            ...common,
            p_status: 'shipped',
            p_shipped_date: activeOrder.shipped_at ? String(activeOrder.shipped_at).slice(0, 10) : TF.today(),
            p_delivered_date: null
          });
          if (shippedResult.error) throw shippedResult.error;
        }
        const deliveredResult = await TF.state.supa.rpc('update_order_operations_v14', {
          ...common,
          p_status: 'delivered',
          p_shipped_date: activeOrder.shipped_at ? String(activeOrder.shipped_at).slice(0, 10) : TF.today(),
          p_delivered_date: TF.today()
        });
        if (deliveredResult.error) throw deliveredResult.error;
      } else {
        let targetStatus = activeOrder.status;
        if (desired === 'processing' && isOldOrder(activeOrder)) targetStatus = ['packing', 'ready_to_ship', 'shipped'].includes(activeOrder.status) ? activeOrder.status : 'packing';
        if (desired === 'pending' && simpleStatus(activeOrder) !== 'pending') targetStatus = ['paid', 'overpaid'].includes(activeOrder.payment_status) ? 'ready_to_pack' : 'draft';
        const result = await TF.state.supa.rpc('update_order_operations_v14', {
          ...common,
          p_status: targetStatus,
          p_shipped_date: targetStatus === 'shipped' ? (activeOrder.shipped_at ? String(activeOrder.shipped_at).slice(0, 10) : TF.today()) : null,
          p_delivered_date: null
        });
        if (result.error) throw result.error;
      }
      TF.toast(`Order marked ${simpleStatusLabel(desired)}`);
      const id = activeOrder.id;
      TF.$('orderDialog').close();
      await loadOrders();
      await openOrder(id);
    } catch (error) {
      TF.fail(error, 'Order update failed');
    } finally {
      TF.setLoading(button, false);
    }
  }

  async function quickStatus(order, status, quiet = false, reload = true) {
    const result = await TF.state.supa.rpc('update_order_operations_v14', {
      p_order_id: order.id,
      p_status: status,
      p_fulfillment_method: order.fulfillment_method,
      p_tracking_number: isJnt(order) ? order.tracking_number : '',
      p_actual_courier_cost: order.courier_cost_finalized ? order.actual_courier_cost : null,
      p_shipped_date: ['shipped', 'delivered'].includes(status) ? (order.shipped_at ? String(order.shipped_at).slice(0, 10) : TF.today()) : null,
      p_delivered_date: status === 'delivered' ? TF.today() : null,
      p_customer_update_note: order.customer_update_note,
      p_status_note: `Simple status update: ${simpleStatusLabel(simpleStatusFromRaw(status))}`
    });
    if (result.error) throw result.error;
    if (!quiet) TF.toast(`Order marked ${simpleStatusLabel(simpleStatusFromRaw(status))}`);
    if(reload)await loadOrders();
  }

  async function completeOrder(order) {
    if (isJnt(order) && !String(order.tracking_number || '').trim()) {
      TF.toast('Add the J&T tracking number first', true);
      await openOrder(order.id, false, true);
      return;
    }
    if (!confirm(`Mark ${order.order_number} as delivered/completed?`)) return;
    if (order.status !== 'shipped') {
      await quickStatus(order, 'shipped', true);
      order = orders.find((row) => row.id === order.id) || order;
    }
    await quickStatus(order, 'delivered');
  }

  async function setOrderHold(order, hold) {
    if (!TF.can('edit_orders')) throw new Error('You do not have permission to change fulfillment holds.');
    let reason=null;
    if (hold) {
      reason=prompt('Why does this order need attention?');
      if (!reason?.trim()) return;
    } else if (!confirm(`Release ${order.order_number} from Needs Attention?`)) return;

    const result=await TF.state.supa.rpc('fulfillment_action_v2',{
      p_order_id:order.id,
      p_action:hold?'hold':'release_hold',
      p_shipment_row_id:null,
      p_jt_order_number:null,
      p_tracking_number:null,
      p_hold_reason:hold?reason.trim():null
    });
    if(result.error) throw result.error;
    TF.toast(hold?'Order moved to Needs Attention':'Order released from hold');
    await loadOrders();
  }

  async function setOrderFlag(order, flag, enabled) {
    if (!TF.can('edit_orders')) throw new Error('You do not have permission to change order flags.');

    const label = flag === 'delayed' ? 'Delayed' : 'Late Input';
    let reason = null;

    if (enabled) {
      reason = prompt(`Reason for marking ${order.order_number} as ${label}:`, flag === 'late_input' ? 'late input due to backlogs' : '');
      if (reason === null) return;
    } else if (!confirm(`Clear ${label} from ${order.order_number}?`)) {
      return;
    }

    const result = await TF.state.supa.rpc('fulfillment_flag_order_v2', {
      p_order_id: order.id,
      p_flag: flag,
      p_enabled: enabled,
      p_reason: enabled ? (reason || '').trim() : null
    });
    if (result.error) throw result.error;

    TF.toast(enabled ? `${order.order_number} marked ${label}` : `${label} cleared`);
    await loadOrders();
  }

  async function tableAction(event) {
    const pager=event.target.closest('[data-order-page]');
    if(pager){orderPage=Math.max(0,orderPage+(pager.dataset.orderPage==='next'?1:-1));renderOrders();return;}
    if (event.target.id === 'selectAllOrders') {
      const rows = visibleOrders;
      if (event.target.checked) rows.forEach((order) => selectedOrderIds.add(order.id));
      else rows.forEach((order) => selectedOrderIds.delete(order.id));
      renderOrders();
      return;
    }
    const selector = event.target.closest('[data-select-order]');
    if (selector) {
      if (selector.checked) selectedOrderIds.add(selector.dataset.selectOrder);
      else selectedOrderIds.delete(selector.dataset.selectOrder);
      updateBulkBar();
      return;
    }
    const button = event.target.closest('[data-action]');
    if (button) {
      const order = orders.find((row) => row.id === button.dataset.id);
      if (!order) return;
      try {
        if (button.dataset.action === 'view') await openOrder(order.id);
        if (button.dataset.action === 'pay') await openOrder(order.id, true, false);
        if (button.dataset.action === 'processing') {
          if (!hasFulfillment(order)) TF.toast('Set the fulfillment method first', true);
          else if (!['paid', 'overpaid'].includes(order.payment_status) || TF.num(order.pending_payment_count) > 0) TF.toast('Verify the full payment first', true);
          else if (TF.num(order.shortage_quantity) > 0) TF.toast('This order is still short on stock', true);
          else await quickStatus(order, 'packing');
        }
        if (button.dataset.action === 'openTracking') await openOrder(order.id, false, true);
        if (button.dataset.action === 'shipped') {
          if (isJnt(order) && !order.tracking_number) {
            TF.toast('Add the J&T tracking number first', true);
            await openOrder(order.id, false, true);
          } else if (confirm(`Mark ${order.order_number} as shipped/released?`)) {
            await quickStatus(order, 'shipped', true);
          }
        }
        if (button.dataset.action === 'complete') await completeOrder(order);
        if (button.dataset.action === 'hold') await setOrderHold(order,true);
        if (button.dataset.action === 'releaseHold') await setOrderHold(order,false);
        if (button.dataset.action === 'listNotebook') await listFromOrders(order,button);
        if (button.dataset.action === 'startPackingV2') await startPackingFromOrders(order);
        if(button.dataset.action==='parcelStep'){
          button.disabled=true;
          try{await parcelStep(order,button);}finally{button.disabled=false;}
        }
        if (button.dataset.action === 'markPackedV2') await markPackedFromOrders(order);
        if (button.dataset.action === 'markDelayed') await setOrderFlag(order,'delayed',true);
        if (button.dataset.action === 'clearDelayed') await setOrderFlag(order,'delayed',false);
        if (button.dataset.action === 'markLateInput') await setOrderFlag(order,'late_input',true);
        if (button.dataset.action === 'clearLateInput') await setOrderFlag(order,'late_input',false);
      } catch (error) {
        TF.fail(error, 'Order action failed');
      }
      return;
    }
    const row = event.target.closest('[data-open-row]');
    if (row && !event.target.closest('a,button,input,select,textarea,details,summary')) {
      await openOrder(row.dataset.openRow);
    }
  }

  async function cancelOrder() {
    if (!activeOrder) return;
    const reason = prompt('Cancellation reason:');
    if (!reason) return;
    if (!confirm(`Cancel ${activeOrder.order_number}? Reserved or committed stock will be released or returned.`)) return;
    const result = await TF.state.supa.rpc('cancel_order', { p_order_id: activeOrder.id, p_reason: reason });
    if (result.error) throw result.error;
    try{localStorage.setItem('2fly.orderClosed',Date.now().toString());}catch{}
    TF.toast('Order cancelled · saved as a record');
    TF.$('orderDialog').close();
    await loadOrders();
  }

  function updateOrderDateControls() {
    const custom = TF.$('orderDatePreset').value === 'custom';
    TF.$('orderStartWrap').classList.toggle('hidden', !custom);
    TF.$('orderEndWrap').classList.toggle('hidden', !custom);
  }

  function clearOrderFilters() {
    applyFilterState({});
    selectedOrderIds.clear();
    TF.$('savedFiltersSelect').value = '';
    renderOrders();
  }

  async function applyBulkAction() {
    const action = TF.$('bulkOrderAction').value;
    const selected = orders.filter((order) => !closed(order) && selectedOrderIds.has(order.id));
    if (!action) return TF.toast('Choose a bulk action first', true);
    if (!selected.length) return TF.toast('Select at least one order', true);
    const label = { processing: 'start processing', delivered: 'mark delivered', set_courier: 'set fulfillment' }[action];
    if (!confirm(`${label} for ${selected.length} selected order${selected.length === 1 ? '' : 's'}?`)) return;
    const button = TF.$('applyBulkOrderAction');
    TF.setLoading(button, true, 'Applying…');
    const errors = [];
    try {
      for (let order of selected) {
        try {
          if (action === 'processing') {
            if (!hasFulfillment(order)) throw new Error('fulfillment is not selected');
            if (!['paid', 'overpaid'].includes(order.payment_status) || TF.num(order.pending_payment_count) > 0) throw new Error('payment is not fully verified');
            if (TF.num(order.shortage_quantity) > 0) throw new Error('stock is short');
            await quickStatus(order, 'packing');
          } else if (action === 'delivered') {
            if (!isOldOrder(order) && order.status!=='shipped' && !(order.status==='ready_to_ship'&&!isJnt(order))) throw new Error('complete the shipment workflow first');
            if (isJnt(order) && !order.tracking_number) throw new Error('J&T tracking is missing');
            if (order.status==='delivered')continue;
            if (order.status !== 'shipped') await quickStatus(order, 'shipped', true, false);
            await quickStatus(order, 'delivered',true,false);
          } else if (action === 'set_courier') {
            const method = TF.$('bulkCourier').value;
            const result = await TF.state.supa.rpc('update_order_operations_v14', {
              p_order_id: order.id,
              p_status: order.status,
              p_fulfillment_method: method,
              p_tracking_number: isJnt(method) ? order.tracking_number : '',
              p_actual_courier_cost: order.courier_cost_finalized ? order.actual_courier_cost : null,
              p_shipped_date: order.shipped_at ? String(order.shipped_at).slice(0, 10) : null,
              p_delivered_date: order.delivered_at ? String(order.delivered_at).slice(0, 10) : null,
              p_customer_update_note: order.customer_update_note,
              p_status_note: 'Fulfillment updated from Orders page'
            });
            if (result.error) throw result.error;
          }
        } catch (error) {
          errors.push(`${order.order_number}: ${error.message}`);
        }
      }
      selectedOrderIds.clear();
      await loadOrders();
      if (errors.length) {
        console.warn('Bulk action errors', errors);
        TF.toast(`${selected.length - errors.length} updated; ${errors.length} failed`, true);
      } else {
        TF.toast(`${selected.length} order${selected.length === 1 ? '' : 's'} updated`);
      }
    } finally {
      TF.setLoading(button, false);
    }
  }

  function applyQueryFilter() {
    if (!isListPage()) return;
    const params = new URLSearchParams(location.search);
    const value = params.get('filter');
    if (value && [...TF.$('orderFilter').options].some((option) => option.value === value)) TF.$('orderFilter').value = value;
    const assignFromParam = (param, id) => {
      const input = TF.$(id);
      const val = params.get(param);
      if (!input || val === null) return;
      if (input.tagName === 'SELECT' && ![...input.options].some((option) => option.value === val)) return;
      input.value = val;
    };
    assignFromParam('basis', 'orderDateBasis');
    assignFromParam('preset', 'orderDatePreset');
    assignFromParam('start', 'orderStartDate');
    assignFromParam('end', 'orderEndDate');
    assignFromParam('payment', 'orderPaymentFilter');
    assignFromParam('fulfillment', 'orderFulfillmentFilter');
    assignFromParam('sort', 'orderSort');
    assignFromParam('search', 'orderSearch');
    updateOrderDateControls();
  }

  TF.ready.then(async () => {
    fillBase();
    if(isListPage()){
      document.querySelector('.topbar h2').textContent=newOperation?'Orders New Operation':'Orders';
      document.title=(newOperation?'Orders New Operation':'Orders')+' | 2FLY Daily Ops';
      document.querySelector('.page-guide').textContent=newOperation?'From Dec 8, 2026 · List in notebook → Start packing → Mark packed → Create waybill → Await tracking.':'Old orders encoded before Dec 8, 2026. Continue your original manual workflow here.';
      document.querySelector('.orders-workflow-kpis')?.classList.toggle('hidden',!newOperation);
      document.querySelectorAll('[data-order-scope]').forEach(a=>a.classList.toggle('active',a.dataset.orderScope===(newOperation?'new':'old')));
    }
    if (isEntryPage()) {
      renderItems();
      updateConditions();
      TF.$('parseOrderBtn').addEventListener('click', parseOrder);
      TF.$('addItemBtn').addEventListener('click', () => { parsedItems.push({ category_id: '', category_code: '', category: '', sku: '', quantity: 1, unit_price: 0, name: '' }); renderItems(); });
      TF.$('parsedItemsBody').addEventListener('input', editItem);
      TF.$('parsedItemsBody').addEventListener('change', editItem);
      TF.$('parsedItemsBody').addEventListener('click', (event) => {
        const button = event.target.closest('[data-remove]');
        if (!button) return;
        parsedItems.splice(Number(button.dataset.remove), 1);
        renderItems();
      });
      TF.$('orderType').addEventListener('change', updateConditions);
      TF.$('fulfillmentMethod').addEventListener('change', updateConditions);
      TF.$('shippingFee').addEventListener('input', () => updateTotals(true));
      TF.$('saveAwaitingBtn').addEventListener('click', () => saveOrder(false));
      TF.$('saveSubmitBtn').addEventListener('click', () => saveOrder(true));
      document.querySelectorAll('[data-new-payment-tab]').forEach((button)=>button.addEventListener('click',()=>activateNewOrderPaymentTab(Number(button.dataset.newPaymentTab))));
      TF.$('newOrderPaymentPanels')?.addEventListener('input',refreshNewOrderPaymentSummary);
      TF.$('newOrderPaymentPanels')?.addEventListener('change',refreshNewOrderPaymentSummary);
      TF.$('saveEditBtn').addEventListener('click', saveEdit);
      TF.$('cancelEditBtn').addEventListener('click', resetForm);
      if (has('createAnotherOrderBtn')) TF.$('createAnotherOrderBtn').addEventListener('click', () => { resetForm(); window.scrollTo({ top: 0, behavior: 'smooth' }); });
    }
    if (isListPage()) {
      renderSavedFilters();
      applyQueryFilter();
      let searchTimer;
      TF.$('orderSearch').addEventListener('input',()=>{clearTimeout(searchTimer);searchTimer=setTimeout(renderOrders,120);});
      TF.$('orderFilter').addEventListener('change',()=>{
        if(!photoCompletedMode()&&photoCompleted.phase==='loading'){photoAuditGeneration++;photoCompleted={phase:'idle',key:'',ids:new Set(),unknown:0,total:0};}
        if(orderWorkflowTab==='no-photo'&&photoCompletedMode()&&TF.$('orderDatePreset').value==='all'){
          TF.$('orderDatePreset').value='today';updateOrderDateControls();
        }
        if(TF.$('orderFilter').value==='closed'){
          orderWorkflowTab='all';
          TF.$('orderPaymentFilter').value='all';
        }
      });
      ['orderDateBasis', 'orderFilter', 'orderPaymentFilter', 'orderFulfillmentFilter', 'orderSort', 'orderStartDate', 'orderEndDate'].forEach((id) => TF.$(id).addEventListener('change', renderOrders));
      TF.$('orderDatePreset').addEventListener('change', () => { updateOrderDateControls(); renderOrders(); });
      TF.$('clearOrderFilters').addEventListener('click', clearOrderFilters);
      TF.$('saveCurrentFilterBtn').addEventListener('click', saveCurrentFilter);
      TF.$('deleteSavedFilterBtn').addEventListener('click', deleteSavedFilter);
      TF.$('savedFiltersSelect').addEventListener('change', () => {
        const value = TF.$('savedFiltersSelect').value;
        if (value === '') return;
        const filter = savedFilters()[Number(value)];
        if (filter) { applyFilterState(filter.state); renderOrders(); }
      });
      TF.$('applyBulkOrderAction').addEventListener('click', () => applyBulkAction().catch((error) => TF.fail(error, 'Bulk update failed')));
      TF.$('clearBulkSelection').addEventListener('click', () => { selectedOrderIds.clear(); renderOrders(); });
      TF.$('ordersTable').addEventListener('click', tableAction);
      document.querySelectorAll('[data-order-workflow]').forEach((button) => button.addEventListener('click', () => {
        orderWorkflowTab = button.dataset.orderWorkflow || 'all';
        if (['delayed','late','no-photo'].includes(orderWorkflowTab)) TF.$('orderSort').value = 'oldest_order';
        if(orderWorkflowTab==='no-photo'){
          if(TF.$('orderFilter').value==='closed')TF.$('orderFilter').value='all';
          if(photoCompletedMode()&&TF.$('orderDatePreset').value==='all') {TF.$('orderDatePreset').value='today';updateOrderDateControls();}
          if(!photoCompletedMode())refreshActivePhotoIndex();
        }else{photoAuditGeneration++;photoCompleted={phase:'idle',key:'',ids:new Set(),unknown:0,total:0};}
        selectedOrderIds.clear();
        renderOrders();
      }));
      TF.$('refreshDispatchPhotoBtn')?.addEventListener('click',()=>{
        if(photoCompletedMode()){syncCompletedPhotoAudit(true);renderOrders();}
        else refreshActivePhotoIndex(true);
      });
      if(has('ordersTabNoPhoto')){
        window.addEventListener('twofly:parcel-proof-index',event=>{
          if(!ordersLoaded||photoActiveRequest)return;
          const detail=event.detail||{};
          photoActive=detail.error?{phase:'error',ids:new Set(),quota:detail.quota,checkedAt:null}:
            {phase:'ready',ids:new Set(detail.ids||[]),checkedAt:detail.checkedAt};
          if(orderWorkflowTab==='no-photo'&&!photoCompletedMode())renderOrders();else refreshWorkflowTabs();
        });
        const autoPhotoRefresh=()=>{if(!document.hidden&&ordersLoaded&&orderWorkflowTab==='no-photo'&&!photoCompletedMode())refreshActivePhotoIndex();};
        setInterval(autoPhotoRefresh,60000);
        document.addEventListener('visibilitychange',autoPhotoRefresh);
      }
    }
    if (has('orderDialog')) {
      TF.$('closeOrderDialog').addEventListener('click', () => TF.$('orderDialog').close());
      TF.$('closeOrderDialogBottom').addEventListener('click', () => TF.$('orderDialog').close());
      TF.$('paymentBatchForm').addEventListener('submit', submitPaymentBatch);
      TF.$('paymentSubmissionsList').addEventListener('click', (event) => {
        const button = event.target.closest('[data-review-payment]');
        if (button) reviewPayment(button);
      });
      TF.$('operationsForm').addEventListener('submit', saveOperations);
      TF.$('operationMethod').addEventListener('change', updateOperationTrackingRule);
      TF.$('copyOrderItemsBtn').addEventListener('click', () => TF.copyText(`${activeOrder.order_number} — ${activeOrder.customer_name}
${itemText(activeItems)}`, 'Order details copied'));
      TF.$('copyCustomerUpdateBtn').addEventListener('click', () => TF.copyText(TF.$('customerUpdatePreview').textContent, 'Customer update copied'));
      TF.$('copyOriginalBtn').addEventListener('click', () => TF.copyText(activeOrder?.raw_order_form || '', 'Original order form copied'));
      TF.$('editOrderBtn').addEventListener('click', () => activeOrder && startEdit(activeOrder).catch((error) => TF.fail(error, 'Edit failed')));
      TF.$('cancelOrderBtn').addEventListener('click', () => cancelOrder().catch((error) => TF.fail(error, 'Cancellation failed')));
    }
    window.addEventListener('twofly:refresh', () => loadOrders().catch((error) => TF.fail(error, 'Orders failed')));
    await loadOrders();
  }).catch((error) => TF.fail(error, 'Orders failed'));

})();

