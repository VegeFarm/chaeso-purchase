'use strict';
(() => {
  const normalize = value => value.normalize('NFKC').toLocaleLowerCase('ko-KR').replace(/\s+/g, '');
  const matches = (value, query) => query.split(/\s+/).filter(Boolean).every(part => normalize(value).includes(normalize(part)));
  let activePicker = null;
  let nextId = 0;
  // Keep the original select for no-JS fallback and as the submitted ID.
  for (const picker of document.querySelectorAll('[data-material-picker]')) {
    const select = picker.querySelector('select');
    const options = Array.from(select.options).filter(o => o.value !== '').map(o => ({value:o.value, name:o.textContent.trim()}));
    const input = document.createElement('input');
    const list = document.createElement('div');
    const id = `material-options-${++nextId}`;
    input.type = 'text';input.autocomplete = 'off';input.spellcheck = false;
    input.placeholder = '원물명 검색';input.setAttribute('aria-label', select.getAttribute('aria-label') || '원물 선택');
    input.setAttribute('role','combobox');input.setAttribute('aria-autocomplete','list');input.setAttribute('aria-controls',id);input.setAttribute('aria-expanded','false');
    input.required = select.required;input.dataset.pickerSearch = '';
    list.id = id;list.className = 'picker-list';list.setAttribute('role','listbox');list.hidden = true;
    picker.append(input);(picker.closest("dialog")||document.body).append(list);picker.classList.add('enhanced');
    select.hidden = true;select.required = false;
    let visible = [], cursor = -1, composing = false, committed = select.value;
    const current = () => options.find(o => o.value === committed);
    const showValue = () => {input.value = current()?.name ?? '';select.value = committed;validate();};
    function validate() {
      const match = options.find(o => o.name === input.value.trim());
      select.value = match?.value ?? '';
      select.dispatchEvent(new Event('change',{bubbles:true}));
      input.setCustomValidity(match ? '' : '목록에서 원물을 선택하세요.');
      return match;
    }
    function position() {
      if (list.hidden) return;
      const r = input.getBoundingClientRect();
      if (r.bottom < 0 || r.top > window.innerHeight || !r.width) {close();return;}
      const below = window.innerHeight-r.bottom-8, above=r.top-8;
      const up = below<180 && above>below;
      list.style.width = `${r.width}px`;list.style.left = `${r.left}px`;
      list.style.maxHeight = `${Math.max(45,Math.min(260,up?above:below))}px`;
      list.style.top = up?'auto':`${r.bottom+3}px`;
      list.style.bottom = up?`${window.innerHeight-r.top+3}px`:'auto';
    }
    function highlight(index) {
      cursor=index;
      Array.from(list.querySelectorAll('[role=option]')).forEach((o,i)=>o.classList.toggle('active',i===cursor));
      const item=list.querySelectorAll('[role=option]')[cursor];
      if(item){input.setAttribute('aria-activedescendant',item.id);item.scrollIntoView({block:'nearest'});}
      else input.removeAttribute('aria-activedescendant');
    }
    function close() {list.hidden=true;input.setAttribute('aria-expanded','false');input.removeAttribute('aria-activedescendant');if(activePicker===control)activePicker=null;}
    function choose(option) {committed=option.value;showValue();close();select.dispatchEvent(new Event('chosen'));if(select.form?.id==="range")select.form.requestSubmit();}
    function render(query) {
      if(activePicker && activePicker!==control)activePicker.close();
      activePicker=control;visible=options.filter(o=>matches(o.name,query));cursor=-1;list.replaceChildren();
      visible.forEach((o,i)=>{
        const item=document.createElement('div');item.id=`${id}-${i}`;item.className='picker-option';item.textContent=o.name;item.setAttribute('role','option');item.setAttribute('aria-selected',String(o.value===select.value));
        item.addEventListener('pointerdown',e=>e.preventDefault());item.addEventListener('click',()=>{choose(o);input.focus();});list.append(item);
      });
      if(!visible.length){const empty=document.createElement('div');empty.className='picker-empty';empty.textContent='검색 결과 없음';list.append(empty);}
      list.hidden=false;input.setAttribute('aria-expanded','true');position();
      input.removeAttribute('aria-activedescendant');
    }
    const control={close,position,picker,list};
    function open(){if(list.hidden){render(input.value===current()?.name?'':input.value.trim());}}
    input.addEventListener('focus',()=>{open();input.select();});
    input.addEventListener('click',open);
    input.addEventListener('input',()=>{validate();render(input.value.trim());});
    input.addEventListener('compositionstart',()=>{composing=true;});
    input.addEventListener('compositionend',()=>{composing=false;validate();render(input.value.trim());});
    input.addEventListener('keydown',e=>{
      if(composing || e.isComposing || e.keyCode===229)return;
      if(e.key==='Escape'){e.preventDefault();showValue();close();return;}
      if(e.key==='ArrowDown'||e.key==='ArrowUp'){
        e.preventDefault();open();if(visible.length)highlight(cursor<0?(e.key==='ArrowDown'?0:visible.length-1):(cursor+(e.key==='ArrowDown'?1:-1)+visible.length)%visible.length);return;
      }
      if(e.key==='Enter'&&!list.hidden){e.preventDefault();const option=visible[cursor]||validate()||(visible.length===1?visible[0]:null);if(option)choose(option);else input.reportValidity();}
    });
    input.addEventListener('blur',()=>{const exact=validate();if(exact){committed=exact.value;showValue();}close();});
    select.addEventListener('preset',()=>{committed=select.value;showValue();});
    showValue();
  }
  document.addEventListener('pointerdown',e=>{if(activePicker&&!activePicker.picker.contains(e.target)&&!activePicker.list.contains(e.target))activePicker.close();});
  window.addEventListener('resize',()=>activePicker?.position());
  window.addEventListener('scroll',e=>{if(activePicker&&(!(e.target instanceof Node)||!activePicker.list.contains(e.target)))activePicker.position();},true);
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
  for (const form of document.querySelectorAll('[data-reactivation-form]')) {
    const all = form.querySelector('[data-reactivation-all]');
    const count = form.querySelector('[data-reactivation-count]');
    const items = Array.from(form.querySelectorAll('input[name="line_ids"]'));
    const submit = form.querySelector('button');
    const confirm = form.querySelector('input[name=confirm]');
    function refresh() {
      const n = items.filter(item => item.checked).length;
      count.textContent = `선택 ${n}건`;
      all.checked = items.length > 0 && n === items.length;
      all.indeterminate = n > 0 && n < items.length;
      all.disabled = items.length === 0;
      confirm.disabled = items.length === 0;
      submit.disabled = n === 0 || !confirm.checked;
    }
    all.addEventListener('change', () => {items.forEach(item => {item.checked = all.checked;});refresh();});
    items.forEach(item => item.addEventListener('change', refresh));
    confirm.addEventListener('change', refresh);
    refresh();
  }
})();
