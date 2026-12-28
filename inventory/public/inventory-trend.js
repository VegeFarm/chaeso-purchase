(function(){
'use strict';
const escape=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
function quantityLimit(v){
 const base=10**Math.floor(Math.log10(v)),step=Math.max(.01,base*(v/base<=3?.5:1));
 return Number((Math.ceil(v/step)*step).toFixed(2));
}
const amount=n=>n.toLocaleString('ko-KR',{maximumFractionDigits:2});
const won=n=>Math.round(n).toLocaleString('ko-KR')+'원';
const price=r=>r.a/r.q, short=d=>d.slice(5).replace('-','.'), avg=a=>a.reduce((v,r)=>v+r.a,0)/a.reduce((v,r)=>v+r.q,0);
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
function graph(rows,chartMode,u,du){
 const priced=rows.filter(r=>r.q>0);
 const data=chartMode===1?priced:rows;

 const line=chartMode!==2,bars=chartMode!==1,n=data.length;
 const mean=avg(priced),values=priced.map(price),{low,high,intervals}=priceAxis(values.length?values:[0]),max=quantityLimit(Math.max(...data.map(r=>r.v))||1);
 const start=96,end=928,base=201,barTop=line?256:33,bottom=bars?(line?357:224):base;
 const x=i=>start+(i+.5)*(end-start)/n,y=v=>base-(v-low)/(high-low)*(base-35),height=q=>q/max*(bottom-barTop),w=Math.min(44,540/n);
 const ticks=(a,b,lo,hi,k,format=amount)=>Array.from({length:k+1},(_,i)=>`<path d="M${start} ${a+(b-a)*i/k} H${end}" stroke="#e5ebe8"/><text class="tick" x="83" y="${a+4+(b-a)*i/k}" text-anchor="end">${format(hi-(hi-lo)*i/k)}</text>`).join('');
 const attrs=(r,i)=>`data-point="${i}" role="button" aria-label="${short(r.d)}　·　${r.q>0?'단가 '+won(price(r))+'/'+u:r.unknown?'단가 미확인':'매입 없음'}　·　주문량 ${r.v===null?'미확인':amount(r.v)+(/^\d/.test(du)?' × ':'')+du}" `;
 const gap=Math.ceil(n/10);
 return `<section id="trend" class="panel"><div class=tools><h2>${['매입단가와 주문량 추이','매입단가 추이','주문량 추이'][chartMode]}</h2><div class=chartMode>${['함께 보기','단가','주문량'].map((label,i)=>`<button aria-pressed="${chartMode===i}" data-mode="${i}">${label}</button>`).join('')}</div></div>
 <div class=plotKey>${line?`<span style="color:#236745">━ 매입일 평균단가</span><span style="color:#9a682c">┄ 기간 가중평균 ${priced.length?won(mean)+'/'+u:'—'}</span>`:''}${bars?`<span style="color:#26786e">▮ 주문량 · ${du}</span>`:''}</div>
 <div class=scroll><svg class="chart pricePlot" style="min-width:${Math.max(590,n*15)}px" viewBox="0 0 960 ${bottom+44}" role=group aria-label="날짜별 추이">
 ${line&&priced.length?`<text class="metricLabel" x="12" y="18">원/${u}</text>${ticks(35,base,low,high,intervals,n=>Math.round(n).toLocaleString('ko-KR'))}<path d="M96 ${y(mean)}H928" stroke="#b5854c" stroke-width="2" stroke-dasharray="7 6"/><polyline points="${data.flatMap((r,i)=>r.q>0?[x(i)+','+y(price(r))]:[]).join(' ')}" fill="none" stroke="#216a49" stroke-width="2.6"/>`:line?'<text x="480" y="115" text-anchor="middle">기간 내 확인된 매입단가가 없습니다.</text>':'' }
 ${bars?`<text class="metricLabel" x="12" y="${barTop-14}">${du}</text>${ticks(barTop,bottom,0,max,max%2===0?2:1)}`:''}
 ${data.map((r,i)=>`<path class=guideLine data-point="${i}" d="M${x(i)} 32 V${bottom}"/>
 ${bars&&r.v!==null?`<rect class=vol x="${x(i)-w/2}" y="${bottom-height(r.v)}" width="${w}" height="${height(r.v)}" rx="3" aria-hidden="true" data-point="${i}"/>`:''}
 ${line&&r.q>0?`<circle cx="${x(i)}" cy="${y(price(r))}" r="${n>40?3:5}" fill="white" stroke="#246747" stroke-width="2" aria-hidden="true" data-point="${i}"/>`:''}
 <rect class="hit" x="${x(i)-(end-start)/n/2}" y="30" width="${(end-start)/n}" height="${bottom-27}" fill="transparent" tabindex="0" ${attrs(r,i)}/>
 ${i===n-1||(i%gap===0&&i<=n-1-gap)?`<text x="${x(i)}" y="${bottom+27}" text-anchor="middle">${short(r.d)}</text>`:''}`).join('')}</svg></div><output id=readout aria-live="polite"></output></section>`
}

function render(input){
 const {startDate,endDate,unit,priceUnit,series,daily}=input;
 const orders=new Map(series.map(r=>[r.date,r])), purchases=new Map(daily.map(r=>[r.date,r]));
 const rows=[];
 for(let t=Date.parse(startDate);t<=Date.parse(endDate);t+=86400000){
  const d=new Date(t).toISOString().slice(0,10),p=purchases.get(d),o=orders.get(d);
  const valid=p&&p.quantity>0&&Number.isFinite(p.price);
  rows.push({d,q:valid?p.quantity:0,a:valid?p.amount:0,unknown:!!p&&!valid,v:o?.orderStatus==='confirmed'?o.orderQty:null});
 }
 const model={rows,u:escape(priceUnit),du:escape(unit)};
 return '<div class="inventory-trend" data-chart="'+escape(JSON.stringify(model))+'">'+graph(rows,0,model.u,model.du)+'</div>'
}
function mount(container){
 const box=container.querySelector('.inventory-trend');if(!box)return;
 const {rows,u,du}=JSON.parse(box.dataset.chart);
 function wire(){
  for(const btn of box.querySelectorAll('[data-mode]'))btn.onclick=()=>{
   box.innerHTML=graph(rows,+btn.dataset.mode,u,du);wire();box.querySelector('[aria-pressed=true]').focus({preventScroll:true})
  };
  const hits=[...box.querySelectorAll('.hit')],out=box.querySelector('output');
  function select(hit){
   box.querySelectorAll('[data-point]').forEach(el=>el.classList.toggle('picked',!!hit&&el.dataset.point===hit.dataset.point));
   out.textContent=hit?.getAttribute('aria-label')||'';
  }
  hits.forEach((hit,i)=>{
   for(const event of ['pointerenter','focus','click'])hit.addEventListener(event,()=>select(hit));
   hit.onkeydown=e=>{
    if(e.key==='Escape')select(null);
    if(['Enter',' '].includes(e.key)){e.preventDefault();select(hit)}
    if(['ArrowRight','ArrowLeft'].includes(e.key)){e.preventDefault();hits[i+(e.key==='ArrowRight'?1:-1)]?.focus()}
   }
  });
  const scroll=box.querySelector('.scroll');scroll.scrollLeft=scroll.scrollWidth;
 }
 wire()
}
window.InventoryTrend={render,mount};
})();
