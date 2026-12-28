(()=>{
 const panel=document.querySelector('#inventory-products');
 if(!panel)return;
 const search=panel.querySelector('input[type=search]'),list=panel.querySelector('.settings-table-scroll');
 const k='inventory-product-position';
 const cached=sessionStorage.getItem(k);
 sessionStorage.removeItem(k);
 if(cached){
  const pos=JSON.parse(cached);
  search.value=pos.query;
  search.dispatchEvent(new Event('input'));
  list.scrollTop=pos.offset;
 }
 panel.addEventListener('submit',()=>{
  sessionStorage.setItem(k,JSON.stringify({query:search.value,offset:list.scrollTop}));
 });
})();
