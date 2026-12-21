'use strict';
(() => {
  const format = n => n.toLocaleString('ko-KR',{maximumFractionDigits:8});
  const numeric = s => Number(s.replace(/[,₩]/g,'').trim());
  const valid = n => Number.isFinite(n) && n >= 1e-8 && n < 1e19;
  const won = n => Math.round(n).toLocaleString('ko-KR')+'원';
  const label = (n,u) => /^\d/.test(u) ? u+' × '+format(n) : format(n)+' '+u;
  function normalized(u) {
    const k=u.normalize('NFKC').replace(/\s/g,'').toUpperCase();
    return ({'박스':'BOX',PACK:'팩','개':'EA'})[k] || k;
  }
  function node(type,text) {
    const el=document.createElement(type);
    el.textContent=text;
    return el;
  }
  function line(box,...values) {
    const row=document.createElement('div');
    row.className=values.length===2?'pair':'compare';
    values.forEach((value,i)=>row.append(node(i===values.length-1?'b':'span',value)));
    box.append(row);
  }
  for(const form of document.querySelectorAll('.entry,details form:has([name=multiplier]),.material-edit')) {
    const input=name=>form.elements.namedItem(name)?.value.trim()||'';
    const factor=form.querySelector('[data-factor]');
    let result=form.closest('.setup')?.querySelector('[data-result]');
    if(!result) {
      result=document.createElement('div');
      result.setAttribute('aria-live','polite');
      result.dataset.result='';
      form.after(result);
    }
    function update() {
      result.replaceChildren();
      if(form.elements.namedItem('base_unit')) {
        const base=input('base_unit'), display=input('display_unit')||base;
        const same=normalized(base)===normalized(display);
        const field=form.elements.display_factor;
        field.closest('div').hidden=same;
        field.disabled=same;
        const n=numeric((same?'':input('display_factor'))||(same?'1':''));
        if(factor)factor.textContent='표시단위당 수량';
        if(!base) {result.textContent='기록단위를 입력하면 표시 예시가 나옵니다.';return;}
        if(same && n!==1) {result.textContent='표시단위가 같으면 수량을 비우거나 1을 입력하세요.';return;}
        if(!valid(n)) {result.textContent='표시단위당 수량을 양수로 입력하세요.';return;}
        result.append(node('strong',same?'동일 단위 · '+base:'1 '+display+' = '+label(n,base)));
        line(result,'매입량 표시',same?base:display);
        line(result,'평균단가 기준',/^\d/.test(base)?base:'1 '+base);
      } else {
        const select=form.elements.namedItem('material_id');
        const u=select.selectedOptions[0]?.dataset.unit;
        const n=numeric(input('multiplier')), src=input('source_unit');
        if(factor)factor.textContent='환산수량'+(u&&normalized(src)!==normalized(u)?' ('+u+')':'');
        if(input('use')==='미사용'){result.textContent='미사용 규칙은 매입 반영에서 제외됩니다.';return;}
        if(!select.value){result.textContent='연결 원물을 선택하세요.';return;}
        if(!valid(n)){result.textContent='환산수량을 양수로 입력하세요.';return;}
        const option=select.selectedOptions[0].dataset;
        if(src && normalized(src)===normalized(option.display||'') && n!==Number(option.ratio))
          result.append(node('small','표시 기준과 배수가 다릅니다. 실제 포장 수량을 확인하세요.'));
        line(result,'거래명세서','매입기록');
        for(const q of [1,5,10]) line(result,label(q,src||'(단위 제한 없음)'),'→ '+label(q*n,u||'(단위 미설정)'));
      }
    }
    form.addEventListener('input',update);
    form.addEventListener('change',update);
    update();
  }
  for(const form of document.querySelectorAll('.correction')) {
    const box=form.querySelector('.comparison'), input=form.elements.actual_quantity;
    const {before,unit,amount}=form.dataset;
    function update() {
      const q=numeric(input.value), old=Number(before);
      box.replaceChildren();
      if(!valid(q)||old<=0){box.textContent='입고수량을 확인하세요.';return;}
      line(box,'항목','수정 전','수정 후');
      line(box,'기록수량',label(old,unit),label(q,unit));
      line(box,'총매입금액',won(amount),won(amount));
      line(box,'평균단가',won(amount/old),won(amount/q));
      const delta=Number(amount)?(old/q-1)*100:0;
      const change=node('div','단가 변동 '+(delta>0?'+':'')+delta.toFixed(1)+'%');
      change.className=delta>0?'price-up':delta<0?'price-down':'';
      box.append(change);
    }
    input.addEventListener('input',update);
    update();
  }
  document.querySelector('.actions')?.closest('form').addEventListener('submit',e=>{
    if(e.submitter?.value==='cancel'&&!confirm('전표를 취소하고 해당 매입기록을 제거할까요?'))e.preventDefault();
  });
  const panel=document.querySelector('#pending-lines');
  if(!panel)return;
  const rows=[...panel.querySelectorAll('tr[data-state]')];
  const filters=document.getElementById('pending-filters');
  filters.classList.add('filters');
  const all=document.getElementById('pending-all');
  const items=[...panel.querySelectorAll('[form="pending-selection"]')];
  const selected=document.getElementById('pending-selection');
  const visible=()=>items.filter(x=>!x.closest('tr').hidden);
  function refresh() {
    const shown=visible(), count=shown.filter(x=>x.checked).length;
    all.disabled=!shown.length;
    all.checked=!!shown.length&&count===shown.length;
    all.indeterminate=count>0&&count<shown.length;
    selected.querySelector('button').disabled=!count;
    document.getElementById('pending-count').textContent='선택 '+count+'건';
    return count;
  }
  for(const r of rows) {
    const state=r.dataset.state;
    r.dataset.group=state==='등록 가능'?state:['원물 확인 필요','환산규칙 누락','연결 원물 없음'].includes(state)?'설정 필요':'확인 필요';
  }
  filters.append(node('small','현재 목록'));
  for(const title of ['전체','설정 필요','확인 필요','등록 가능']) {
    const match=r=>title==='전체'||r.dataset.group===title;
    const n=rows.filter(match).length;
    const b=node('button',title+' '+n+'건');
    b.type='button';b.disabled=!n;
    b.setAttribute('aria-pressed',String(title==='전체'));
    b.onclick=()=>{
      for(const btn of filters.querySelectorAll('button'))btn.setAttribute('aria-pressed',String(btn===b));
      for(const r of rows)r.hidden=!match(r);
      for(const x of items)if(x.closest('tr').hidden)x.checked=false;
      refresh();
    };
    filters.append(b);
  }
  all.onchange=()=>{for(const x of visible())x.checked=all.checked;refresh();};
  for(const x of items)x.addEventListener('change',refresh);
  refresh();
  selected.onsubmit=e=>{
    const n=refresh();
    if(!n||!confirm('선택한 '+n+'건만 매입 등록할까요?'))e.preventDefault();
  };
  document.getElementById('pending-bulk').onsubmit=e=>{
    if(!confirm('선택과 필터에 관계없이 화면 밖의 처리 가능 품목까지 일괄 반영합니다. 계속할까요?'))e.preventDefault();
  };
})();

// Keep the original POST form (including its CSRF token) intact in the dialog.
(() => {
  const modal=document.getElementById('quantity-modal');
  if(modal && typeof modal.showModal==='function') {
    let active;
    modal.querySelector('button').onclick=()=>modal.close();
    modal.addEventListener('close',()=>{
      if(!active||modal.open)return;
      const {details,form,opener}=active;
      details.append(form);
      form.reset();
      form.querySelector('[name=actual_quantity]').dispatchEvent(new Event('input'));
      active=null;
      opener.focus({preventScroll:true});
    });
    for(const form of document.querySelectorAll('.correction')) {
      const details=form.closest('details'), opener=details.querySelector('summary');
      const cancel=document.createElement('button');
      cancel.textContent='취소';
      cancel.type='button';
      cancel.className='alt';
      cancel.onclick=()=>modal.close();
      form.querySelector('.dialog-actions').insertBefore(cancel,form.querySelector('[value=save]'));
      opener.setAttribute('aria-haspopup','dialog');
      opener.onclick=event=>{
        event.preventDefault();
        active={details,form,opener};
        modal.querySelector('h3').textContent=form.dataset.name;
        modal.append(form);
        modal.showModal();
        const field=form.querySelector('[name=actual_quantity]');
        field.focus();
        field.select();
      };
    }
  }
  for(const select of document.querySelectorAll('.entry select[name=use]')) {
    const toggle=document.createElement('button');
    toggle.type='button';
    toggle.className='use-switch';
    toggle.setAttribute('role','switch');
    toggle.setAttribute('aria-label','환산규칙 사용');
    function render(){
      toggle.setAttribute('aria-checked',String(select.value==='사용'));
      toggle.textContent=select.value;
    }
    toggle.onclick=()=>{
      select.value=select.value==='사용'?'미사용':'사용';
      select.dispatchEvent(new Event('change',{bubbles:true}));
    };
    select.onchange=render;
    select.hidden=true;
    select.after(toggle);
    render();
  }
  for(const field of document.querySelectorAll('.entry input:not([hidden]),.entry button.use-switch')) {
    const caption=field.closest('div')?.querySelector('label');
    if(caption) {
      field.id=field.id||'entry-'+(field.name||field.getAttribute('role'));
      caption.htmlFor=field.id;
    }
  }
  const page=document.body.dataset.page;
  if(page==='slips'||page==='slip') {
    for(const cell of document.querySelectorAll('main tr td:last-child')) {
      if(cell.colSpan>1||cell.querySelector('span'))continue;
      const text=cell.firstChild?.textContent.trim();
      if(!text)continue;
      const tag=document.createElement('span');
      tag.className='status '+(['처리완료','입력완료'].includes(text)?'done':/취소|미사용/.test(text)?'off':'check');
      tag.textContent=text.endsWith(' → 입력완료')?'등록 가능':text;
      if(tag.textContent==='등록 가능')tag.className='status done';
      cell.firstChild.replaceWith(tag);
    }
  }
})();
