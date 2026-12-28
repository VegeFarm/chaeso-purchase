'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const fields = $('shared-fields');
  if (!fields) return;
  const form = fields.form;
  const configs = JSON.parse($('shared-config').textContent);
  const material = form.elements.material_id;
  const basis = $('stock-basis');
  const stock = $('stock-rule');
  const sales = $('sales-rows');
  const add = $('add-sale');
  const preview = $('shared-preview');
  const fmt = n => n.toLocaleString('ko-KR', {maximumFractionDigits:8});
  const mass = g => g >= 1000 ? fmt(g / 1000) + 'kg' : fmt(g) + 'g';
  const unitKey = value => {
    const key = value.normalize('NFKC').replace(/\s/g, '').toUpperCase();
    return ({'BOX':'박스','PACK':'팩','EA':'개','KG':'kg'})[key] || key;
  };
  const input = row => row.querySelector('[data-weight]');
  const scale = row => row.querySelector('[data-mass]');
  const unitSelect = row => row.querySelector('[data-unit]');
  let materialId;
  function setWeight(row, grams) {
    scale(row).value = grams >= 1000 ? 'kg' : 'g';
    input(row).value = !grams ? '' : Number(grams >= 1000 ? grams / 1000 : grams).toFixed(9).replace(/\.?0+$/, '');
    input(row).setCustomValidity('');
  }
  function readGrams(row) {
    const field = input(row);
    const text = field.value.trim();
    if (!text && !field.required) {
      field.setCustomValidity('');
      return null;
    }
    // Parse kg as decimal grams to avoid binary multiplication artifacts.
    const kg = scale(row).value === 'kg';
    const n = Number(text + (kg ? 'e3' : ''));
    const digits = (text.split('.')[1] || '').replace(/0+$/, '').length;
    const ok = /^(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)$/.test(text) &&
      Number.isFinite(n) && n > 0 && n <= 100000000 && digits <= (kg ? 9 : 6);
    field.setCustomValidity(ok ? '' : '중량을 양수로 입력하세요. g 기준 소수점 여섯 자리까지 가능합니다.');
    return ok ? n : null;
  }
  function appendSale(unit = '', grams = null) {
    const row = $('sale-template').content.firstElementChild.cloneNode(true);
    unitSelect(row).value = unit;
    setWeight(row, grams);
    row.querySelector('[data-remove]').onclick = () => {
      row.remove();
      refresh();
      add.focus();
    };
    sales.append(row);
    return row;
  }
  function load(selected) {
    materialId = selected;
    const cfg = configs[selected] || null;
    form.elements.shared_before.value = JSON.stringify(cfg);
    fields.disabled = !selected;
    basis.options[0].textContent = cfg ? '기존 설정 유지' : '미설정 · 기존 방식 유지';
    basis.value = cfg?.unit || '';
    setWeight(stock, cfg?.grams);
    sales.replaceChildren();
    for (const [u,g] of Object.entries(cfg?.sales || {})) appendSale(u,g);
  }
  function show(lines, invalid = false) {
    preview.classList.toggle('warntext', invalid);
    preview.textContent = lines.join('\n');
    preview.hidden = !lines.length;
  }
  function refresh() {
    if (material.value !== materialId) load(material.value);
    form.elements.shared_json.value = '';
    basis.setCustomValidity('');
    const purchaseRows = form.closest('.setup').querySelectorAll('[data-result] .pair');
    for (const row of purchaseRows) row.querySelector('[data-stock-count]')?.remove();
    const unit = basis.value;
    const fixed = !unit || unit === 'kg';
    input(stock).hidden = input(stock).disabled = fixed;
    scale(stock).hidden = scale(stock).disabled = fixed;
    $('additional').hidden = !unit;
    const rows = Array.from(sales.children);
    for (const row of rows) for (const el of row.querySelectorAll('input, select')) el.disabled = !unit;
    if (!unit) return show([]);

    const option = material.selectedOptions[0];
    const record = unitKey(option.dataset.unit || '');
    const same = record === unit;
    input(stock).required = !fixed && (!same || !!rows.length);
    input(stock).placeholder = input(stock).required ? '중량' : '중량(선택)';
    const grams = fixed ? 1000 : readGrams(stock);
    const extra = {};
    const used = new Set([unit]);
    const choices = rows.map(unitSelect);
    let valid = fixed || input(stock).validity.valid;
    for (const row of rows) {
      const select = unitSelect(row);
      const u = select.value;
      for (const opt of select.options) {
        opt.disabled = !!opt.value && (opt.value === unit ||
          choices.some(other => other !== select && other.value === opt.value));
      }
      select.setCustomValidity(u && used.has(u) ? '중복된 단위를 바꾸거나 삭제하세요.' : '');
      const g = readGrams(row);
      if (!select.validity.valid || !g) valid = false;
      if (u) {
        used.add(u);
        extra[u] = g;
      }
    }
    add.disabled = choices.some(el => !el.value) ||
      Array.from(unitSelect($('sale-template').content).options).every(opt => !opt.value || used.has(opt.value));
    if (!valid) {
      const bad = fields.querySelector('input:invalid, select:invalid');
      return show([bad?.validationMessage || '중량과 판매 단위를 확인하세요.'], true);
    }

    const cfg = configs[materialId];
    // Leave existing data untouched when only purchasing details were edited.
    const changed = !cfg || cfg.unit !== unit || (Number(cfg.grams) || null) !== grams ||
      Object.keys(cfg.sales || {}).length !== rows.length ||
      Object.entries(extra).some(([u,g]) => Number(cfg.sales?.[u]) !== g);
    const summary = ['재고 기준  1' + unit + (grams && unit !== 'kg' ? ' = ' + mass(grams) : '')];
    const weight = record.match(/^(\d+(?:\.\d+)?)?(KG|G)$/i);
    const gPerRecord = weight ? Number(weight[1] || 1) * (weight[2].toUpperCase() === 'KG' ? 1000 : 1) : extra[record];
    if (!same && !gPerRecord) {
      const warning = !record ? '원물관리에서 기록단위를 먼저 지정하세요.' :
        '기록단위(' + record + ')를 추가 환산에 등록하거나 재고 기준과 일치시켜 주세요.';
      basis.setCustomValidity(warning);
      return show([warning], true);
    }
    if (changed) form.elements.shared_json.value = JSON.stringify({unit, grams, sales: extra});

    // Extend the existing receipt examples; registration.js still owns their
    // purchasing amounts, unit labels and the supplier-specific warnings.
    const qty = Number(form.elements.multiplier.value.replaceAll(',', ''));
    const count = same ? qty : qty * gPerRecord / grams;
    purchaseRows.forEach((row,i) => {
      const cell = document.createElement('b');
      cell.dataset.stockCount = '';
      cell.textContent = i === 0 ? '재고 반영' : fmt(count * [1,5,10][i-1]) + unit;
      row.append(cell);
    });
    for (const [u,g] of Object.entries(extra)) {
      summary.push('1' + u + ' = ' + mass(g) + ' → ' + fmt(g / grams) + unit);
    }
    show([summary.join('　·　')]);
  }
  add.onclick = () => {
    const row = appendSale();
    refresh();
    unitSelect(row).focus();
  };
  form.addEventListener('change', refresh);
  form.addEventListener('input', refresh);
  form.addEventListener('submit', event => {
    refresh();
    if (!form.reportValidity()) event.preventDefault();
  });
  refresh();
})();
