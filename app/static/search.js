'use strict';
(() => {
  const normalize = value => value.normalize('NFKC').toLocaleLowerCase('ko-KR').replace(/\s+/g, '');
  const matches = (value, query) => query.split(/\s+/).filter(Boolean).every(part => normalize(value).includes(normalize(part)));
  for (const picker of document.querySelectorAll('[data-material-picker]')) {
    const input = picker.querySelector('[data-picker-search]');
    const select = picker.querySelector('select');
    const status = picker.querySelector('[data-picker-status]');
    const original = Array.from(select.options, option => option.cloneNode(true));
    let lastChoice = select.value;
    const filter = () => {
      const query = input.value.trim();
      const previous = select.value;
      const visible = query ? original.filter(o => o.value !== '' && o.value !== '0' && matches(o.textContent, query)) : original;
      select.replaceChildren();
      if (query && !visible.some(o => o.value === previous) && visible.length !== 1) {
        const placeholder = new Option(visible.length ? '원물 선택' : '검색 결과 없음', '');
        placeholder.disabled = true;
        select.add(placeholder);
      }
      for (const option of visible) select.add(option.cloneNode(true));
      if (visible.some(o => o.value === previous)) select.value = previous;
      else if (query && visible.length === 1) select.value = visible[0].value;
      else if (!query && visible.some(o => o.value === lastChoice)) select.value = lastChoice;
      else select.value = query ? '' : (original[0]?.value ?? '');
      if (select.value) lastChoice = select.value;
      status.hidden = !query;
      status.textContent = visible.length ? `${visible.length}개 검색됨 · 목록에서 선택` : '일치하는 원물이 없습니다.';
      select.setCustomValidity(query && !select.value ? '검색 결과에서 원물을 선택하세요.' : '');
    };
    input.addEventListener('input', filter);
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.isComposing) {event.preventDefault();select.focus();}
    });
    select.addEventListener('change', () => {lastChoice = select.value;select.setCustomValidity('');});
  }
  for (const panel of document.querySelectorAll('[data-table-search]')) {
    const input = panel.querySelector('[data-row-search]');
    const rows = Array.from(panel.querySelectorAll('[data-search-row]'));
    const status = panel.querySelector('[data-row-status]');
    input.addEventListener('input', () => {
      let count = 0;
      for (const row of rows) {row.hidden = !matches(row.dataset.searchRow, input.value.trim());if (!row.hidden) count++;}
      status.hidden = count !== 0;
    });
  }
})();
