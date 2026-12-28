(() => {
 const form=document.getElementById('inventory-master-form');
 if(!form)return;
 const field=n=>form.elements.namedItem(n);
 const unitKey=v=>({박스:'BOX',PACK:'팩',개:'EA'})[String(v||'').replace(/\s/g,'').toUpperCase()]||String(v||'').replace(/\s/g,'').toUpperCase();
 const record=unitKey(form.dataset.record),display=unitKey(form.dataset.display),ratio=Number(form.dataset.ratio);
 const active=form.dataset.active==='1';
 const seed=field('seed_name'),opening=field('opening'),alias=field('stock_name');
 let lastAlias=alias.value;
 function syncOpening(){
  // Existing 12.28 seed uses original balance before activation only.
  // A new pre-start linked item, and all post-start items, require an explicit opening.
  const useSeed=!!seed.value&&seed.selectedOptions[0]?.textContent.includes('12.28 잔량');
  const required=active||!useSeed;
  opening.required=required;
  opening.disabled=!required;
  document.getElementById('inventory-opening-field').hidden=!required;
 }
 seed.addEventListener('change',()=>{
  if(!alias.value||alias.value===lastAlias)alias.value=seed.value||form.dataset.materialName;
  lastAlias=alias.value;syncOpening();
 });
 field('stock_unit').addEventListener('change',()=>{
  const wanted=unitKey(field('stock_unit').value);
  const factor=wanted&&record&&wanted===record?1:wanted&&wanted===display&&ratio>0?ratio:null;
  field('quantity_per_stock').value=factor??'';
  let box=wanted==='BOX'?1:display==='BOX'&&wanted===record&&ratio>0?ratio:record==='BOX'&&wanted===display&&ratio>0?Number((1/ratio).toFixed(8)):null;
  field('box').value=box??'';
 });
 syncOpening();
})();
