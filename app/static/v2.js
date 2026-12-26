'use strict';
document.addEventListener('DOMContentLoaded',()=>{
 const $=s=>document.querySelector(s);
 const criteria=$('.bulk-criteria');
 if(criteria){
    const modes=[...criteria.querySelectorAll('[name=period]')];
    function syncPeriod(){
      const show=criteria.elements.namedItem('period').value!=='all';
      for(const wrapper of criteria.querySelectorAll('[data-bulk-date]')){
        wrapper.hidden=!show;
        const input=wrapper.querySelector('input');
        input.disabled=!show;input.required=show;
      }
    }
    modes.forEach(mode=>mode.addEventListener('change',syncPeriod));
    syncPeriod();
 }
 const bulk=$('#bulk-apply');
 if(bulk){
   const boxes=[...bulk.querySelectorAll('[name=record_ids]')],all=$('#bulk-all');
   const confirmBox=bulk.elements.namedItem('confirm');
   function refresh(reset){
     const n=boxes.filter(b=>b.checked).length;
     all.checked=n===boxes.length;all.indeterminate=n>0&&n<boxes.length;
     $('#bulk-count').textContent=n+'건 선택';
     bulk.querySelector('button').disabled=!n;
     if(reset)confirmBox.checked=false;
   }
   all.addEventListener('change',()=>{boxes.forEach(b=>b.checked=all.checked);refresh(true);});
   boxes.forEach(b=>b.addEventListener('change',()=>refresh(true)));
   refresh(false);
   bulk.addEventListener('submit',e=>{
     const selected=boxes.filter(b=>b.checked);
     if(!selected.length){e.preventDefault();return;}
     // Avoid posting hundreds of separate form fields for long date ranges.
     bulk.elements.namedItem('selection').value=selected.length===boxes.length?'all':selected.map(b=>b.value).join(',');
     boxes.forEach(b=>{b.disabled=true});
   });
 }
 document.querySelectorAll('[data-open]').forEach(b=>b.onclick=()=>document.getElementById(b.dataset.open).showModal());
 document.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>b.closest('dialog').close());
 $('dialog[data-auto]')?.showModal();
 $('[data-dates]')?.addEventListener('click',()=>{
   const el=$('#dates');
   if($('#range'))el.hidden=!el.hidden;
   el.querySelector('input').focus();
 });
 $('#size')?.addEventListener('change',e=>{
   const url=new URL(location.href);
   url.searchParams.set('size',e.target.value);
   url.searchParams.delete('offset');
   location.assign(url);
 });
 function suggest(select,source,input){
   const opt=select.selectedOptions[0]?.dataset;
   if(!opt)return;
   input.value=source && source.trim().toUpperCase()===opt.display.toUpperCase()?Number(opt.ratio):1;
   input.dispatchEvent(new Event('input',{bubbles:true}));
 }
 const rule=$('#edit form[action="/rules"]');
 if(rule){
   const f=rule.elements;
   const update=()=>suggest(f.material_id,f.source_unit.value,f.multiplier);
   f.material_id.addEventListener('chosen',update);
   f.source_unit.addEventListener('change',update);
 }
 const dialog=$('#line');
 const amount=n=>n.toLocaleString('ko-KR',{maximumFractionDigits:8});
 const won=n=>Math.round(n).toLocaleString('ko-KR')+'원';
 if(dialog){
   const form=dialog.querySelector('form'), f=form.elements;
   for(const b of document.querySelectorAll('[data-line]'))b.onclick=()=>{
     const d=b.dataset;
     form.action='/slips/'+(d.slip||form.dataset.slip)+'/line/'+d.line;
     f.material_id.onchange=null;
     if(form.onchosen)f.material_id.removeEventListener('chosen',form.onchosen);
     form.onchosen=()=>{
       if(d.mid && f.material_id.value===d.mid){
         f.multiplier.value=d.factor;
         f.multiplier.dispatchEvent(new Event('input',{bubbles:true}));
       }else suggest(f.material_id,d.source,f.multiplier);
     };
     const warning=$('#unit-warning');
     warning.hidden=!d.ruleUnit;
     warning.textContent=d.ruleUnit?'단위 불일치 · 기존 '+d.ruleUnit+' / 명세서 '+d.source+' · 실제 환산수량을 확인하세요.':'';
     f.material_id.addEventListener('chosen',form.onchosen);
     f.scope.value='once';
     f.confirm.checked=false;
     f.multiplier.value=d.factor;
     f.material_id.value=d.mid;
     f.material_id.dispatchEvent(new Event('preset'));
     $('#origin').textContent=d.original+' · '+amount(+d.q)+' '+d.source+' · '+won(d.price);
     function preview(e){
       if(e?.target===f.confirm)return;
       f.confirm.checked=false;
       const n=Number(f.multiplier.value.replaceAll(',',''))*Number(d.q);
       const u=f.material_id.selectedOptions[0]?.dataset.unit||'';
       $('#conversion').textContent=f.material_id.value&&n>0&&Number.isFinite(n)?
         amount(+d.q)+' '+d.source+' → '+amount(n)+' '+u+' 기록 · 단가 '+won(d.price/n)+(u?'/'+u:''):'연결 원물과 환산수량을 확인하세요.';
     }
     form.oninput=form.onchange=preview;
     preview();dialog.showModal();
   };
 }
 const box=$('#plot');
 if(!box)return;
 const escape=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
 const data=JSON.parse(box.dataset.rows),u=escape(box.dataset.unit||'단위 미설정'),du=escape(box.dataset.display||'단위 미설정');
 const price=r=>r.a/r.q,short=d=>d.slice(5).replace('-','.'),avg=a=>a.reduce((v,r)=>v+r.a,0)/a.reduce((v,r)=>v+r.q,0);
// Round only the axis bounds. Keep prices and the weighted mean at full precision.
function priceAxis(values){
 const min=Math.min(...values),max=Math.max(...values),span=max-min;
 let step=[100,500,1000,2000,5000,10000].find(v=>span<=5*v);
 if(!step){
   const scale=10**Math.floor(Math.log10(span/5));
   step=[1,2,5,10].map(v=>v*scale).find(v=>5*v>=span);
 }
 const first=Math.floor(min/step),last=Math.ceil(max/step);
 const intervals=Math.max(4,last-first);
 let origin=first-Math.floor((intervals-(last-first))/2);
 if(min>=0)origin=Math.max(0,origin);
 return {low:origin*step,high:(origin+intervals)*step,intervals};
}
function graph(data){
 const line=chartMode!==2,bars=chartMode!==1,n=data.length;
 const mean=avg(data),values=data.map(price),{low,high,intervals}=priceAxis(values),max=Math.max(...data.map(r=>r.v))||1;
 const start=96,end=928,base=201,barTop=line?256:33,bottom=bars?(line?357:224):base;
 const x=i=>start+(i+.5)*(end-start)/n,y=v=>base-(v-low)/(high-low)*(base-35),height=q=>q/max*(bottom-barTop),w=Math.min(44,540/n);
 const ticks=(a,b,lo,hi,k,format=amount)=>Array.from({length:k+1},(_,i)=>`<path d="M${start} ${a+(b-a)*i/k} H${end}" stroke="#e5ebe8"/><text class="tick" x="83" y="${a+4+(b-a)*i/k}" text-anchor="end">${format(hi-(hi-lo)*i/k)}</text>`).join('');
 const attrs=(r,i)=>`data-point="${i}" role="button" aria-label="${short(r.d)}　·　단가 ${won(price(r))}/${u}　·　매입량 ${amount(r.v)}${/^\d/.test(du)?' × ':''}${du}" `;
 const gap=Math.ceil(n/10);
 return `<section id="trend"><div class=tools><h2>${['매입단가와 매입량 추이','매입단가 추이','매입량 추이'][chartMode]}</h2><div class=chartMode>${['함께 보기','단가','매입량'].map((label,i)=>`<button aria-pressed="${chartMode===i}" data-mode="${i}">${label}</button>`).join('')}</div></div>
 <div class=plotKey>${line?`<span style="color:#236745">━ 매입일 평균단가</span><span style="color:#9a682c">┄ 기간 가중평균 ${won(mean)}/${u}</span>`:''}${bars?`<span style="color:#26786e">▮ 매입량 · ${du}</span>`:''}</div>
 <div class=scroll><svg class="chart pricePlot" style="min-width:${Math.max(590,n*15)}px" viewBox="0 0 960 ${bottom+44}" role=group aria-label="매입일별 추이">
 ${line?`<text class="metricLabel" x="12" y="18">원/${u}</text>${ticks(35,base,low,high,intervals,n=>Math.round(n).toLocaleString('ko-KR'))}<path d="M96 ${y(mean)}H928" stroke="#b5854c" stroke-width="2" stroke-dasharray="7 6"/><polyline points="${values.map((v,i)=>x(i)+','+y(v)).join(' ')}" fill="none" stroke="#216a49" stroke-width="2.6"/>`:''}
 ${bars?`<text class="metricLabel" x="12" y="${barTop-14}">${du}</text>${ticks(barTop,bottom,0,max,max%2===0?2:1)}`:''}
 ${data.map((r,i)=>`<path class=guideLine data-point="${i}" d="M${x(i)} 32 V${bottom}"/>
 ${bars?`<rect class=vol x="${x(i)-w/2}" y="${bottom-height(r.v)}" width="${w}" height="${height(r.v)}" rx="3" tabindex="${line?-1:0}" ${attrs(r,i)}/>`:''}
 ${line?`<circle cx="${x(i)}" cy="${y(price(r))}" r="${n>40?3:5}" fill="white" stroke="#246747" stroke-width="2" tabindex="0" ${attrs(r,i)}/>`:''}
 ${i===n-1||(i%gap===0&&i<=n-1-gap)?`<text x="${x(i)}" y="${bottom+27}" text-anchor="middle">${short(r.d)}</text>`:''}`).join('')}</svg></div><output id=readout aria-live="polite"></output></section>`
}
function readPoint(dot){
 document.querySelectorAll('[data-point]').forEach(el=>el.classList.toggle('picked',el.dataset.point===dot.dataset.point));
 $('#readout').textContent=dot.getAttribute('aria-label')
}
 let chartMode=0;
 function draw(){
   box.innerHTML=graph(data);
   box.querySelectorAll('[data-mode]').forEach(b=>b.onclick=()=>{chartMode=+b.dataset.mode;draw()});
   box.querySelectorAll('[role=button][data-point]').forEach(el=>{
     for(const t of ['pointerenter','focus','click'])el.addEventListener(t,()=>readPoint(el));
   });
 }
 draw();
});
