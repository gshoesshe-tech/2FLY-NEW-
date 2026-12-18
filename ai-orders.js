(() => {
  'use strict';

  const TF = window.TwoFly;
  const Parser = window.TwoFlyAIParser;
  let records = [];
  let savingBatch = false;
  const SAFE_TEST = new URLSearchParams(location.search).get('safe') === '1';

  // GCash identifiers visible on the user's four QR/account screens.
  // We resolve these clues to the live cash_accounts rows by account name,
  // so no Supabase account UUID is hard-coded here.
  const GCASH_ACCOUNT_CLUES = [
    {
      account_name: 'GCash Marian Isabelle Diaz',
      mobile_prefixes: ['0946245'],
      user_id_suffixes: ['9L3P8W'],
      masked_name_patterns: [/MA\W*N\s+IS\W*E\s+D/i],
      aliases: ['MARIAN','ISABELLE','MARIANISABELLE','DIAZ']
    },
    {
      account_name: 'GCash Lorna D.',
      mobile_prefixes: ['0912669', '63912669'],
      user_id_suffixes: ['X3Y8UH'],
      masked_name_patterns: [/LO\W*A\s+D/i],
      aliases: ['LORNA','LORNAD']
    },
    {
      account_name: 'GCash Monaliza V.',
      mobile_prefixes: ['0960597'],
      user_id_suffixes: ['8E50BK'],
      masked_name_patterns: [/MO\W*A\s+V/i],
      aliases: ['MONA','MONALIZA','MONALIZAV']
    },
    {
      account_name: 'GCash Myra V.',
      mobile_prefixes: ['0994983'],
      user_id_suffixes: ['7WB1IW'],
      masked_name_patterns: [/MY\W*A\s+V/i],
      aliases: ['MYRA','MYRAV']
    }
  ];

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

  function representativeProduct(categoryId, preferredSku) {
    const preferred = TF.state.productByCode.get(String(preferredSku || '').toUpperCase());
    if (preferred && preferred.category_id === categoryId && preferred.active) return preferred;
    return TF.state.products.find((product) => product.category_id === categoryId && product.active) || null;
  }

  function fulfillmentLabel(value) {
    if (value === 'jnt') return 'J&T';
    if (value === 'lalamove') return 'Lalamove';
    if (value === 'walk_in') return 'Walk-in / Pickup';
    return 'Not selected';
  }

  function expectedTotal(record) {
    return TF.num(record.product_total) + (record.fulfillment === 'jnt' ? TF.num(record.shipping_fee) : 0);
  }

  function mapParsedForm(parsed, index) {
    const errors = [];
    const warnings = [...(parsed.warnings || [])];
    const items = [];

    for (const group of parsed.groups || []) {
      const bundleGroup = isBusinessBundleLabel(group.label);
      const category = bundleGroup
        ? brandedShirtsCategory()
        : TF.state.aliasToCategory.get(TF.normalizeCategoryLabel(group.label));
      if (!category) {
        errors.push(bundleGroup
          ? 'Branded Shirts category is required before Business Bundles can be converted.'
          : 'Unknown category: ' + group.label);
        continue;
      }

      const quantity = bundleGroup ? expandedBundleQuantity(group) : TF.num(group.quantity);
      const amount = TF.num(group.amount);
      if (group.amount === null || group.amount === undefined) {
        errors.push(category.name + ': Category Amount is missing.');
        continue;
      }
      if (quantity <= 0) {
        errors.push(category.name + ': quantity is missing or zero.');
        continue;
      }

      const preferredSku = bundleGroup ? null : (group.items || []).find((sourceItem) => {
        const product = TF.state.productByCode.get(String(sourceItem.sku || '').toUpperCase());
        return product && product.category_id === category.id;
      });
      const product = representativeProduct(category.id, preferredSku && preferredSku.sku);
      if (!product) {
        errors.push(category.name + ': no active product is configured in 2FLY Numbers.');
        continue;
      }

      if (bundleGroup) {
        const legacyFp20 = (group.items || []).some((item) => String(item.sku || '').toUpperCase() === 'FP20');
        warnings.push('Business Bundles converted to ' + quantity + ' Branded Shirts for inventory' + (legacyFp20 ? ' (FP20 kept as 20 shirts per bundle).' : ' (10 shirts per bundle).'));
      }

      items.push({
        category_id: category.id,
        category_code: category.code,
        category_name: category.name,
        sku: product.code,
        quantity: quantity,
        amount: amount,
        unit_price: quantity > 0 ? amount / quantity : 0,
        source_items: group.items || []
      });
    }

    const calculated = items.reduce((sum, item) => sum + TF.num(item.amount), 0);
    if (parsed.product_total && Math.abs(TF.num(parsed.product_total) - calculated) > 0.02) {
      errors.push('Product total mismatch: form says ' + TF.money(parsed.product_total) + ', valid categories equal ' + TF.money(calculated) + '.');
    }

    return {
      id: crypto.randomUUID(),
      index: index + 1,
      raw: parsed.raw,
      customer_name: parsed.customer_name || '',
      phone: parsed.phone || '',
      address: parsed.address || '',
      facebook_profile: parsed.facebook_profile || '',
      notes: parsed.notes || '',
      order_date: '',
      order_date_override: false,
      late_input: false,
      delayed: false,
      fulfillment: '',
      shipping_fee: '',
      shipping_fee_source: '',
      shipping_review_message: '',
      shipping_warning: '',
      product_total: parsed.product_total || calculated,
      total_quantity: items.reduce((sum, item) => sum + TF.num(item.quantity), 0),
      items: items,
      warnings: warnings,
      base_errors: errors,
      payment_enabled: true,
      payment_method: 'gcash',
      payment_date: '',
      payment_date_manual: false,
      payment_amount: parsed.product_total || calculated,
      payment_amount_auto: true,
      payment_account_id: '',
      payment_reference: '',
      payment_proof: null,
      ocr_status: '',
      ocr_message: '',
      ocr_progress: 0,
      ocr_amount: null,
      ocr_reference: '',
      ocr_date: '',
      ocr_account_id: '',
      ocr_account_confidence: '',
      duplicate_payment_refs: [],
      duplicate_payment_checking: false,
      extra_payments: Array.from({length:4},()=>({
        payment_enabled:false,
        payment_method:'gcash',
        payment_date:'',
        payment_date_manual:false,
        payment_amount:0,
        payment_amount_auto:false,
        payment_account_id:'',
        payment_reference:'',
        payment_proof:null,
        ocr_status:'',
        ocr_message:'',
        ocr_progress:0,
        ocr_amount:null,
        ocr_reference:'',
        ocr_date:'',
        ocr_account_id:'',
        ocr_account_confidence:'',
        duplicate_payment_refs:[],
        duplicate_payment_checking:false
      })),
      active_payment_slot:1,
      duplicate_matches: [],
      allow_duplicate: false,
      saved: false,
      saved_order_id: '',
      saved_order_number: '',
      save_error: ''
    };
  }

  function paymentState(record,slot){
    return slot===1 ? record : record.extra_payments?.[slot-2] || null;
  }

  function paymentSlots(record){
    return [1,2,3,4,5].map(slot=>({slot,state:paymentState(record,slot)})).filter(row=>row.state);
  }

  function activePaymentSlots(record){
    return paymentSlots(record).filter(({state})=>state.payment_enabled);
  }

  // Use the earliest active transfer instead of the upload date.
  // Keep each transfer's actual payment date independent.
  function validIsoDate(value){
    if(!/^\d{4}-\d{2}-\d{2}$/.test(value||'')) return false;
    const [year,month,day]=value.split('-');
    return dateToIso(year,month,day)===value;
  }

  function syncOrderDate(record){
    if(record.saved || record.order_date_override) return;
    const active=activePaymentSlots(record);
    if(!active.length){
      record.order_date=TF.today();
      return;
    }
    const dates=active.map(({state})=>state.payment_date)
      .filter(date=>validIsoDate(date)&&date<=TF.today()).sort();
    record.order_date=dates[0]||'';
  }

  function orderDateHint(record){
    if(!activePaymentSlots(record).length) return 'No payment entered. Use the actual order date.';
    if(record.order_date_override) return 'Manual override. Receipt dates stay unchanged.';
    return 'Automatically uses the earliest payment date. Edit the payment date below.';
  }

  function enteredPaymentTotal(record){
    return activePaymentSlots(record).reduce((sum,{state})=>sum+TF.num(state.payment_amount),0);
  }

  function recalculateShippingFromPayments(record){
    if(record.fulfillment!=='jnt'){
      record.shipping_fee='0';
      record.shipping_fee_source='fulfillment';
      record.shipping_review_message='';
      return;
    }
    if(record.shipping_fee_source==='manual') return;
    const total=enteredPaymentTotal(record);
    const diff=roundMoney(total-TF.num(record.product_total));
    if(diff>=0){
      record.shipping_fee=diff.toFixed(2);
      record.shipping_fee_source='payment_sum';
      record.shipping_review_message=diff===0?'J&T shipping currently calculates to ₱0. Review before saving.':'';
      return;
    }
    record.shipping_fee='';
    record.shipping_fee_source='';
    record.shipping_review_message='Partial payments total '+TF.money(total)+'. Enter J&T shipping manually, or add the remaining payment(s) so shipping can be calculated.';
  }

  function issues(record) {
    const list = [...record.base_errors];
    if (!record.customer_name.trim()) list.push('Customer name is required.');
    if (!record.items.length) list.push('No valid categories were detected.');
    if (!record.fulfillment) list.push('Choose fulfillment.');
    if (!validIsoDate(record.order_date)) list.push(record.order_date_override || !activePaymentSlots(record).length ? 'Enter a valid order date.' : 'Enter the payment date to set the order date.');
    if (record.fulfillment === 'jnt' && String(record.shipping_fee).trim() === '') list.push('Enter the J&T shipping fee.');
    if (record.shipping_review_message) list.push(record.shipping_review_message);

    const active=activePaymentSlots(record);
    for(const {slot,state:payment} of active){
      const prefix='Payment '+slot+': ';
      if (TF.num(payment.payment_amount) <= 0) list.push(prefix+'amount is required.');
      if (!validIsoDate(payment.payment_date) || payment.payment_date > TF.today()) list.push(prefix+'enter the actual payment date from the receipt.');
      if (!payment.payment_account_id) list.push(prefix+'select the receiving account.');
      if (payment.ocr_status==='reading') list.push(prefix+'Wait for the screenshot reader to finish.');
      if (payment.payment_method === 'gcash' && !validPaymentReference(payment.payment_reference)) list.push(prefix+'Enter the exact payment reference from the receipt (GCash or bank transfer).');
      if (payment.payment_method === 'gcash' && !payment.payment_proof) list.push(prefix+'GCash payment proof is required.');
      if ((payment.duplicate_payment_refs||[]).length) list.push(prefix+'this GCash reference number is already used on another payment.');
    }

    if (record.duplicate_matches.length && !record.allow_duplicate) list.push('Possible duplicate needs confirmation.');
    return [...new Set(list)];
  }

  function recordStatus(record) {
    if (record.saved) return { label: 'Saved', tone: 'ok' };
    const problemCount = issues(record).length;
    if (problemCount) return { label: 'Needs review', tone: 'warn' };
    return { label: 'Ready', tone: 'ok' };
  }

  function accountOptions(selected) {
    return '<option value="">Select account</option>' + TF.state.accounts.map((account) =>
      '<option value="' + TF.esc(account.id) + '"' + (account.id === selected ? ' selected' : '') + '>' + TF.esc(account.name) + '</option>'
    ).join('');
  }

  function sourceItemsHtml(item) {
    if (!item.source_items || !item.source_items.length) return '<small class="muted">Category total from order form</small>';
    return '<small class="ai-source-items">' + item.source_items.map((source) => {
      const size = source.size ? ' · ' + TF.esc(source.size) : '';
      return TF.esc(source.sku) + size + ' ×' + TF.num(source.quantity);
    }).join('<br>') + '</small>';
  }

  function paymentOcrHtml(payment){
    const tone=payment.ocr_status==='done'?'ok':payment.ocr_status==='error'?'danger':'info';
    if(!payment.ocr_status) return '';
    return '<div class="notice '+tone+' ai-ocr-status"><strong>'+
      (payment.ocr_status==='reading'?'Reading payment screenshot…':payment.ocr_status==='done'?'Screenshot read':'Screenshot reader needs review')+
      '</strong><br><span>'+TF.esc(payment.ocr_message||'')+'</span></div>';
  }

  function aiPaymentPanelHtml(record,slot){
    const payment=paymentState(record,slot);
    if(!payment) return '';
    const expected=expectedTotal(record);
    const shownAmount=payment.payment_amount_auto?expected:TF.num(payment.payment_amount);
    const active=Number(record.active_payment_slot||1)===slot;
    return '<section class="ai-payment-slot-panel'+(active?'':' hidden')+'" data-ai-payment-panel="'+slot+'">'+
      '<label class="ai-payment-toggle"><input type="checkbox" data-ai-payment-field="payment_enabled" data-slot="'+slot+'" data-id="'+record.id+'"'+(payment.payment_enabled?' checked':'')+(record.saved?' disabled':'')+'> <strong>Use Payment '+slot+'</strong></label>'+
      (payment.payment_enabled
        ? '<div class="ai-order-grid ai-payment-fields">'+
            '<label class="span-2 ai-proof-upload">Upload GCash screenshot / payment proof<input type="file" accept="image/*" data-ai-proof data-slot="'+slot+'" data-id="'+record.id+'"'+(record.saved?' disabled':'')+'><small>'+(payment.payment_proof?TF.esc(payment.payment_proof.name)+' selected':'Upload this transfer screenshot. OCR will read amount, reference, date, and receiving account.')+'</small></label>'+
            '<div class="span-2">'+paymentOcrHtml(payment)+'</div>'+
            '<label>Amount sent<input type="number" min="0" step="0.01" data-ai-payment-field="payment_amount" data-slot="'+slot+'" data-id="'+record.id+'" value="'+TF.num(shownAmount).toFixed(2)+'"'+(record.saved?' disabled':'')+'></label>'+
            '<label>Reference number<input data-ai-payment-field="payment_reference" data-slot="'+slot+'" data-id="'+record.id+'" value="'+TF.esc(payment.payment_reference||'')+'" placeholder="Exact payment reference (GCash or bank)"'+(record.saved?' disabled':'')+'></label>'+
            '<label>Receiving account<select data-ai-payment-field="payment_account_id" data-slot="'+slot+'" data-id="'+record.id+'"'+(record.saved?' disabled':'')+'>'+accountOptions(payment.payment_account_id)+'</select></label>'+
            '<label>Payment date<input type="date" data-ai-payment-field="payment_date" data-slot="'+slot+'" data-id="'+record.id+'" value="'+TF.esc(payment.payment_date||'')+'"'+(record.saved?' disabled':'')+'></label>'+
            '<label>Method<select data-ai-payment-field="payment_method" data-slot="'+slot+'" data-id="'+record.id+'"'+(record.saved?' disabled':'')+'><option value="gcash"'+(payment.payment_method==='gcash'?' selected':'')+'>GCash</option><option value="cash"'+(payment.payment_method==='cash'?' selected':'')+'>Cash</option><option value="bank"'+(payment.payment_method==='bank'?' selected':'')+'>Bank</option><option value="other"'+(payment.payment_method==='other'?' selected':'')+'>Other</option></select></label>'+
          '</div>'
        : '<p class="muted">Turn this slot on only when the customer has another separate payment.</p>')+
    '</section>';
  }

  function aiPaymentBoxHtml(record){
    const active=Number(record.active_payment_slot||1);
    const total=enteredPaymentTotal(record);
    return '<section class="ai-payment-box ai-multi-payment-box">'+
      '<div class="ai-payment-heading"><div><strong>Partial payments — up to 5</strong><small>Each transfer has its own proof, reference, receiving account, and OCR result.</small></div><span class="pill">'+activePaymentSlots(record).length+'/5 used</span></div>'+
      '<div class="ai-payment-slot-tabs">'+[1,2,3,4,5].map(slot=>{
        const p=paymentState(record,slot);
        return '<button type="button" class="payment-slot-tab '+(active===slot?'active':'')+'" data-ai-payment-tab="'+slot+'" data-id="'+record.id+'">Payment '+slot+(p?.payment_enabled?' ✓':'')+'</button>';
      }).join('')+'</div>'+
      [1,2,3,4,5].map(slot=>aiPaymentPanelHtml(record,slot)).join('')+
      '<div class="ai-payment-total-summary"><span>Payments entered</span><strong>'+TF.money(total)+'</strong><small>Order total: '+TF.money(expectedTotal(record))+'</small></div>'+
    '</section>';
  }

  function cardHtml(record) {
    const status = recordStatus(record);
    const currentIssues = issues(record);
    const shippingDisabled = record.fulfillment !== 'jnt';
    const shippingValue = record.fulfillment === 'jnt' ? record.shipping_fee : '0';
    const expected = expectedTotal(record);
    const paymentAmount = record.payment_amount_auto ? expected : TF.num(record.payment_amount);
    const dynamicWarnings = [...record.warnings];
    if (record.shipping_warning) dynamicWarnings.push(record.shipping_warning);
    const warningHtml = dynamicWarnings.length
      ? '<div class="notice warn ai-card-warning">' + dynamicWarnings.map((x) => '• ' + TF.esc(x)).join('<br>') + '</div>'
      : '';
    const duplicatePaymentRows = paymentSlots(record).flatMap(({slot,state}) =>
      (state.duplicate_payment_refs||[]).map(match=>({slot,match}))
    );
    const duplicatePaymentHtml = duplicatePaymentRows.length
      ? '<div class="notice danger ai-card-warning"><strong>Duplicate GCash reference.</strong><br>' +
          duplicatePaymentRows.map(({slot,match}) => 'Payment '+slot+' — '+TF.esc((match.order_number ? match.order_number + ' — ' : '') + (match.status || 'payment') + ' — ' + TF.money(match.amount || 0) + ' — ' + (match.payment_date || ''))).join('<br>') +
        '</div>'
      : '';
    const duplicateHtml = record.duplicate_matches.length
      ? '<div class="notice danger ai-card-warning"><strong>Possible duplicate found.</strong><br>' +
          record.duplicate_matches.map((x) => TF.esc((x.order_number || 'Order') + ' — ' + (x.customer_name || '') + ' — ' + TF.money(x.total_due))).join('<br>') +
          '<label class="ai-duplicate-confirm"><input type="checkbox" data-ai-field="allow_duplicate" data-id="' + record.id + '"' + (record.allow_duplicate ? ' checked' : '') + '> I checked this and want to save anyway.</label></div>'
      : '';
    const savedHtml = record.saved
      ? '<div class="notice ok"><strong>' + TF.esc(record.saved_order_number || 'Order saved') + '</strong> is now in 2FLY Numbers.' + (record.saved_order_id ? ' <a class="btn small" href="./orderpage.html?open=' + encodeURIComponent(record.saved_order_id) + '">View order</a>' : '') + '</div>'
      : '';
    return '<article class="card ai-order-card" data-card-id="' + record.id + '">' +
      '<div class="card-head ai-order-card-head"><div><span class="eyebrow">ORDER ' + record.index + '</span><h3>' + TF.esc(record.customer_name || 'Unnamed customer') + '</h3><p>' + TF.num(record.total_quantity).toLocaleString() + ' pcs • ' + TF.money(record.product_total) + ' products</p></div>' +
      '<span class="pill ' + status.tone + '" data-card-status>' + status.label + '</span></div>' +
      '<div class="card-body stack">' +
        savedHtml +
        '<div class="ai-order-grid">' +
          '<label>Name<input data-ai-field="customer_name" data-id="' + record.id + '" value="' + TF.esc(record.customer_name) + '"' + (record.saved ? ' disabled' : '') + '></label>' +
          '<label>Phone<input data-ai-field="phone" data-id="' + record.id + '" value="' + TF.esc(record.phone) + '"' + (record.saved ? ' disabled' : '') + '></label>' +
          '<label class="span-2">Address<textarea data-ai-field="address" data-id="' + record.id + '"' + (record.saved ? ' disabled' : '') + '>' + TF.esc(record.address) + '</textarea></label>' +
          '<label class="span-2">Notes<textarea data-ai-field="notes" data-id="' + record.id + '"' + (record.saved ? ' disabled' : '') + '>' + TF.esc(record.notes) + '</textarea></label>' +
          '<div><label>Order date<input type="date" data-ai-field="order_date" data-id="' + record.id + '" value="' + TF.esc(record.order_date) + '"' + (record.saved || (activePaymentSlots(record).length && !record.order_date_override) ? ' disabled' : '') + '><small>' + TF.esc(orderDateHint(record)) + '</small></label>' +
            (activePaymentSlots(record).length ? '<label style="display:flex;align-items:center;gap:8px;margin-top:6px"><input type="checkbox" style="width:auto" data-ai-field="order_date_override" data-id="' + record.id + '"' + (record.order_date_override ? ' checked' : '') + (record.saved ? ' disabled' : '') + '> Use a different order date</label>' : '') +
          '</div>' +
          '<label>Fulfillment<select data-ai-field="fulfillment" data-id="' + record.id + '"' + (record.saved ? ' disabled' : '') + '>' +
            '<option value="">Choose fulfillment</option>' +
            '<option value="jnt"' + (record.fulfillment === 'jnt' ? ' selected' : '') + '>J&T</option>' +
            '<option value="lalamove"' + (record.fulfillment === 'lalamove' ? ' selected' : '') + '>Lalamove</option>' +
            '<option value="walk_in"' + (record.fulfillment === 'walk_in' ? ' selected' : '') + '>Walk-in / Pickup</option>' +
          '</select></label>' +
        '</div>' +

        '<div class="table-wrap"><table class="ai-order-items"><thead><tr><th>Category</th><th>Qty</th><th>Amount</th><th>Source details</th></tr></thead><tbody>' +
          record.items.map((item) => '<tr><td><strong>' + TF.esc(item.category_name) + '</strong></td><td>' + TF.num(item.quantity).toLocaleString() + '</td><td><strong>' + TF.money(item.amount) + '</strong></td><td>' + sourceItemsHtml(item) + '</td></tr>').join('') +
        '</tbody></table></div>' +

        '<div class="ai-money-grid">' +
          '<div><span>Product total</span><strong>' + TF.money(record.product_total) + '</strong></div>' +
          '<label class="' + (record.fulfillment === 'jnt' && String(record.shipping_fee).trim() === '' ? 'field-attention' : '') + '">Customer shipping fee' +
            '<input type="number" min="0" step="0.01" placeholder="' + (record.fulfillment === 'jnt' ? 'Auto from payment proof' : '₱0') + '" data-ai-field="shipping_fee" data-id="' + record.id + '" value="' + TF.esc(shippingValue) + '"' + (shippingDisabled || record.saved ? ' disabled' : '') + '>' +
            '<small>' + (record.fulfillment === 'jnt'
              ? (['payment','payment_sum'].includes(record.shipping_fee_source)
                ? 'Auto-calculated from entered payments: total sent − product total.'
                : 'Upload the payment proof to calculate shipping automatically, or enter it manually.')
              : record.fulfillment ? fulfillmentLabel(record.fulfillment) + ': customer shipping charge is ₱0.' : 'Choose fulfillment first.') + '</small>' +
          '</label>' +
          '<div><span>Expected customer total</span><strong data-expected-total>' + TF.money(expected) + '</strong></div>' +
        '</div>' +

        '<div class="notice info"><strong>Priority flags (optional)</strong><div style="display:flex;gap:20px;flex-wrap:wrap;margin:8px 0"><label style="display:flex;align-items:center;gap:8px"><input type="checkbox" style="width:auto" data-ai-field="late_input" data-id="' + record.id + '"' + (record.late_input ? ' checked' : '') + (record.saved ? ' disabled' : '') + '> Mark as Late Input</label><label style="display:flex;align-items:center;gap:8px"><input type="checkbox" style="width:auto" data-ai-field="delayed" data-id="' + record.id + '"' + (record.delayed ? ' checked' : '') + (record.saved ? ' disabled' : '') + '> Mark as Delayed</label></div><small>Saved with this order. Select either or both if needed.</small></div>' +
        aiPaymentBoxHtml(record) +

        warningHtml + duplicatePaymentHtml + duplicateHtml +
        '<div class="notice danger' + (currentIssues.length ? '' : ' hidden') + '" data-card-issues>' + currentIssues.map((x) => '• ' + TF.esc(x)).join('<br>') + '</div>' +
        (record.save_error ? '<div class="notice danger">' + TF.esc(record.save_error) + '</div>' : '') +
        '<div class="ai-card-actions">' +
          '<button class="btn primary" data-ai-save="' + record.id + '"' + (record.saved || currentIssues.length || SAFE_TEST ? ' disabled' : '') + '>' + (record.saved ? 'Saved' : (SAFE_TEST ? 'Safe Test' : 'Save Order')) + '</button>' +
          '<button class="btn" data-ai-remove="' + record.id + '"' + (record.saved ? ' disabled' : '') + '>Remove from batch</button>' +
        '</div>' +
      '</div>' +
    '</article>';
  }

  function render() {
    records.forEach(syncOrderDate);
    const modeNotice = TF.$('aiModeNotice');
    if (modeNotice) {
      modeNotice.className = 'notice ' + (SAFE_TEST ? 'info' : 'ok');
      modeNotice.innerHTML = SAFE_TEST
        ? '<strong>SAFE TEST MODE.</strong> Parsing, shipping, validation and payment review work normally, but saving is disabled.'
        : '<strong>LIVE AI ORDER INTAKE.</strong> Approved orders are saved directly into the normal 2FLY Numbers workflow and payments remain For Verification.';
    }
    TF.$('aiDetectedCount').textContent = records.length.toLocaleString();
    TF.$('aiSavedCount').textContent = records.filter((record) => record.saved).length.toLocaleString();
    TF.$('aiReadyCount').textContent = records.filter((record) => !record.saved && issues(record).length === 0).length.toLocaleString();
    TF.$('aiReviewCount').textContent = records.filter((record) => !record.saved && issues(record).length > 0).length.toLocaleString();
    TF.$('aiBatchTools').classList.toggle('hidden', records.length === 0);
    TF.$('aiOrdersList').innerHTML = records.length
      ? records.map(cardHtml).join('')
      : '<div class="empty ai-empty-state">Paste your orders above to start.</div>';
  }

  function refreshDerived(record) {
    syncOrderDate(record);
    if (record.fulfillment !== 'jnt') record.shipping_fee = '0';
    const expected = expectedTotal(record);
    if (record.payment_amount_auto) record.payment_amount = expected;
    const card = document.querySelector('[data-card-id="' + record.id + '"]');
    if (card) {
      const dateInput = card.querySelector('[data-ai-field="order_date"]');
      if (dateInput && dateInput.disabled && !record.saved) dateInput.value = record.order_date;
      const total = card.querySelector('[data-expected-total]');
      if (total) total.textContent = TF.money(expected);
      const paymentAmountInput = card.querySelector('[data-ai-payment-field="payment_amount"][data-slot="1"]');
      if (paymentAmountInput && record.payment_amount_auto) paymentAmountInput.value = expected.toFixed(2);
      const status = recordStatus(record);
      const statusEl = card.querySelector('[data-card-status]');
      if (statusEl) {
        statusEl.className = 'pill ' + status.tone;
        statusEl.textContent = status.label;
      }
      const issueBox = card.querySelector('[data-card-issues]');
      const currentIssues = issues(record);
      if (issueBox) {
        issueBox.classList.toggle('hidden', currentIssues.length === 0);
        issueBox.innerHTML = currentIssues.map((x) => '• ' + TF.esc(x)).join('<br>');
      }
      const saveButton = card.querySelector('[data-ai-save]');
      if (saveButton) saveButton.disabled = record.saved || SAFE_TEST || currentIssues.length > 0;
    }
    TF.$('aiReadyCount').textContent = records.filter((row) => !row.saved && issues(row).length === 0).length.toLocaleString();
    TF.$('aiReviewCount').textContent = records.filter((row) => !row.saved && issues(row).length > 0).length.toLocaleString();
  }

  function analyze() {
    const raw = TF.$('aiBulkPaste').value;
    const forms = Parser.splitForms(raw);
    if (!forms.length) {
      TF.toast('Paste at least one 2FLY order form first', true);
      return;
    }
    records = forms.map((form, index) => mapParsedForm(Parser.parseForm(form), index));
    TF.$('aiBatchNotice').classList.remove('hidden');
    TF.$('aiBatchNotice').innerHTML = '<strong>' + records.length + ' order' + (records.length === 1 ? '' : 's') + ' detected.</strong> Nothing has been saved yet. Review fulfillment, J&T shipping, and optional payment details below.';
    render();
  }

  async function compressProof(file) {
    if (!file || file.type === 'application/pdf' || !String(file.type || '').startsWith('image/')) return file;
    if (file.size <= 450000 || !('createImageBitmap' in window)) return file;
    let bitmap;
    try {
      bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d');
      if (!context) return file;
      let best = null;
      for (const longest of [1800, 1600, 1400, 1200]) {
        const scale = Math.min(1, longest / Math.max(bitmap.width, bitmap.height));
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        context.fillStyle = '#fff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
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
      return new File([best], base + '.jpg', { type: 'image/jpeg', lastModified: Date.now() });
    } catch (error) {
      console.warn('AI Intake proof compression skipped:', error);
      return file;
    } finally {
      if (bitmap && bitmap.close) bitmap.close();
    }
  }

  async function uploadProofFile(file) {
    const prepared = await compressProof(file);
    if (prepared.size > 8 * 1024 * 1024) throw new Error('Payment proof is too large. Use a screenshot or file below 8 MB.');
    const safe = prepared.name.replace(/[^a-zA-Z0-9._-]/g, '-');
    const path = TF.state.session.user.id + '/' + TF.today() + '/' + crypto.randomUUID() + '-' + safe;
    const result = await TF.state.supa.storage.from('payment-proofs').upload(path, prepared, {
      contentType: prepared.type || 'application/octet-stream',
      upsert: false
    });
    if (result.error) throw result.error;
    return path;
  }

  async function findDuplicates(record, fingerprint) {
    const result = await TF.state.supa.rpc('check_duplicate_order_v14', {
      p_phone: record.phone.trim(),
      p_customer_name: record.customer_name.trim(),
      p_total_due: expectedTotal(record),
      p_order_date: record.order_date,
      p_form_fingerprint: fingerprint
    });
    if (result.error) throw result.error;
    return result.data || [];
  }

  async function saveRecord(record) {
    if (record.saved) return true;
    record.save_error = '';
    syncOrderDate(record);
    const currentIssues = issues(record);
    if (currentIssues.length) {
      render();
      return false;
    }

    const activePayments=activePaymentSlots(record);
    for(const {state:payment} of activePayments){
      if(payment.payment_method==='gcash' && String(payment.payment_reference||'').trim()){
        await checkPaymentReferenceDuplicate(record,payment);
        if((payment.duplicate_payment_refs||[]).length){
          render();
          return false;
        }
      }
    }

    const fingerprint = await TF.sha256(record.raw);
    if (!record.allow_duplicate) {
      const matches = await findDuplicates(record, fingerprint);
      if (matches.length) {
        record.duplicate_matches = matches;
        render();
        return false;
      }
    }

    const order = {
      raw_order_form: record.raw,
      form_fingerprint: fingerprint,
      customer_name: record.customer_name.trim(),
      phone: record.phone.trim(),
      facebook_profile: record.facebook_profile.trim(),
      address: record.address.trim(),
      order_type: 'regular',
      fulfillment_method: record.fulfillment,
      order_date: record.order_date,
      expected_release_date: null,
      shipping_fee_due: record.fulfillment === 'jnt' ? TF.num(record.shipping_fee) : 0,
      actual_courier_cost: 0,
      notes: record.notes.trim()
    };

    const orderItems = record.items.map((item) => ({
      sku: String(item.sku).toUpperCase(),
      size: '',
      quantity: TF.num(item.quantity),
      unit_price: TF.num(item.unit_price)
    }));

    let result;
    let remainingPayments=[];
    if(activePayments.length){
      const first=activePayments[0].state;
      const proofPath=await uploadProofFile(first.payment_proof);
      const payment={
        payment_date:first.payment_date,
        amount:first.payment_amount_auto?expectedTotal(record):TF.num(first.payment_amount),
        payment_method:first.payment_method,
        cash_account_id:first.payment_account_id,
        reference_number:String(first.payment_reference||'').trim(),
        proof_storage_path:proofPath,
        notes:null
      };
      result=(record.late_input||record.delayed)
        ? await TF.state.supa.rpc('create_intake_order_ops_v1',{p_order:order,p_items:orderItems,p_payment:payment,p_late:!!record.late_input,p_delayed:!!record.delayed})
        : await TF.state.supa.rpc('create_order_with_payment_submission_v16',{p_order:order,p_items:orderItems,p_payment:payment});
      remainingPayments=activePayments.slice(1);
    }else{
      result=(record.late_input||record.delayed)
        ? await TF.state.supa.rpc('create_intake_order_ops_v1',{p_order:order,p_items:orderItems,p_payment:null,p_late:!!record.late_input,p_delayed:!!record.delayed})
        : await TF.state.supa.rpc('create_daily_order_v14',{p_order:order,p_items:orderItems,p_payment:null,p_confirm_payment:false});
    }

    if (result.error) throw result.error;
    record.saved_order_id = (result.data && result.data.order_id) || '';
    record.saved_order_number = (result.data && result.data.order_number) || '';
    record.saved = true;

    let extraSubmitted=0;
    for(const {slot,state:payment} of remainingPayments){
      try{
        const proofPath=await uploadProofFile(payment.payment_proof);
        const extra=await TF.state.supa.rpc('submit_order_payment_v16',{
          p_order_id:record.saved_order_id,
          p_payment_date:payment.payment_date,
          p_amount:TF.num(payment.payment_amount),
          p_payment_method:payment.payment_method,
          p_cash_account_id:payment.payment_account_id,
          p_reference_number:String(payment.payment_reference||'').trim(),
          p_proof_storage_path:proofPath,
          p_notes:null
        });
        if(extra.error) throw extra.error;
        extraSubmitted+=1;
      }catch(error){
        record.save_error=`${record.saved_order_number||'Order'} was created, but Payment ${slot} failed to submit: ${error.message||error}. Add that payment from Orders.`;
        throw new Error(record.save_error);
      }
    }

    record.save_error = '';
    return true;
  }

  async function saveOne(id, button) {
    if (SAFE_TEST) { TF.toast('Safe Test Mode is on. No real order was created.', true); return; }
    const record = records.find((row) => row.id === id);
    if (!record) return;
    TF.setLoading(button, true, 'Saving…');
    try {
      const saved = await saveRecord(record);
      if (saved) TF.toast((record.saved_order_number || 'Order') + ' saved');
    } catch (error) {
      record.save_error = error.message || String(error);
      TF.fail(error, 'AI Intake order not saved');
    } finally {
      TF.setLoading(button, false);
      render();
    }
  }

  async function saveAllReady() {
    if (SAFE_TEST) { TF.toast('Safe Test Mode is on. No real orders were created.', true); return; }
    if (savingBatch) return;
    const button = TF.$('aiSaveReadyBtn');
    const ready = records.filter((record) => !record.saved && issues(record).length === 0);
    if (!ready.length) {
      TF.toast('No ready orders to save yet', true);
      return;
    }
    savingBatch = true;
    TF.setLoading(button, true, 'Saving batch…');
    let saved = 0;
    let failed = 0;
    try {
      for (const record of ready) {
        try {
          const ok = await saveRecord(record);
          if (ok) saved += 1;
        } catch (error) {
          record.save_error = error.message || String(error);
          failed += 1;
        }
        render();
      }
      if (failed) TF.toast(saved + ' saved; ' + failed + ' failed', true);
      else TF.toast(saved + ' order' + (saved === 1 ? '' : 's') + ' saved');
    } finally {
      savingBatch = false;
      TF.setLoading(button, false);
      render();
    }
  }

  function applyDefaults() {
    const fulfillment = TF.$('aiDefaultFulfillment').value;
    const account = TF.$('aiDefaultAccount').value;
    for (const record of records) {
      if (record.saved) continue;
      if (fulfillment) {
        record.fulfillment = fulfillment;
        if (fulfillment !== 'jnt') record.shipping_fee = '0';
      }
      if (account) {
        activePaymentSlots(record).forEach(({state:payment})=>{ if(!payment.payment_account_id) payment.payment_account_id=account; });
      }
      if (record.payment_amount_auto) record.payment_amount = expectedTotal(record);
    }
    render();
    TF.toast('Batch defaults applied');
  }

  function handleInput(event) {
    const paymentField=event.target.dataset.aiPaymentField;
    if(paymentField){
      const id=event.target.dataset.id;
      const slot=Number(event.target.dataset.slot||1);
      const record=records.find(row=>row.id===id);
      const payment=record?paymentState(record,slot):null;
      if(!record||!payment||record.saved) return;

      if(paymentField==='payment_enabled'){
        payment.payment_enabled=event.target.checked;
        if(slot===1 && payment.payment_enabled && payment.payment_amount_auto) payment.payment_amount=expectedTotal(record);
        record.active_payment_slot=slot;
        recalculateShippingFromPayments(record);
        render();
        return;
      }

      payment[paymentField]=event.target.value;
      if(paymentField==='payment_date') payment.payment_date_manual=true;
      if(paymentField==='payment_amount'){
        payment.payment_amount_auto=false;
        recalculateShippingFromPayments(record);
      }
      if(paymentField==='payment_reference'){
        payment.duplicate_payment_refs=[];
      }
      refreshDerived(record);
      return;
    }

    const field = event.target.dataset.aiField;
    const id = event.target.dataset.id;
    if (!field || !id) return;
    const record = records.find((row) => row.id === id);
    if (!record || record.saved) return;

    if (field === 'order_date_override') {
      record.order_date_override = event.target.checked;
      render();
      return;
    }

    if (field === 'order_date') {
      if (activePaymentSlots(record).length && !record.order_date_override) return;
      record.order_date_override = true;
      record.order_date = event.target.value;
      refreshDerived(record);
      return;
    }

    if (field === 'late_input' || field === 'delayed') {
      record[field] = event.target.checked;
      return;
    }

    if (field === 'payment_enabled' || field === 'allow_duplicate') {
      record[field] = event.target.checked;
      if (field === 'payment_enabled' && record.payment_enabled && record.payment_amount_auto) record.payment_amount = expectedTotal(record);
      render();
      return;
    }

    record[field] = event.target.value;
    if (field === 'fulfillment') {
      if (activePaymentSlots(record).some(({state})=>TF.num(state.payment_amount)>0)) recalculateShippingFromPayments(record);
      else if (record.fulfillment !== 'jnt') {
        record.shipping_fee = '0';
        record.shipping_fee_source = 'fulfillment';
        record.shipping_review_message = '';
      } else if (record.shipping_fee === '0') {
        record.shipping_fee = '';
        record.shipping_fee_source = '';
      }
      if (record.payment_amount_auto) record.payment_amount = expectedTotal(record);
      recalculateShippingFromPayments(record);
      render();
      return;
    }
    if (field === 'shipping_fee') {
      record.shipping_fee_source = 'manual';
      record.shipping_review_message = '';
      record.shipping_warning = '';
      if (record.payment_amount_auto) record.payment_amount = expectedTotal(record);
      refreshDerived(record);
      return;
    }
    if (field === 'payment_amount') {
      record.payment_amount_auto = false;
      recalculateShippingFromPayments(record);
      refreshDerived(record);
      return;
    }
    if (field === 'payment_reference') {
      record.duplicate_payment_refs = [];
      refreshDerived(record);
      return;
    }
    refreshDerived(record);
  }

  function normalizeOcr(value) {
    return String(value || '').replace(/\r/g, '\n').replace(/[ \t]+/g, ' ').trim();
  }

  function amountCandidates(text) {
    const found = [];
    const seen = new Set();
    const add = (value, source) => {
      const num = Number(String(value || '').replace(/,/g, ''));
      if (!Number.isFinite(num) || num <= 0 || num > 10000000) return;
      const key = num.toFixed(2);
      if (seen.has(key)) return;
      seen.add(key);
      found.push({ value: num, source: source || '' });
    };
    const currency = /(?:₱|PHP|PHP\s*₱|P\s*)([\d,]+(?:\.\d{1,2})?)/gi;
    let match;
    while ((match = currency.exec(text))) add(match[1], match[0]);
    for (const line of text.split('\n')) {
      if (!/(?:amount|total|paid|payment|sent)/i.test(line)) continue;
      const nums = line.match(/[\d,]+(?:\.\d{1,2})?/g) || [];
      nums.forEach((value) => add(value, line));
    }
    return found;
  }

  function extractOcrAmount(text, expected) {
    const candidates = amountCandidates(text);
    if (!candidates.length) return null;
    const exact = candidates.find((item) => Math.abs(item.value - expected) <= 0.02);
    if (exact) return exact.value;
    candidates.sort((a, b) => Math.abs(a.value - expected) - Math.abs(b.value - expected));
    return candidates[0].value;
  }

  function normalizeOcrDigits(value) {
    return String(value || '')
      .toUpperCase()
      .replace(/[OQ]/g,'0')
      .replace(/[IL|]/g,'1')
      .replace(/S/g,'5')
      .replace(/B/g,'8');
  }

  // Receiving GCash wallets can receive native GCash or bank/e-wallet transfers.
  // Manual entry accepts the exact printed reference, irrespective of length.
  // OCR is intentionally stricter: require a labelled, recognizable reference.
  function validPaymentReference(value) {
    return /[A-Za-z0-9]/.test(String(value||'').trim());
  }
  function referenceCandidates(value) {
    const lines=String(value||'').split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
    const candidates=new Set();
    const label=/\b(?:ref(?:erence)?(?:\s*(?:no\.?|number|#|id))?|transaction\s*(?:no\.?|number|id)|txn\s*(?:no\.?|id)|trace\s*(?:no\.?|number|id))(?=\s|[:.#-]|\d|$)[\s:.#-]*/i;
    for(let i=0;i<lines.length;i++){
      const line=lines[i],match=label.exec(line);
      if(!match)continue;
      let tail=line.slice(match.index+match[0].length).trim();
      if(!tail)tail=lines[i+1]||'';
      // BDO Pay reference: preserve the complete prefix and both digit groups.
      const bdo=tail.match(/^(BN)\s*-\s*(\d{8})\s*-\s*(\d{8})(?![A-Za-z0-9-])/i);
      if(bdo){candidates.add(bdo[1].toUpperCase()+'-'+bdo[2]+'-'+bdo[3]);continue;}
      // Native GCash can print its 13 digits in groups.
      const grouped=tail.match(/^(\d+(?:[ \t-]+\d+)+)(?![\dA-Za-z])/);
      if(grouped){
        const digits=grouped[1].replace(/[ \t-]/g,'');
        if(digits.length===13){candidates.add(digits);continue;}
      }
      // Other providers can print a different length of numeric reference.
      // Never take a numeric prefix from an alphanumeric token or date/amount.
      const literal=tail.match(/^(\d{6,32})(?![\dA-Za-z-]|[.,/]\d)/);
      if(literal&&!/^09\d{9}$/.test(literal[1])&&!/^639\d{9}$/.test(literal[1])){
        candidates.add(literal[1]);
      }
      // Unknown mixed-letter formats remain available for exact manual entry;
      // do not guess or convert letters to digits.
    }
    return [...candidates];
  }
  function extractOcrReference(text) {
    const candidates=referenceCandidates(text);
    return candidates.length===1?candidates[0]:'';
  }

  function dateToIso(year, month, day) {
    const y = Number(year), m = Number(month), d = Number(day);
    if (!y || !m || !d || y < 2020 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return '';
    const check = new Date(Date.UTC(y, m-1, d));
    if(check.getUTCFullYear()!==y || check.getUTCMonth()!==m-1 || check.getUTCDate()!==d) return '';
    return String(y).padStart(4, '0') + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  }

  function extractOcrDate(text) {
    const months = { jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,oct:10,nov:11,dec:12 };
    const month = '(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
    const candidates = new Set();
    const add = (y,m,d) => {
      const date = dateToIso(y,m,d);
      if(date) candidates.add(date);
    };
    const input=String(text||'');
    for(const m of input.matchAll(new RegExp('\\b'+month+'\\s+(\\d{1,2}),?\\s+(20\\d{2})\\b','gi'))) add(m[3],months[m[1].slice(0,3).toLowerCase()],m[2]);
    for(const m of input.matchAll(new RegExp('\\b(\\d{1,2})\\s+'+month+',?\\s+(20\\d{2})\\b','gi'))) add(m[3],months[m[2].slice(0,3).toLowerCase()],m[1]);
    for(const m of input.matchAll(/\b(20\d{2})[\/-](\d{1,2})[\/-](\d{1,2})\b/g)) add(m[1],m[2],m[3]);
    if(!candidates.size){
      for(const m of input.matchAll(/\b(\d{1,2})[\/-](\d{1,2})[\/-](20\d{2})\b/g)){
        // Numeric dates may be month/day or day/month. Do not guess if both are valid.
        add(m[3],m[1],m[2]);
        add(m[3],m[2],m[1]);
      }
    }
    if(candidates.size!==1) return '';
    const date=[...candidates][0];
    return date<=TF.today()?date:'';
  }

  function extractOcrAccount(text) {
    return matchGcashAccount(text);
  }


  function normalizeIdentifier(value) {
    return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  function resolveCashAccountId(accountName) {
    const wanted = normalizeIdentifier(accountName);
    if(!wanted) return '';

    const exact=TF.state.accounts.find(account=>normalizeIdentifier(account.name)===wanted);
    if(exact) return exact.id;

    const specific=TF.state.accounts
      .map(account=>({account,live:normalizeIdentifier(account.name)}))
      .filter(({live})=>live.length>5 && live!=='GCASH' && (live.startsWith(wanted)||wanted.startsWith(live)))
      .sort((a,b)=>b.live.length-a.live.length);

    return specific[0]?.account?.id || '';
  }

  function matchGcashAccount(text) {
    const raw = String(text || '');
    const compact = normalizeIdentifier(raw);
    const digitText = normalizeOcrDigits(raw).replace(/\D/g, '');
    const scored = GCASH_ACCOUNT_CLUES.map((clue) => {
      let score = 0;
      const matched = [];
      for (const suffix of clue.user_id_suffixes || []) {
        if (compact.includes(normalizeIdentifier(suffix))) {
          score += 120;
          matched.push('User ID');
          break;
        }
      }
      for (const prefix of clue.mobile_prefixes || []) {
        const digits=String(prefix).replace(/\D/g,'');
        if (digits && digitText.includes(digits)) {
          score += 100;
          matched.push('mobile');
          break;
        }
      }
      if ((clue.masked_name_patterns || []).some((pattern) => pattern.test(raw))) {
        score += 55;
        matched.push('masked name');
      }
      for(const alias of clue.aliases || []){
        const token=normalizeIdentifier(alias);
        if(token.length>=4 && compact.includes(token)){
          score += token.length>=8?70:45;
          matched.push('name');
          break;
        }
      }

      const liveAccount=TF.state.accounts.find(account=>normalizeIdentifier(account.name).includes(normalizeIdentifier(clue.account_name).replace(/^GCASH/,''))||normalizeIdentifier(clue.account_name).includes(normalizeIdentifier(account.name).replace(/^GCASH/,'')));
      if(liveAccount){
        const liveTokens=String(liveAccount.name||'').toUpperCase().replace(/GCASH/g,'').split(/[^A-Z0-9]+/).filter(token=>token.length>=4);
        if(liveTokens.some(token=>compact.includes(normalizeIdentifier(token)))){
          score+=35;
          matched.push('live account name');
        }
        const liveDigits=String(liveAccount.name||'').replace(/\D/g,'');
        if(liveDigits.length>=7 && digitText.includes(liveDigits.slice(0,7))){
          score+=110;
          matched.push('live account number');
        }
      }
      return { clue, score, matched };
    }).filter((row) => row.score > 0).sort((a, b) => b.score - a.score);

    if (!scored.length) return { id: '', confidence: '', label: '', matched: [] };
    if (scored.length > 1 && scored[0].score === scored[1].score) return { id: '', confidence: '', label: '', matched: [] };

    const winner = scored[0];
    const id = resolveCashAccountId(winner.clue.account_name);
    if (!id) return { id: '', confidence: '', label: winner.clue.account_name, matched: winner.matched };
    return {
      id,
      label: winner.clue.account_name,
      matched: [...new Set(winner.matched)],
      confidence: winner.score >= 90 ? 'high' : winner.score >= 45 ? 'medium' : 'low'
    };
  }

  function roundMoney(value) {
    return Math.round((TF.num(value) + Number.EPSILON) * 100) / 100;
  }

  function applyPaymentAmountToShipping(record, amount) {
    record.shipping_warning = '';
    record.shipping_review_message = '';

    if (record.fulfillment !== 'jnt') {
      record.shipping_fee = '0';
      record.shipping_fee_source = 'fulfillment';
      return;
    }

    const difference = roundMoney(TF.num(amount) - TF.num(record.product_total));
    if (difference < 0) {
      record.shipping_fee = '';
      record.shipping_fee_source = '';
      record.shipping_review_message = 'Payment is ' + TF.money(Math.abs(difference)) + ' below the product total. Do not calculate a negative shipping fee.';
      return;
    }

    record.shipping_fee = difference.toFixed(2);
    record.shipping_fee_source = 'payment';

    if (difference === 0) {
      record.shipping_review_message = 'J&T shipping calculated as ₱0. Review this order before saving.';
      return;
    }

    const productTotal = Math.max(1, TF.num(record.product_total));
    if (difference >= 1500 || difference / productTotal >= 0.25) {
      record.shipping_warning = 'Calculated J&T shipping is ' + TF.money(difference) + ', which is unusually high. Please review.';
    }
  }

  function normalizePaymentReference(value) {
    return normalizeIdentifier(value);
  }

  async function checkPaymentReferenceDuplicate(record,payment=record) {
    const reference = normalizePaymentReference(payment.payment_reference);
    payment.duplicate_payment_refs = [];
    if (!reference || reference.length < 6) return [];

    payment.duplicate_payment_checking = true;
    try {
      // Narrow the lookup using the reference tail, then normalize client-side.
      // This avoids downloading the entire payments table as order volume grows.
      const tail = reference.slice(-6);
      const result = await TF.state.supa
        .from('v_payment_verification_queue_v16')
        .select('payment_id,order_id,reference_number,status,amount,payment_date')
        .ilike('reference_number', '%' + tail + '%')
        .limit(100);
      if (result.error) throw result.error;
      const matches = (result.data || []).filter((payment) =>
        normalizePaymentReference(payment.reference_number) === reference
      );
      payment.duplicate_payment_refs = matches;
      return matches;
    } catch (error) {
      console.warn('Payment reference duplicate check skipped:', error);
      return [];
    } finally {
      payment.duplicate_payment_checking = false;
    }
  }

  function updateOcrStatus(record,payment,slot,message,progress) {
    payment.ocr_status = 'reading';
    payment.ocr_message = message;
    payment.ocr_progress = progress || 0;
    const card = document.querySelector('[data-card-id="' + record.id + '"]');
    const panel=card?.querySelector('[data-ai-payment-panel="'+slot+'"]');
    const box = panel && panel.querySelector('.ai-ocr-status');
    if (box) {
      box.className = 'notice info ai-ocr-status';
      box.innerHTML = '<strong>Reading payment screenshot…</strong><br><span>' + TF.esc(message) + '</span>';
    }
  }

  async function prepareOcrFallback(file){
    if(!('createImageBitmap' in window)) return file;
    let bitmap;
    try{
      bitmap=await createImageBitmap(file,{imageOrientation:'from-image'});
      const longest=1800;
      const scale=Math.max(1,Math.min(2,longest/Math.max(bitmap.width,bitmap.height)));
      const canvas=document.createElement('canvas');
      canvas.width=Math.max(1,Math.round(bitmap.width*scale));
      canvas.height=Math.max(1,Math.round(bitmap.height*scale));
      const ctx=canvas.getContext('2d',{willReadFrequently:true});
      if(!ctx) return file;
      ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
      const image=ctx.getImageData(0,0,canvas.width,canvas.height);
      const d=image.data;
      for(let i=0;i<d.length;i+=4){
        const gray=Math.round(.299*d[i]+.587*d[i+1]+.114*d[i+2]);
        const boosted=gray<145?Math.max(0,gray-35):Math.min(255,gray+28);
        d[i]=d[i+1]=d[i+2]=boosted;
      }
      ctx.putImageData(image,0,0);
      return await new Promise(resolve=>canvas.toBlob(blob=>resolve(blob||file),'image/png'));
    }catch(error){
      console.warn('OCR fallback preprocessing skipped:',error);
      return file;
    }finally{
      bitmap?.close?.();
    }
  }

  async function prepareReferenceCrop(file){
    if(!('createImageBitmap' in window))return null;
    let bitmap;
    try{
      bitmap=await createImageBitmap(file,{imageOrientation:'from-image'});
      if(bitmap.height<bitmap.width*1.2)return null;
      // Tall Express Send receipts place the reference beneath Total Amount Sent.
      // Crop a broad band, including the label; never accept unlabelled digits.
      const top=Math.floor(bitmap.height*.32),height=Math.ceil(bitmap.height*.34);
      const canvas=document.createElement('canvas');
      const scale=Math.min(3,Math.max(1,1600/bitmap.width));
      canvas.width=Math.round(bitmap.width*scale);canvas.height=Math.round(height*scale);
      const ctx=canvas.getContext('2d');if(!ctx)return null;
      ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.drawImage(bitmap,0,top,bitmap.width,height,0,0,canvas.width,canvas.height);
      return await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    }catch(e){return null;}finally{bitmap?.close?.();}
  }

  async function recognizePaymentText(record,payment,slot,file){
    updateOcrStatus(record,payment,slot,'Starting reader…',0);
    const first=await window.Tesseract.recognize(file,'eng',{
      logger:(info)=>{
        if(!info||info.status!=='recognizing text') return;
        const pct=Math.max(0,Math.min(100,Math.round(TF.num(info.progress)*100)));
        updateOcrStatus(record,payment,slot,'Reading text '+pct+'%',pct);
      }
    });
    let text=normalizeOcr(first?.data?.text||'');
    let reference=extractOcrReference(text);
    let account=extractOcrAccount(text);

    if(!reference||!account.id){
      updateOcrStatus(record,payment,slot,'Running enhanced second pass…',100);
      const enhanced=await prepareOcrFallback(file);
      const second=await window.Tesseract.recognize(enhanced,'eng');
      const extra=normalizeOcr(second?.data?.text||'');
      text=normalizeOcr(text+'\n'+extra);
      reference=extractOcrReference(text);
      account=extractOcrAccount(text);
    }
    if(!reference&&referenceCandidates(text).length===0){
      const crop=await prepareReferenceCrop(file);
      if(crop){
        updateOcrStatus(record,payment,slot,'Checking receipt reference area…',100);
        const third=await window.Tesseract.recognize(crop,'eng');
        const croppedText=normalizeOcr(third?.data?.text||'');
        reference=extractOcrReference(croppedText);
      }
    }
    return {text,reference,account};
  }

  async function readPaymentScreenshot(record,payment,slot,file) {
    if (!file || !String(file.type || '').startsWith('image/')) {
      payment.ocr_status = 'error';
      payment.ocr_message = 'Use an image screenshot (JPG/PNG/WebP) for automatic reading.';
      return;
    }
    if (!window.Tesseract || typeof window.Tesseract.recognize !== 'function') {
      payment.ocr_status = 'error';
      payment.ocr_message = 'Screenshot reader did not load. Refresh the page and try again.';
      return;
    }

    const recognized=await recognizePaymentText(record,payment,slot,file);
    if(payment.payment_proof!==file)return;
    const text=recognized.text;
    const amount = extractOcrAmount(text, TF.num(payment.payment_amount)||expectedTotal(record));
    const reference = recognized.reference;
    const paymentDate = extractOcrDate(text);
    const accountMatch = recognized.account;

    payment.ocr_amount = amount;
    payment.ocr_reference = reference;
    payment.ocr_date = paymentDate;
    payment.ocr_account_id = accountMatch.id || '';
    payment.ocr_account_confidence = accountMatch.confidence || '';

    const detected = [];
    const missing = [];
    if (amount !== null) {
      payment.payment_amount = amount;
      payment.payment_amount_auto = false;
      recalculateShippingFromPayments(record);
      detected.push('amount ' + TF.money(amount));
      if (record.fulfillment === 'jnt' && ['payment','payment_sum'].includes(record.shipping_fee_source)) detected.push('shipping ' + TF.money(record.shipping_fee));
    } else missing.push('amount');
    if (reference) {
      payment.payment_reference = reference;
      detected.push('reference ' + reference);
      await checkPaymentReferenceDuplicate(record,payment);
      if ((payment.duplicate_payment_refs||[]).length) detected.push('duplicate reference found');
    } else missing.push('reference — enter the exact reference printed on the receipt; no reference guessed');
    if(payment.payment_proof!==file)return;
    if (paymentDate) {
      if (!payment.payment_date_manual) payment.payment_date = paymentDate;
      detected.push('date ' + paymentDate);
      if (payment.payment_date_manual && payment.payment_date !== paymentDate) missing.push('date differs from the manually entered value');
    } else missing.push('date — enter the receipt date if not already filled');
    syncOrderDate(record);
    if (accountMatch.id) {
      payment.payment_account_id = accountMatch.id;
      const account = TF.state.accounts.find((row) => row.id === accountMatch.id);
      detected.push('account ' + (account ? account.name : accountMatch.label) + ' (' + (accountMatch.confidence || 'matched') + ')');
    } else {
      missing.push('receiving account');
    }

    payment.ocr_status = detected.length && reference ? 'done' : 'error';
    payment.ocr_message = detected.length
      ? 'Detected ' + detected.join(' · ') + (missing.length ? '. Check manually: ' + missing.join(', ') + '.' : '.')
      : 'Could not confidently read the payment details. Keep the screenshot attached and enter the fields manually.';
  }

  async function handleProof(event) {
    const input = event.target.closest('[data-ai-proof]');
    if (!input) return;
    const record = records.find((row) => row.id === input.dataset.id);
    const slot=Number(input.dataset.slot||1);
    const payment=record?paymentState(record,slot):null;
    if (!record || !payment || record.saved) return;
    const file = input.files && input.files[0] ? input.files[0] : null;
    // Replacing a proof must not silently retain the old receipt's date.
    if(payment.payment_proof || !payment.payment_date_manual){
      payment.payment_date='';
      payment.payment_date_manual=false;
    }
    payment.ocr_date='';
    payment.payment_proof = file;
    payment.payment_reference='';
    payment.ocr_reference='';
    payment.duplicate_payment_refs=[];
    payment.payment_enabled=Boolean(file)||payment.payment_enabled;
    payment.ocr_status = file ? 'reading' : '';
    payment.ocr_message = file ? 'Preparing screenshot…' : '';
    record.active_payment_slot=slot;
    if (!file) {
      render();
      return;
    }
    render();
    try {
      await readPaymentScreenshot(record,payment,slot,file);
    } catch (error) {
      if(payment.payment_proof!==file)return;
      console.error('Payment screenshot OCR failed:', error);
      payment.ocr_status = 'error';
      payment.ocr_message = 'Automatic reading failed. The screenshot is still attached; enter the payment details manually.';
    }
    render();
  }

  function handleClick(event) {
    const paymentTab=event.target.closest('[data-ai-payment-tab]');
    if(paymentTab){
      const record=records.find(row=>row.id===paymentTab.dataset.id);
      if(record){
        record.active_payment_slot=Number(paymentTab.dataset.aiPaymentTab||1);
        render();
      }
      return;
    }
    const save = event.target.closest('[data-ai-save]');
    if (save) {
      saveOne(save.dataset.aiSave, save);
      return;
    }
    const remove = event.target.closest('[data-ai-remove]');
    if (remove) {
      records = records.filter((row) => row.id !== remove.dataset.aiRemove);
      records.forEach((row, index) => { row.index = index + 1; });
      render();
    }
  }

  TF.ready.then(() => {
    if (!Parser) throw new Error('AI Order Intake parser did not load.');
    TF.$('aiDefaultAccount').innerHTML = '<option value="">No batch default</option>' + TF.state.accounts.map((account) => '<option value="' + TF.esc(account.id) + '">' + TF.esc(account.name) + '</option>').join('');
    TF.$('aiAnalyzeBtn').addEventListener('click', analyze);
    TF.$('aiClearBtn').addEventListener('click', () => {
      records = [];
      TF.$('aiBulkPaste').value = '';
      TF.$('aiBatchNotice').classList.add('hidden');
      render();
    });
    TF.$('aiApplyDefaultsBtn').addEventListener('click', applyDefaults);
    TF.$('aiSaveReadyBtn').addEventListener('click', saveAllReady);
    TF.$('aiOrdersList').addEventListener('input', handleInput);
    TF.$('aiOrdersList').addEventListener('change', async (event) => {
      if (event.target.matches('[data-ai-proof]')) {
        await handleProof(event);
        return;
      }
      handleInput(event);
      if (event.target.dataset.aiPaymentField === 'payment_reference') {
        const record=records.find(row=>row.id===event.target.dataset.id);
        const payment=record?paymentState(record,Number(event.target.dataset.slot||1)):null;
        if(record&&payment&&!record.saved){
          await checkPaymentReferenceDuplicate(record,payment);
          render();
        }
        return;
      }
      if (event.target.dataset.aiField === 'payment_reference') {
        const record = records.find((row) => row.id === event.target.dataset.id);
        if (record && !record.saved) {
          await checkPaymentReferenceDuplicate(record,record);
          render();
        }
      }
    });
    TF.$('aiOrdersList').addEventListener('click', handleClick);
    render();
  }).catch((error) => TF.fail(error, 'AI Order Intake failed'));
})();