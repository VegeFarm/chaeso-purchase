'use strict';
window.InventoryCountEditor = (() => {
  const label = name => name === '래디쉬' ? '적환' : name === '쌈추' ? '쌈배추' : name;
  const byId = id => document.getElementById(id);
  const svg = path => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;
  const grip = svg([5, 12, 19].map(y => `<circle fill="currentColor" cx="9" cy="${y}" r="1"/><circle fill="currentColor" cx="15" cy="${y}" r="1"/>`).join(''));
  const up = svg('<path d="m6 15 6-6 6 6"/>');
  const down = svg('<path d="m6 9 6 6 6-6"/>');
  const trash = svg('<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>');
  const plain = value => value.toLocaleString('en-US', {useGrouping:false, maximumFractionDigits:8});

  // The tooltip lives outside the scrollable table and never captures clicks.
  function tooltip({data, rowPreview, fieldAdjustmentLabel, fmt}) {
    const tip = document.createElement('div');
    tip.id = 'stock-tooltip';
    tip.setAttribute('role', 'tooltip');
    tip.hidden = true;
    document.body.append(tip);
    const products = new Map(data.items.map(p => [String(p.id), p]));
    let active;
    function hide() {
      if (active) active.removeAttribute('aria-describedby');
      active = null;
      tip.hidden = true;
    }
    function show(event) {
      if (event.pointerType === 'touch' || event.buttons) return hide();
      const cell = event.target.closest('#stock-body .stock-product, #stock-body [data-rem]');
      if (!cell) return hide();
      if (cell !== active) {
        hide();
        const p = products.get(cell.closest('[data-stock-row]').dataset.stockRow);
        if (!p) return;
        const preview = rowPreview(p);
        const unit = /^\d/.test(p.unit) ? ' × ' + p.unit : p.unit;
        if (cell.hasAttribute('data-rem')) {
          const note = fieldAdjustmentLabel(p, preview);
          tip.textContent = p.name + (note ? ' · ' + note + unit : '');
        } else {
          tip.textContent = '남은수량 ' + fmt(preview.remaining, 8) + unit;
        }
        active = cell;
        cell.setAttribute('aria-describedby', tip.id);
        tip.hidden = false;
      }
      const w = tip.offsetWidth, h = tip.offsetHeight;
      const x = event.clientX, y = event.clientY;
      tip.style.left = Math.max(5, x + w + 20 < innerWidth ? x + 14 : x - w - 14) + 'px';
      tip.style.top = Math.max(5, y + h + 22 < innerHeight ? y + 16 : y - h - 10) + 'px';
    }
    document.addEventListener('pointerover', show);
    document.addEventListener('pointermove', show);
    document.addEventListener('pointerout', event => {
      if (active && !active.contains(event.relatedTarget)) hide();
    });
    for (const event of ['pointerdown', 'keydown', 'input', 'scroll', 'pointercancel']) {
      document.addEventListener(event, hide, true);
    }
    window.addEventListener('blur', hide);
    window.addEventListener('resize', hide);
  }

  function mount(context) {
    const {data, rowPreview, fmt, safe, toast, ic, validate, saveEditor} = context;
    tooltip(context);
    const dialog = document.createElement('dialog');
    dialog.id = 'count-editor';
    dialog.setAttribute('aria-labelledby', 'count-title');
    dialog.innerHTML = `
      <header class="ce-top">
        <h2 id="count-title">재고수정</h2>
        <span id="count-date">${safe(data.date.replaceAll('-', '.'))}</span>
        <button class="ce-icon" id="count-close" aria-label="닫기">${ic('x')}</button>
      </header>
      <div class="ce-add">
        <select id="count-add-select" aria-label="추가할 품목"></select>
        <button class="btn" id="count-add" disabled>${ic('plus')}품목 추가</button>
      </div>
      <div class="ce-head ce-grid">
        <span>순서</span><span id="count-names">품목</span><span>남은수량</span><span>관리</span>
      </div>
      <div id="count-list" role="list" aria-label="재고수정 목록"></div>
      <div id="count-info" role="status"></div>
      <footer class="ce-foot">
        <span id="count-summary"></span>
        <button class="btn" id="count-layout-save">순서 저장</button>
        <button class="btn finish" id="count-save">${ic('save')}재고 저장</button>
      </footer>`;
    document.body.append(dialog);
    const list = byId('count-list'), select = byId('count-add-select'), add = byId('count-add');
    const layoutSave = byId('count-layout-save'), save = byId('count-save');
    const info = byId('count-info');
    const products = new Map();
    for (const item of data.items) {
      const name = label(item.name);
      if (!products.has(name) || item.name === name) products.set(name, item);
    }
    const candidates = [...new Set([...data.countDefaults, ...products.keys()])]
      .sort((a,b) => a.localeCompare(b,'ko-KR'));
    const rowOf = target => target.closest('[data-count-name]');
    const rows = () => Array.from(list.querySelectorAll('[data-count-name]'));
    const names = () => rows().map(r => r.dataset.countName);
    const orderChanged = () => JSON.stringify(names()) !== JSON.stringify(data.countLayout);
    const changed = () => Array.from(list.querySelectorAll('.ce-edited input'));
    let busy = false;
    const dirty = () => dialog.open && (orderChanged() || changed().length > 0);

    function message(text, error = false) {
      info.textContent = text;
      info.classList.toggle('ce-error', error);
    }
    function hint() {
      message(list.querySelector('.ce-pending') ? '표에서 수정 중인 품목은 오늘재고에서 먼저 저장해 주세요.' :
        '왼쪽 손잡이를 끌어 순서를 바꿀 수 있습니다. 삭제한 품목은 재고표에 남습니다.');
    }
    function updateSummary() {
      const n = changed().length;
      const moved = orderChanged();
      byId('count-summary').textContent = n ? '수량 변경 ' + n + '개' : moved ? '목록 변경' : '변경 없음';
      layoutSave.disabled = !moved;
      save.disabled = !moved && !n;
    }
    function updateList() {
      const current = rows();
      const used = new Set(names());
      current.forEach((row,i) => {
        row.querySelector('.ce-no').textContent = i + 1;
        row.querySelector('[data-count-up]').disabled = i === 0;
        row.querySelector('[data-count-down]').disabled = i === current.length - 1;
      });
      let empty = list.querySelector('.ce-empty');
      if (current.length) empty?.remove();
      else if (!empty) list.innerHTML = '<div class="ce-empty">위에서 품목을 선택해 추가해 주세요.</div>';
      byId('count-names').textContent = '품목 ' + current.length;
      const options = candidates.filter(n => !used.has(n));
      select.replaceChildren(new Option(options.length ? '추가할 품목 선택' : '추가할 품목이 없습니다', ''));
      for (const n of options) select.add(new Option(n + (products.has(n) ? '' : ' · 미등록'), n));
      select.disabled = !options.length;
      add.disabled = true;
      updateSummary();
      hint();
    }
    function makeRow(name) {
      const row = document.createElement('div');
      row.dataset.countName = name;
      row.setAttribute('role','listitem');
      const p = products.get(name);
      const preview = p && rowPreview(p);
      const pending = preview && (preview.changed || !preview.valid);
      const reason = !p ? '미등록' : pending ? '표 수정 중' : '';
      const initial = p ? plain(preview.remaining) : '';
      row.className = 'ce-row ce-grid' + (!p ? ' ce-missing' : pending ? ' ce-pending' : '');
      const escaped = safe(name);
      const alternate = p && p.name !== name ? `<small>${safe(p.name)}</small>` : '';
      row.innerHTML = `
        <div class="ce-position">
          <span class="ce-grip" title="드래그로 순서 이동" aria-hidden="true">${grip}</span>
          <span class="ce-no"></span>
        </div>
        <div class="ce-name">${escaped}${alternate}</div>
        <div class="ce-number">
          <input data-count-qty type="text" autocomplete="off" inputmode="decimal" aria-label="${escaped} 남은수량"
            spellcheck="false" ${reason ? 'disabled' : ''} value="${!p ? '' : initial}" placeholder="${reason}">
          <span>${p ? safe(p.unit) : ''}</span>
          ${pending ? '<small>표 수정 중</small>' : ''}
        </div>
        <div class="ce-manage">
          <button class="ce-icon" data-count-up aria-label="${escaped} 위로" title="위로">${up}</button>
          <button class="ce-icon" data-count-down aria-label="${escaped} 아래로" title="아래로">${down}</button>
          <button class="ce-icon" data-count-remove aria-label="${escaped} 삭제" title="목록에서 삭제">${trash}</button>
        </div>`;
      const input = row.querySelector('input');
      if (p) input.dataset.id = p.id;
      input.classList.toggle('ce-negative', Number(initial) < 0);
      return row;
    }
    // On narrow screens the parent navigation can push the frame below the fold.
    function fitFrame() {
      if (!dialog.open || !window.frameElement) return;
      const frame = window.frameElement;
      dialog.style.setProperty('--ce-viewport', Math.floor(window.parent.innerHeight * 0.94) + 'px');
      const bounds = frame.getBoundingClientRect();
      if (bounds.top < 0 || bounds.bottom > window.parent.innerHeight)
        frame.scrollIntoView({block:'center', behavior:'instant'});
    }
    window.addEventListener('resize', fitFrame);
    function open() {
      if (dialog.open) return;
      list.replaceChildren(...data.countLayout.map(makeRow));
      updateList();
      dialog.showModal();
      fitFrame();
      list.scrollTop = 0;
    }
    function close() {
      if (!busy && (!dirty() || confirm('저장하지 않은 재고수정 내용을 버리고 닫을까요?'))) dialog.close();
    }
    byId('count-close').onclick = close;
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
    select.onchange = () => { add.disabled = !select.value; };
    add.onclick = () => {
      if (!select.value || names().includes(select.value)) return;
      const row = makeRow(select.value);
      list.append(row);
      updateList();
      row.scrollIntoView({block:'nearest'});
      row.querySelector('input:not(:disabled)')?.focus();
    };
    list.addEventListener('click', event => {
      const button = event.target.closest('button'), row = rowOf(event.target);
      if (!button || !row) return;
      if (button.hasAttribute('data-count-remove')) {
        if (row.classList.contains('ce-edited') && !confirm(row.dataset.countName + '의 수정값을 버리고 목록에서 뺄까요?')) return;
        row.remove();
      } else if (button.hasAttribute('data-count-up')) {
        row.previousElementSibling?.before(row);
      } else if (button.hasAttribute('data-count-down')) {
        row.nextElementSibling?.after(row);
      }
      updateList();
      if (row.isConnected) {
        row.scrollIntoView({block:'nearest'});
        button.focus({preventScroll:true});
      }
    });
    // Retain the same input elements during a drag, including unsaved values.
    let drag = null;
    list.addEventListener('pointerdown', event => {
      if (drag || !event.isPrimary || event.button !== 0 || !event.target.closest('.ce-grip')) return;
      event.preventDefault();
      const row = rowOf(event.target);
      drag = {id:event.pointerId, row, y:event.clientY, index:rows().indexOf(row)};
      list.setPointerCapture(drag.id);
      row.classList.add('ce-dragging');
      function track() {
        if (!drag || drag.row !== row) return;
        const y = drag.y, area = list.getBoundingClientRect();
        if (y < area.top + 28) list.scrollTop -= 8;
        if (y > area.bottom - 28) list.scrollTop += 8;
        const before = rows().find(other => {
          const r = other.getBoundingClientRect();
          return other !== row && y < r.top + r.height / 2;
        }) || null;
        if (row.nextElementSibling !== before) list.insertBefore(row,before);
        drag.frame = requestAnimationFrame(track);
      }
      drag.frame = requestAnimationFrame(track);
    });
    list.addEventListener('pointermove', event => {
      if (drag?.id === event.pointerId) drag.y = event.clientY;
    });
    function stopDrag(event) {
      if (!drag || event.pointerId !== drag.id) return;
      const {row,index,frame} = drag;
      drag = null;
      cancelAnimationFrame(frame);
      row.classList.remove('ce-dragging');
      if (event.type === 'pointercancel') {
        row.remove();
        list.insertBefore(row,list.children[index] || null);
      }
      updateList();
    }
    for (const type of ['pointerup','pointercancel','lostpointercapture']) list.addEventListener(type,stopDrag);

    function read(input) {
      const raw = input.value.trim();
      if (!raw) return input.defaultValue;
      if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw)) return null;
      const value = Number(raw);
      if (Math.abs(value) > 10000000 || ((raw.split('.')[1] || '').replace(/0+$/,'').length > 8)) return null;
      return plain(value);
    }
    list.addEventListener('input', event => {
      const input = event.target;
      if (!input.hasAttribute('data-count-qty')) return;
      const value = read(input);
      input.setAttribute('aria-invalid', String(value === null));
      rowOf(input).classList.toggle('ce-edited', value === null || Number(value) !== Number(input.defaultValue));
      input.classList.toggle('ce-negative', Number(value) < 0);
      updateSummary();
      if (value === null) message('남은수량은 소수점 8자리 이내의 숫자로 입력해 주세요.', true);
      else message('빈칸은 기존 수량을 유지합니다. 남은수량이 없으면 0을 입력하세요.');
    });
    list.addEventListener('focusin', event => {
      if (event.target.matches('input')) event.target.select();
    });
    list.addEventListener('focusout', event => {
      if (event.target.matches('input') && !event.target.value.trim()) event.target.value = event.target.defaultValue;
    });
    list.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || event.isComposing || !event.target.matches('input')) return;
      event.preventDefault();
      const inputs = Array.from(list.querySelectorAll('input:enabled'));
      const next = inputs[inputs.indexOf(event.target) + (event.shiftKey ? -1 : 1)];
      if (next) next.focus();
      else if (!event.shiftKey && !save.disabled) save.focus();
    });
    function issue(input, messageText) {
      if (input) {
        input.setAttribute('aria-invalid','true');
        input.focus();
      }
      message(messageText,true);
    }
    async function commit(layoutOnly) {
      if (busy || drag) return;
      const fields = {};
      if (orderChanged()) fields.countLayout = names();
      if (!layoutOnly && changed().length) {
        const draft = {};
        for (const input of changed()) {
          const value = read(input);
          if (value === null) return issue(input, rowOf(input).dataset.countName + '의 남은수량을 확인해 주세요.');
          draft[input.dataset.id] = {remainingRaw:value};
        }
        const {errors,changes} = validate(draft);
        if (errors.length) return issue(list.querySelector(`input[data-id="${errors[0].id}"]`), errors[0].message);
        const large = changes.filter(row => row.large);
        if (large.length) {
          const details = large.map(row => {
            const p = row.preview.p;
            return label(p.name) + '   ' + fmt(row.before,8) + ' → ' + fmt(row.actual,8) + p.unit;
          });
          if (!confirm('5박스 이상 조정되는 품목입니다.\n\n' + details.join('\n') + '\n\n입력한 수량으로 저장할까요?')) return;
          fields.confirmed = true;
        }
        fields.draft = draft;
      }
      if (!fields.draft && !fields.countLayout) return;
      busy = true;
      dialog.inert = true;
      message('저장 중입니다.');
      try {
        await saveEditor(fields);
        if (layoutOnly) {
          updateSummary();
          message(changed().length ? '목록과 순서를 저장했습니다. 입력한 수량은 재고 저장을 눌러 반영하세요.' : '목록과 순서를 저장했습니다.');
        } else {
          dialog.close();
          const number = Object.keys(fields.draft || {}).length;
          toast(number ? number + '개 품목의 남은수량을 저장했습니다.' : '목록과 순서를 저장했습니다.');
          document.querySelector('[data-action="open-count-editor"]')?.focus({preventScroll:true});
        }
      } catch (e) {
        message(e.message || '저장 여부를 확인하려면 새로고침해 주세요.',true);
      } finally {
        dialog.inert = false;
        busy = false;
      }
    }
    layoutSave.onclick = () => commit(true);
    save.onclick = () => commit(false);
    return {open,dirty};
  }
  return {mount};
})();
