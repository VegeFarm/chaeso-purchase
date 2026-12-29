'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const fields = $('shared-fields');
  if (!fields) return;
  const form = fields.form;
  const configs = JSON.parse($('shared-config').textContent);
  const material = form.elements.material_id;
  const basis = $('stock-basis');
  const rows = $('sales-rows');
  const add = $('add-sale');
  const preview = $('shared-preview');
  const multiplier = form.elements.multiplier;
  const purchaseNote = $('purchase-sync');
  const purchaseAction = purchaseNote.querySelector('button');
  let originalFactor = multiplier.value, factorSource = 'saved', writingFactor = false;
  const fmt = n => n.toLocaleString('ko-KR', {maximumFractionDigits:8});
  const decimal = n => n.toFixed(9).replace(/\.?0+$/, '');
  const key = value => {
    const k = value.normalize('NFKC').replace(/\s/g, '').toUpperCase();
    return ({BOX:'박스', PACK:'팩', EA:'개', KG:'kg'})[k] || k;
  };
  const controls = row => [row.querySelector('[data-from]'), row.querySelector('[data-amount]'), row.querySelector('[data-to]')];
  let materialId;
  let suggestedBox = null;
  let boxDismissed = false;
  function append(from = '', amount = '', to = '') {
    const row = $('sale-template').content.firstElementChild.cloneNode(true);
    const [source, quantity, target] = controls(row);
    source.value = from;
    quantity.value = amount;
    target.value = to;
    row.querySelector('[data-remove]').onclick = () => {
      if (row === suggestedBox || source.value === '박스' || target.value === '박스') {
        suggestedBox = null;
        boxDismissed = true;
      }
      row.remove();
      if (!rows.childElementCount) append();
      refresh();
      basis.focus();
    };
    rows.append(row);
    return source;
  }
  function addWeight(unit, grams) {
    if (grams >= 1000) append(unit, decimal(grams / 1000), 'kg');
    else append(unit, decimal(Number(grams)), 'g');
  }
  function load(id) {
    materialId = id;
    suggestedBox = null;
    boxDismissed = false;
    const cfg = configs[id] || null;
    form.elements.shared_before.value = JSON.stringify(cfg);
    fields.disabled = !id;
    basis.options[0].textContent = cfg ? '기존 설정 유지' : '미설정 · 기존 방식 유지';
    basis.value = cfg?.unit || '';
    rows.replaceChildren();
    // Each row is an independent fact. Switching the display unit does not
    // reverse equations or reinterpret a package's weight as a piece's weight.
    if (cfg?.unit !== 'kg' && cfg?.grams) addWeight(cfg.unit, cfg.grams);
    for (const link of cfg?.links || []) append(link.from, decimal(Number(link.amount)), link.to);
    for (const [u,g] of Object.entries(cfg?.sales || {})) addWeight(u,g);
    if (!rows.childElementCount) append();
  }
  // The supplier's BOX multiplier counts record units, not grams per item.
  // Only suggest a direct, exactly representable conversion for a known unit.
  function boxSuggestion(record, weight) {
    if (!record || record === '박스' || key(form.elements.source_unit.value) !== '박스') return;
    const input = form.elements.multiplier.value.trim().replaceAll(',', '');
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(input)) return;
    const factor = Number(input);
    const size = weight ? Number(weight[1] || 1) * (weight[2].toUpperCase() === 'KG' ? 1000 : 1) : 1;
    const quantity = factor * size;
    const rounded = Number(quantity.toFixed(6));
    if (!(rounded > 0 && rounded <= 1e8) ||
        Math.abs(rounded - quantity) > quantity * Number.EPSILON * 4) return;
    if (weight) return rounded >= 1000 ? [decimal(rounded / 1000), 'kg'] : [decimal(rounded), 'g'];
    if (['개','단','팩','통','봉'].includes(record)) return [decimal(rounded), record];
  }
  function syncBox(event, record, weight) {
    const input = event?.target;
    if (suggestedBox && input && suggestedBox.contains(input)) {
      // Typing, even temporarily clearing the amount, gives the user control.
      suggestedBox = null;
      boxDismissed = true;
    }
    if (![basis, form.elements.multiplier, form.elements.source_unit].includes(input)) return;
    const suggestion = basis.value === '박스' && !boxDismissed && boxSuggestion(record, weight);
    if (!suggestion) {
      if (suggestedBox) {
        suggestedBox.remove();
        suggestedBox = null;
        if (!rows.childElementCount) append();
      }
      return;
    }
    if (!suggestedBox) {
      // Keep existing weights, count chains and unfinished manual rows intact.
      const existing = Array.from(rows.children);
      const empty = existing.length === 1 && controls(existing[0]).every(el => !el.value);
      if (!empty && (existing.length >= 11 || existing.some(row => {
        const [from, amount, to] = controls(row).map(el => el.value.trim());
        return !from || !amount || !to || from === '박스' || to === '박스';
      }))) return;
      suggestedBox = empty ? existing[0] : append().closest('.rule-row');
      if (!empty) rows.prepend(suggestedBox);
    }
    const [from, amount, to] = controls(suggestedBox);
    from.value = '박스';
    [amount.value, to.value] = suggestion;
  }
  // Only an explicit box → record-count equation describes this invoice.
  // A box recorded as a box is converted once by stockRatios, never here.
  function boxCount(cfg, record) {
    return cfg?.links?.find(link => link.from === '박스' && link.to === record)?.amount;
  }
  function setFactor(value) {
    if (multiplier.value === value) return;
    multiplier.value = value;
    // registration.js renders the receipt columns from the submitted input.
    writingFactor = true;
    try { multiplier.dispatchEvent(new Event('input', {bubbles:true})); }
    finally { writingFactor = false; }
  }
  function syncPurchase(cfg, record) {
    const count = key(form.elements.source_unit.value) === '박스' &&
      form.elements.use.value === '사용' && boxCount(cfg, record);
    const original = Number(originalFactor.replace(/[,₩]/g,''));
    const linked = count && (factorSource === 'suggested' || (factorSource === 'saved' &&
      (original === 1 || original === count || original === boxCount(configs[materialId], record))));
    form.elements.box_mode.value = linked ? 'auto' : 'manual';
    setFactor(linked && original !== count ? decimal(count) : originalFactor);
    if (!count || original === count || !(original > 0 && Number.isFinite(original))) return;
    purchaseNote.hidden = false;
    purchaseNote.classList.toggle('manual', !linked);
    purchaseNote.querySelector('span').textContent = linked
      ? '포장 규격에 맞춘 환산수량 ' + fmt(original) + record + ' → ' + fmt(count) + record
      : '매입은 1BOX당 ' + fmt(original) + record + ', 재고 규격은 1박스당 ' + fmt(count) + record + '입니다.';
    purchaseAction.textContent = linked ? '기존값 유지' : fmt(count) + record + ' 적용';
    purchaseAction.onclick = () => {
      factorSource = linked ? 'manual' : 'suggested';
      refresh();
    };
  }
  function equivalent(old, next) {
    return old && old.unit === next.unit && (Number(old.grams) || null) === next.grams &&
      Object.keys(old.sales || {}).length === Object.keys(next.sales).length &&
      Object.entries(next.sales).every(([u,g]) => Number(old.sales?.[u]) === g) &&
      (old.links || []).length === next.links.length &&
      next.links.every(({from,to,amount},i) => old.links[i].from === from &&
        old.links[i].to === to && Number(old.links[i].amount) === amount);
  }
  function read(unit) {
    const cfg = {unit, grams: unit === 'kg' ? 1000 : null, sales:{}, links:[]};
    const edges = [], pairs = new Set();
    const reject = (row, message) => {
      row.classList.add('invalid');
      throw new Error(message);
    };
    for (const row of rows.children) {
      const [from, text, to] = controls(row).map(el => el.value.trim());
      if (!from && !text && !to) continue;
      if (!from || !to || !text) reject(row, '한 줄에 두 단위와 수량을 모두 입력하세요.');
      if (from === to) reject(row, '서로 다른 두 단위를 선택하세요.');
      const weight = to === 'g' || to === 'kg';
      const dest = weight ? 'g' : to;
      const pair = [from, dest].sort().join('/');
      if (pairs.has(pair)) reject(row, '같은 단위 조합은 한 번만 입력하세요.');
      pairs.add(pair);
      const amount = Number(text + (to === 'kg' ? 'e3' : ''));
      const digits = (text.split('.')[1] || '').replace(/0+$/, '').length;
      if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text) || !(amount > 0 && amount <= 1e8) ||
          digits > (to === 'kg' ? 9 : 6)) {
        reject(row, '수량은 양수로 입력하세요. 중량은 g 기준 소수점 여섯 자리까지 가능합니다.');
      }
      if (weight) {
        if (from === unit) cfg.grams = amount;
        else cfg.sales[from] = amount;
      } else {
        if (cfg.links.length === 5) reject(row, '수량끼리 연결하는 환산은 최대 5개까지 가능합니다.');
        cfg.links.push({from,to,amount});
      }
      edges.push({from,to:dest,amount,row});
    }
    return {cfg, edges};
  }
  // Each ratio is the stock quantity represented by one unit. E.g. when the
  // target is 개, 1박스 = 150개 gives ratio(박스)=150 and ratio(개)=1.
  function stockRatios(unit, edges) {
    const ratios = new Map(unit === 'kg' ? [['g', 0.001]] : [[unit, 1]]);
    let size;
    do {
      size = ratios.size;
      for (const {from,to,amount,row} of edges) {
        if (ratios.has(from) && ratios.has(to)) {
          const expected = ratios.get(to) * amount;
          if (Math.abs(ratios.get(from) - expected) > expected * 1e-12) {
            row.classList.add('invalid');
            throw new Error('환산 결과가 서로 다릅니다. 각 단위의 수량을 확인하세요.');
          }
        } else if (ratios.has(from)) ratios.set(to, ratios.get(from) / amount);
        else if (ratios.has(to)) ratios.set(from, ratios.get(to) * amount);
      }
    } while (size !== ratios.size);
    for (const {from,row} of edges) if (!ratios.has(from)) {
      row.classList.add('invalid');
      throw new Error(from + ' 단위가 재고 기준(' + unit + ')과 연결되도록 환산식을 입력하세요.');
    }
    return ratios;
  }
  // Change only the layout. Keep the input nodes and their serialization order
  // intact, including manual overrides, partially entered rows and linked counts.
  function layout(unit) {
    const items = Array.from(rows.children);
    const primary = unit === 'kg' ? null : items.find(row => {
      const [from,,to] = controls(row);
      return from.value === unit && ['g','kg'].includes(to.value);
    }) || items.find(row => {
      const [from,,to] = controls(row);
      return from.value === unit || to.value === unit;
    }) || items.find(row => !row.dataset.added && controls(row).some(el => !el.value));
    const firstExtra = items.find(row => row !== primary);
    for (const row of items) {
      row.classList.toggle('primary', row === primary);
      row.classList.toggle('extra-start', row === firstExtra);
      row.setAttribute('aria-label', row === primary ? '재고 기준 환산식' : '추가 환산');
    }
  }
  function refresh(event) {
    if (writingFactor) return;
    if (event?.target === multiplier) {
      originalFactor = multiplier.value;
      // v2.js suggests a display-unit factor on material/source changes.
      factorSource = event.isTrusted ? 'manual' : 'suggested';
    }
    purchaseNote.hidden = true;
    form.elements.box_mode.value = 'manual';
    if (material.value !== materialId) load(material.value);
    form.elements.shared_json.value = '';
    basis.setCustomValidity('');
    const result = form.closest('.setup').querySelector('[data-result]');
    for (const cell of result.querySelectorAll('[data-stock-count]')) cell.remove();
    const unit = basis.value;
    const record = key(material.selectedOptions[0]?.dataset.unit || '');
    const weight = record.match(/^(\d+(?:\.\d+)?)?(KG|G)$/i);
    syncBox(event, record, weight);
    $('box-suggested').hidden = !suggestedBox;
    add.hidden = rows.hidden = !unit;
    preview.hidden = true;
    if (!unit) return setFactor(originalFactor);
    // A kg basis needs no base equation. Reuse its empty placeholder on Add.
    const blank = rows.childElementCount === 1 && controls(rows.firstElementChild).every(el => !el.value);
    rows.hidden = unit === 'kg' && blank && !rows.firstElementChild.dataset.added;
    layout(unit);
    for (const row of rows.children) {
      row.classList.remove('invalid');
      row.querySelector('[data-remove]').disabled = blank && !row.dataset.added;
    }
    add.disabled = !rows.hidden && (rows.childElementCount >= 11 ||
      Array.from(rows.children).some(row => controls(row).some(el => !el.value.trim())));
    preview.classList.remove('warntext');
    try {
      const {cfg, edges} = read(unit);
      const ratios = stockRatios(unit, edges);
      const ratio = weight ? ratios.get('g') * Number(weight[1] || 1) * (weight[2].toUpperCase() === 'KG' ? 1000 : 1) : ratios.get(record);
      if (!record) throw new Error('원물관리에서 기록단위를 먼저 지정하세요.');
      if (!ratio) throw new Error('기록단위(' + record + ')와 재고 기준(' + unit + ')을 연결할 수량이나 무게를 입력하세요.');
      if (!equivalent(configs[materialId], cfg)) form.elements.shared_json.value = JSON.stringify(cfg);
      syncPurchase(cfg, record);
      // Keep the original receipt examples, including any supplier warnings.
      const quantity = Number(multiplier.value.replace(/[,₩]/g, '')) * ratio;
      result.querySelectorAll('.pair').forEach((row,i) => {
        const cell = document.createElement('b');
        cell.dataset.stockCount = '';
        cell.textContent = i === 0 ? '재고 반영' : fmt(quantity * [1,5,10][i-1]) + unit;
        row.append(cell);
      });
      const summary = [];
      for (const [from,val] of ratios) {
        if (from === unit || from === 'g') continue;
        const inverse = 1 / val;
        if (val < 1 && Math.abs(inverse - Math.round(inverse)) < 1e-9 && edges.some(e => e.from === unit && e.to === from))
          summary.push('1' + unit + ' = ' + fmt(inverse) + from);
        else summary.push('1' + from + ' → ' + fmt(val) + unit);
      }
      if (!summary.length && cfg.grams && unit !== 'kg') {
        summary.push('1' + unit + ' = ' + (cfg.grams >= 1000 ? fmt(cfg.grams / 1000) + 'kg' : fmt(cfg.grams) + 'g'));
      }
      preview.textContent = summary.join('　·　');
      preview.hidden = !summary.length;
    } catch (error) {
      basis.setCustomValidity(error.message);
      preview.textContent = error.message;
      preview.classList.add('warntext');
      preview.hidden = false;
    }
  }
  add.onclick = () => {
    const source = rows.hidden ? controls(rows.firstElementChild)[0] : append();
    source.closest('.rule-row').dataset.added = 'true';
    refresh();
    source.focus();
  };
  form.addEventListener('input', refresh);
  form.addEventListener('change', refresh);
  form.addEventListener('submit', e => {
    refresh();
    if (!form.reportValidity()) e.preventDefault();
  });
  refresh();
})();
