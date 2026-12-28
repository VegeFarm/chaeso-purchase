(() => {
 const form=document.getElementById('inventory-master-form');
 if(!form)return;
 const field=n=>form.elements.namedItem(n);
 const unitKey=v=>({박스:'BOX',PACK:'팩',개:'EA'})[String(v||'').replace(/\s/g,'').toUpperCase()]||String(v||'').replace(/\s/g,'').toUpperCase();
 const record=unitKey(form.dataset.record),display=unitKey(form.dataset.display),ratio=Number(form.dataset.ratio);
 const active=form.dataset.active==='1';
 const seed=field('seed_name'),opening=field('opening'),alias=field('stock_name');
 function syncOpening(){
  // Existing 12.28 seed uses original balance before activation only.
  // A new pre-start linked item, and all post-start items, require an explicit opening.
  const useSeed=!!seed.value&&seed.selectedOptions[0]?.textContent.includes('12.28 잔량');
  const required=active||!useSeed;
  opening.required=required;
  opening.disabled=!required;
  document.getElementById('inventory-opening-field').hidden=!required;
 }
 seed.addEventListener('change',syncOpening);
 function preview(){
  const u=field('stock_unit').value||'—';
  document.getElementById('stock-basis').textContent='stock '+alias.value+' · 재고 1 '+u+' = '+(field('quantity_per_stock').value||'?')+' '+form.dataset.record+(field('box').value?' · 1박스 = '+field('box').value+' '+u:' · 박스 규격 미등록 (5박스 경고 제외)');
 }
 form.addEventListener('input',preview);
 form.addEventListener('invalid',e=>{const d=e.target.closest('details');if(d)d.open=true},true);
 const raw=document.querySelector('#edit form.entry');
 form.addEventListener('submit',e=>{
  if(raw&&Array.from(raw.querySelectorAll('input')).some(x=>x.value!==x.defaultValue)){
   e.preventDefault();alert('변경된 원물 정보를 먼저 저장하세요. 재고 설정은 원물 저장 후 적용할 수 있습니다.');
  }
 });
 preview();
 field('stock_unit').addEventListener('change',()=>{
  const wanted=unitKey(field('stock_unit').value);
  const factor=wanted&&record&&wanted===record?1:wanted&&wanted===display&&ratio>0?ratio:null;
  field('quantity_per_stock').value=factor??'';
  const base=Number(form.dataset.box);
  const box=wanted==='BOX'?1:factor&&base>0?Number((base/factor).toFixed(8)):null;
  field('box').value=box??'';preview();
 });
 syncOpening();
})();
