'use strict';
(() => {
  const panel = document.getElementById('dashboard-chart');
  if (!panel) return;
  const data = JSON.parse(panel.dataset.chart), single = panel.dataset.single === '1';
  const svg = document.getElementById('purchase-chart'), detail = document.getElementById('chart-detail');
  const title = document.getElementById('chart-title'), unit = panel.dataset.unit;
  let metric = single ? 'avg' : 'amount', grain = 'day';
  const labels = {avg:'평균단가',qty:'매입량',amount:single?'매입금액':'총매입금액'};
  const grainLabels = {day:'일별',week:'주별',month:'월별'};
  const ns = 'http://www.w3.org/2000/svg';
  const el = (tag, attrs={}, text='') => {
    const n = document.createElementNS(ns,tag);
    for (const [k,v] of Object.entries(attrs)) n.setAttribute(k,String(v));
    if (text) n.textContent = text;
    svg.append(n);return n;
  };
  const num = (v, digits=0) => new Intl.NumberFormat('ko-KR',{maximumFractionDigits:digits}).format(v);
  const axisLabel = v => num(v, metric==='qty'?8:0)+(metric==='qty'?'':'원');
  const periodLabel = d => grain==='week'?`${d} 주 (월요일 시작)`:grain==='month'?d.slice(0,7):d;
  const shortDate = d => grain==='month'?d.slice(0,7):d.slice(5);
  function render() {
    svg.replaceChildren();
    title.textContent = `${grainLabels[grain]} ${labels[metric]} 추이`;
    svg.setAttribute('aria-label',title.textContent);
    panel.querySelectorAll('[data-metric]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.metric===metric)));
    panel.querySelectorAll('[data-grain]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.grain===grain)));
    const rows=data[grain], points=rows.filter(r=>r[metric]!==null && Number.isFinite(Number(r[metric])));
    detail.textContent='마우스를 올리거나 키보드로 그래프 항목을 선택하면 정확한 값을 확인할 수 있습니다.';
    if(!points.length){el('text',{x:460,y:150,'text-anchor':'middle',fill:'#607568','font-size':16},'해당 기간 매입기록 없음');detail.textContent='';return;}
    const average = metric==='avg' && panel.dataset.average!=='' ? Number(panel.dataset.average) : null;
    let low=0,high=0;
    for(const r of points){const v=Number(r[metric]);low=Math.min(low,v);high=Math.max(high,v);}
    if(average!==null){low=Math.min(low,average);high=Math.max(high,average);}
    const rawStep=(high-low)/4 || 1, scale=10**Math.floor(Math.log10(rawStep));
    let step=([1,2,2.5,5,10].find(n=>n*scale>=rawStep)||10)*scale;
    if(metric!=='qty') step=Math.max(1,Math.ceil(step));
    low=Math.floor(low/step)*step;high=Math.max(low+step,Math.ceil(high/step)*step);
    const L=118,R=894,T=28,B=250,W=R-L,H=B-T;
    const y=v=>B-(v-low)/(high-low)*H;
    // Keep true date spacing. Month/weekly bucket dates are their calendar starts.
    const millis=d=>Date.parse(d+'T00:00:00Z');
    const first=millis(rows[0].day),last=millis(rows[rows.length-1].day);
    const span=last-first, padding=span?Math.max(1,Math.min(24,W/(rows.length*2))):0;
    const x=d=>span?L+padding+(millis(d)-first)/span*(W-2*padding):(L+R)/2;
    for(let i=0;i<=Math.round((high-low)/step);i++) {
      const v=low+i*step, yy=y(v);
      el('line',{x1:L,x2:R,y1:yy,y2:yy,stroke:'#e0e8e2'});
      el('text',{x:L-9,y:yy+4,'text-anchor':'end',fill:'#607568','font-size':12},axisLabel(v));
    }
    if(average!==null){el('line',{id:'period-average',x1:L,x2:R,y1:y(average),y2:y(average),stroke:'#a66d27','stroke-width':1.5,'stroke-dasharray':'6 5'});el('text',{x:R,y:Math.max(16,y(average)-7),'text-anchor':'end',fill:'#95601d','font-size':12},'기간 평균 '+panel.dataset.averageLabel);}
    if(metric==='avg'){
      let path='',prev=false;
      for(const r of rows){if(r.avg===null){prev=false;continue;}path+=(prev?' L ':' M ')+x(r.day)+' '+y(Number(r.avg));prev=true;}
      el('path',{d:path,fill:'none',stroke:'#377caa','stroke-width':2,'stroke-linejoin':'round'});
    }
    const barW=Math.max(1,Math.min(42,W/Math.max(1,rows.length)*.64,span?(W-2*padding)*(grain==='month'?28:grain==='week'?7:1)*86400000/span*.7:42));
    const color=metric==='qty'?'#3b986c':'#377caa';
    for(const r of points){
      const xx=x(r.day),yy=y(Number(r[metric]));
      const text=`${periodLabel(r.day)} · ${labels[metric]} ${r[metric+'_label']}${metric==='qty'&&unit?' '+unit:''}`;
      const attrs={class:'chart-mark',fill:color,tabindex:0,'aria-label':text,'data-day':r.day,'data-value':r[metric]};
      const node=metric==='avg'?el('circle',{...attrs,cx:xx,cy:yy,r:4}):el('rect',{...attrs,x:xx-barW/2,y:Math.min(yy,y(0)),width:barW,height:Math.max(1,Math.abs(y(0)-yy)),rx:2});
      const tip=document.createElementNS(ns,'title');tip.textContent=text;node.append(tip);
      const show=()=>{detail.textContent=text;};node.addEventListener('pointerenter',show);node.addEventListener('focus',show);node.addEventListener('click',show);
    }
    const ticks=Math.min(8,rows.length),indices=new Set();
    for(let i=0;i<ticks;i++)indices.add(ticks===1?0:Math.round(i*(rows.length-1)/(ticks-1)));
    // Avoid colliding labels when sparse observations are clustered together.
    let prevX=-Infinity;
    for(const i of indices){const xx=x(rows[i].day);if(xx-prevX<65)continue;el('text',{x:xx,y:B+22,'text-anchor':'middle',fill:'#607568','font-size':12},shortDate(rows[i].day));prevX=xx;}
    if(grain!=='month')el('text',{x:R,y:292,'text-anchor':'end',fill:'#607568','font-size':11},first===last?rows[0].day:`${rows[0].day} ~ ${rows[rows.length-1].day}`);
  }
  panel.querySelectorAll('[data-metric]').forEach(b=>b.addEventListener('click',()=>{metric=b.dataset.metric;render();}));
  panel.querySelectorAll('[data-grain]').forEach(b=>b.addEventListener('click',()=>{grain=b.dataset.grain;render();}));
  render();
})();
