const embeddedInventory=typeof location!=='undefined'&&String(location.pathname||'').startsWith('/inventory/frame/');
const inventoryApiRoot=embeddedInventory?'/inventory/api/':'/api/';
const paths={sprout:'<path d="M12 21v-9M12 15C3 15 3 6 3 6s9-1 9 9Zm0-5c0-7 9-7 9-7s1 9-9 9"/>',grid:'<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',clipboard:'<path d="M8 5H5v16h14V5h-3"/><rect x="8" y="3" width="8" height="4" rx="1"/><path d="m8 13 2 2 5-5M8 18h7"/>',leaf:'<path d="M20 3s-9-1-14 4c-4 4-2 10 3 11 6 2 11-3 11-15ZM4 21 16 9"/>',basket:'<path d="M3 9h18l-2 12H5L3 9ZM7 9l5-7 5 7M9 13v4m6-4v4"/>',wallet:'<rect x="3" y="5" width="18" height="15" rx="2"/><path d="M3 9V5l14-3v3M16 11h5v6h-5z"/>',link:'<path d="m10 14 4-4m-7 5-2 2a4 4 0 0 0 6 6l3-3a4 4 0 0 0 0-6m3-5 2-2a4 4 0 0 0-6-6L10 4a4 4 0 0 0 0 6" transform="translate(0 -1)"/>',info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v1"/>',menu:'<path d="M4 6h16M4 12h16M4 18h16"/>',x:'<path d="m6 6 12 12M6 18 18 6"/>',search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l4 2"/>',alert:'<path d="m12 3 10 18H2L12 3ZM12 9v5m0 3v1"/>',box:'<path d="m12 2 9 5v10l-9 5-9-5V7l9-5ZM3 7l9 5 9-5m-9 5v10M7 4.8l10 5.5"/>',check:'<path d="m5 12 4 4L19 6"/>',download:'<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',upload:'<path d="M12 16V3m-5 5 5-5 5 5M4 16v5h16v-5"/>',refresh:'<path d="M20 7v5h-5M4 17v-5h5M6 6a8 8 0 0 1 13 3M5 15a8 8 0 0 0 13 3"/>',plus:'<path d="M12 4v16M4 12h16"/>',calendar:'<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18M7 14h3m4 0h3m-10 4h3"/>',list:'<path d="M8 5h13M8 12h13M8 19h13M3 5h1M3 12h1M3 19h1"/>',scale:'<path d="M12 3v17M6 21h12M4 7h16M5 7 2 14h6L5 7Zm14 0-3 7h6l-3-7Z"/>',file:'<path d="M14 2H5v20h14V7l-5-5ZM14 2v6h5M8 12h8m-8 4h8"/>',save:'<path d="M4 3h13l4 4v14H3V3h1ZM7 3v6h9V3M7 21v-8h10v8"/>'};
const ic=n=>`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${paths[n]||paths.box}</svg>`;
function hydrate(){document.querySelectorAll('[data-icon]').forEach(e=>{e.innerHTML=ic(e.dataset.icon);e.removeAttribute('data-icon')})}
const fmt=(n,d=2)=>Number(n).toLocaleString('ko-KR',{maximumFractionDigits:d});
const won=n=>Math.round(n).toLocaleString('ko-KR');
const safe=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

function createInventory(data, server=false){
const {items,purchaseRecords,receiptLinks,journal,materials,dates}=data;
const INITIAL_DATE=data.date;
const state={view:'overview',query:'',searchOpen:false,searchShowAll:true,searchIndex:-1,searchComposing:false,suppressSearchFocus:false,pricePeriod:30,priceStart:'',priceEnd:'',priceOffset:0,priceSize:10,folds:{},flowExpanded:{},selected:4,detailTab:'lots',draft:{},pendingCounts:null,orders:{},adjustments:[],linked:{},date:INITIAL_DATE,dayOpenings:{},rolloverHistory:[],closedDates:new Set(),pendingRollover:null,adjustmentSeq:0,receiptUpdates:[],stockFilter:'all'};
const names={overview:'오늘 현황',detail:'품목별 흐름',mapping:'품목·단위 연결'};
const pById=id=>items.find(p=>p.id===Number(id))||items[0];
const linked=p=>state.linked[p.id]??p.linked;
const waves=p=>state.orders[p.id]||p.waves;
const ordered=p=>sumQuantity(waves(p));
const expected=p=>sumQuantity([opening(p),incoming(p)]);
const onhand=p=>expected(p);
const stockHand=p=>sumQuantity([onhand(p),sourceAdjustment(p,'count')]);
// Compare quantities at eight decimal places before applying the five-box threshold.
const COUNT_SCALE=100000000n;
function countFixed(value){const n=Number(value);if(!Number.isFinite(n))throw new Error('수량 확인 필요');const text=n.toFixed(8);if(/[eE]/.test(text))return BigInt(n)*COUNT_SCALE;const negative=text.startsWith('-'),parts=text.replace(/^-/, '').split('.'),amount=BigInt(parts[0])*COUNT_SCALE+BigInt(parts[1]||'0');return negative?-amount:amount}
const countNumber=value=>Number(String(value)+'e-8');
const sumQuantity=values=>countNumber(values.reduce((sum,value)=>sum+countFixed(value),0n));
const difference=(a,b)=>countNumber(countFixed(a)-countFixed(b));
const signedBox=value=>(value>0?'+':'')+fmt(value,10);
const boxBasis=p=>`1박스 = ${fmt(p.boxFactor)}${p.unit}`;
function countChange(p,value){const beforeFixed=countFixed(stockHand(p)),actualFixed=countFixed(value),factorFixed=countFixed(p.boxFactor),deltaFixed=actualFixed-beforeFixed;return {id:p.id,before:countNumber(beforeFixed),actual:countNumber(actualFixed),delta:countNumber(deltaFixed),boxDelta:factorFixed>0n?Number(deltaFixed)/Number(factorFixed):null,boxFactor:p.boxFactor,large:factorFixed>0n&&(deltaFixed<0n?-deltaFixed:deltaFixed)>=5n*factorFixed,changed:actualFixed!==beforeFixed}}
const seoulTime=iso=>new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(new Date(iso));
const remaining=p=>difference(stockHand(p),ordered(p));
const stockValue=p=>netPosition(p).knownValue;
const rm=p=>'RM'+String(p.id).padStart(6,'0');
const qty=(n,p)=>`${fmt(n)} <span class="cell-note">${p.unit}</span>`;

Object.assign(state,{date:data.date,orders:data.orders,adjustments:data.adjustments,dayOpenings:{[data.date]:data.openings},rolloverHistory:dates,selected:items[0]?.id||0});
const currentRecords=purchaseRecords.filter(r=>r.day===data.date);
const priceIndex=new Map();
for(const row of purchaseRecords){
 if(!priceIndex.has(row.raw_material_id))priceIndex.set(row.raw_material_id,[]);
 priceIndex.get(row.raw_material_id).push(row)
}
function effectivePurchaseRecords(source=null,selectedDay=state.date){source=source||currentRecords;const seenLines=new Set(),seenRecords=new Set(),rows=[];for(let i=source.length-1;i>=0;i--){const row=source[i];if(row.line_id==null||row.record_id==null||row.slip_id==null||row.raw_material_id==null)continue;const line=String(row.line_id),record=String(row.record_id);if(seenLines.has(line)||seenRecords.has(record))continue;seenLines.add(line);seenRecords.add(record);if(row.day!==selectedDay||row.status!=='입력완료'||row.cancelled||row.deleted||row.active===false||row.legacy||row.compensation||row.quantity==null||row.amount==null||String(row.amount).trim()===''||!Number.isFinite(Number(row.quantity))||Number(row.quantity)<=0||!Number.isFinite(Number(row.amount))||Number(row.amount)<=0)continue;const quantity=countNumber(countFixed(row.quantity));if(quantity<=0)continue;rows.push({...row,quantity,amount:Number(row.amount),price:Number(row.amount)/quantity})}return rows.sort((a,b)=>a.day.localeCompare(b.day)||Number(a.line_id)-Number(b.line_id)||Number(a.record_id)-Number(b.record_id))}
function receiptProduct(row){return items.find(p=>receiptLinks[p.id]?.raw_material_id===row.raw_material_id)}
function receiptConversion(p,row){const link=receiptLinks[p.id];if(!link||link.raw_material_id!==row.raw_material_id||priceUnitKey(link.record_unit)!==priceUnitKey(row.unit)||link.stock_unit!==p.unit||!Number.isFinite(link.factor)||link.factor<=0)return null;const divisor=link.divisor?countFixed(link.divisor):null;const fixed=divisor?(countFixed(row.quantity)*COUNT_SCALE+divisor/2n)/divisor:(countFixed(row.quantity)*countFixed(link.factor)+COUNT_SCALE/2n)/COUNT_SCALE;const quantity=countNumber(fixed);return quantity>0?{stock_quantity:quantity,stock_unit:p.unit,stock_price:row.amount>0||row.freeConfirmed?row.amount/quantity:null,factor:link.factor,divisor:link.divisor}:null}
function receiptRows(p=null){return effectivePurchaseRecords().flatMap(row=>{const product=receiptProduct(row);if(!product||!linked(product)||(p&&product.id!==p.id))return [];const conversion=receiptConversion(product,row);return conversion?[{...row,...conversion,product_id:product.id}]:[]})}
function receiptIncoming(p){return sumQuantity(receiptRows(p).map(row=>row.stock_quantity))}
function incoming(p){return sumQuantity([receiptIncoming(p),sourceAdjustment(p,'incoming')])}
function adjustmentEvents(p){return state.adjustments.filter(row=>!row.undone&&row.id===p.id&&(row.inventoryDate||INITIAL_DATE)===state.date).slice().reverse()}
const EDIT_FIELDS=['opening','incoming','wave0','wave1','wave2'];
const FIELD_LABELS={opening:'재고',incoming:'입고',wave0:'1차',wave1:'2차',wave2:'3차',remaining:'남은수량'};
function draftFor(p){const row=state.draft[p.id];return row&&typeof row==='object'?row:{}}
function adjustmentKind(event){return event.kind||'count'}
function adjustmentDelta(event){return event.delta??difference(event.actual,event.before)}
function sourceAdjustment(p,kind){return sumQuantity(adjustmentEvents(p).filter(event=>adjustmentKind(event)===kind).map(adjustmentDelta))}
function rowPreview(p,withoutRemaining=false){
  const draft=draftFor(p),before={opening:opening(p),incoming:incoming(p),waves:[...waves(p)],hand:onhand(p),physicalHand:stockHand(p),ordered:ordered(p)},values={},errors=[];
  for(const field of EDIT_FIELDS){const fallback=field.startsWith('wave')?before.waves[Number(field.slice(4))]:before[field],raw=draft[field];if(raw===undefined||String(raw).trim()===''){values[field]=fallback;continue}const number=Number(raw);if(!Number.isFinite(number)||number<0){values[field]=fallback;errors.push({field,message:FIELD_LABELS[field]+'에는 0 이상의 수량을 입력해 주세요.'})}else values[field]=countNumber(countFixed(number))}
  const nextWaves=[values.wave0,values.wave1,values.wave2],nextOrdered=sumQuantity(nextWaves),openingDelta=difference(values.opening,before.opening),incomingDelta=difference(values.incoming,before.incoming),baseHand=sumQuantity([before.hand,openingDelta,incomingDelta]),basePhysicalHand=sumQuantity([before.physicalHand,openingDelta,incomingDelta]),baseRemaining=difference(basePhysicalHand,nextOrdered);
  let countDelta=0;if(!withoutRemaining&&draft.remainingRaw!==undefined&&String(draft.remainingRaw).trim()!==''){if(!Number.isFinite(Number(draft.remainingRaw))||!Number.isFinite(draft.remainingDelta)){errors.push({field:'remaining',message:'남은수량을 계산할 수 없습니다. 다른 수량을 확인한 뒤 다시 입력해 주세요.'})}else countDelta=draft.remainingDelta}
  const hand=baseHand,physicalHand=sumQuantity([basePhysicalHand,countDelta]),left=difference(physicalHand,nextOrdered);if(!withoutRemaining&&physicalHand<0)errors.push({field:'remaining',message:'주문 반영 전의 실제 재고가 0보다 작아질 수 없습니다. 남은수량을 확인해 주세요.'});
  const waveChanged=nextWaves.some((value,index)=>countFixed(value)!==countFixed(before.waves[index])),changed=openingDelta!==0||incomingDelta!==0||countDelta!==0||waveChanged;
  return {p,before,opening:values.opening,incoming:values.incoming,waves:nextWaves,ordered:nextOrdered,baseHand,basePhysicalHand,baseRemaining,hand,physicalHand,remaining:left,openingDelta,incomingDelta,countDelta,waveChanged,changed,errors,valid:errors.length===0};
}
function setDraftCell(p,field,raw){if(![...EDIT_FIELDS,'remaining'].includes(field))return;const draft=state.draft[p.id]||(state.draft[p.id]={});if(field==='remaining'){if(String(raw).trim()===''){delete draft.remainingRaw;delete draft.remainingDelta;delete draft.remainingPending}else{draft.remainingRaw=raw;delete draft.remainingDelta;const basis=rowPreview(p,true);if(Number.isFinite(Number(raw))&&!basis.errors.length){draft.remainingDelta=difference(Number(raw),basis.baseRemaining);draft.remainingPending=false}else draft.remainingPending=true}}else{draft[field]=raw;const basis=rowPreview(p,true);if(!basis.errors.length&&draft.remainingRaw!==undefined&&String(draft.remainingRaw).trim()!==''&&Number.isFinite(Number(draft.remainingRaw))){if(draft.remainingPending||!Number.isFinite(draft.remainingDelta)){draft.remainingDelta=difference(Number(draft.remainingRaw),basis.baseRemaining);draft.remainingPending=false}else draft.remainingRaw=String(sumQuantity([basis.baseRemaining,draft.remainingDelta]))}}}
function inputCellValue(p,field,preview=rowPreview(p)){const draft=draftFor(p);if(field==='remaining')return draft.remainingRaw!==undefined?draft.remainingRaw:preview.remaining;if(Object.hasOwn(draft,field))return draft[field];return field.startsWith('wave')?preview.waves[Number(field.slice(4))]:preview[field]}
function cellChanged(p,field,preview=rowPreview(p)){if(field==='remaining')return preview.countDelta!==0||preview.errors.some(error=>error.field===field);if(field==='opening')return preview.openingDelta!==0||preview.errors.some(error=>error.field===field);if(field==='incoming')return preview.incomingDelta!==0||preview.errors.some(error=>error.field===field);const index=Number(field.slice(4));return countFixed(preview.waves[index])!==countFixed(preview.before.waves[index])||preview.errors.some(error=>error.field===field)}
function draftChangeCount(){return items.filter(p=>{const row=rowPreview(p);return row.valid&&row.changed}).length}
function hasDirtyDraft(){return items.some(p=>{const row=rowPreview(p);return row.changed||row.errors.length>0})}
function fieldAdjustmentLabel(p,preview=rowPreview(p)){const adjustment=sumQuantity([sourceAdjustment(p,'count'),preview.countDelta]);return adjustment===0?'':'수량 조정 '+(adjustment>0?'+':'')+fmt(adjustment,8)}
function manualThreshold(p,preview){const components=[preview.openingDelta,preview.incomingDelta,preview.countDelta],total=sumQuantity(components),factor=countFixed(p.boxFactor),large=factor>0n&&[total,...components].some(value=>{const fixed=countFixed(value);return (fixed<0n?-fixed:fixed)>=5n*factor});return {large,total,boxDelta:factor>0n?Number(countFixed(total))/Number(factor):null,components:components.map((delta,index)=>({field:['opening','incoming','remaining'][index],delta,boxDelta:factor>0n?Number(countFixed(delta))/Number(factor):null})).filter(row=>row.delta!==0)}}
function editEvents(p,preview,prefix='draft'){const sourceLotIds=lots(p).map(lot=>lot.id),events=[];for(const [kind,delta,before,actual] of [['opening',preview.openingDelta,preview.before.opening,preview.opening],['incoming',preview.incomingDelta,preview.before.incoming,preview.incoming],['count',preview.countDelta,preview.basePhysicalHand,preview.physicalHand]]){if(delta===0)continue;events.push({id:p.id,kind,delta,before,actual,eventId:prefix+'-'+p.id+'-'+kind,sourceLotIds:[...sourceLotIds],priceSnapshot:delta>0?latestPurchaseCost(p):null,inventoryDate:state.date,stockDate:state.date,adjustmentDate:state.date,boxFactor:p.boxFactor,boxDelta:p.boxFactor>0?delta/p.boxFactor:null,fieldBefore:kind==='count'?preview.baseRemaining:before,fieldAfter:kind==='count'?preview.remaining:actual})}if(preview.waveChanged)events.push({id:p.id,kind:'orders',delta:0,before:preview.before.ordered,actual:preview.ordered,beforeWaves:[...preview.before.waves],waves:[...preview.waves],eventId:prefix+'-'+p.id+'-orders',inventoryDate:state.date,boxFactor:p.boxFactor,boxDelta:0});return events}
function prepareEdits(){const changes=[],errors=[];for(const p of items){const preview=rowPreview(p);if(preview.errors.length){errors.push({id:p.id,...preview.errors[0],message:p.name+' · '+preview.errors[0].message});continue}if(!preview.changed)continue;const events=editEvents(p,preview),position=positionFrom(p,lots(p),[...adjustmentEvents(p),...events],preview.physicalHand);if(position.sourceIssue){const issue=position.poolIssues.find(row=>row.kind==='opening'||row.kind==='incoming');errors.push({id:p.id,field:issue?.kind||'remaining',message:issue?p.name+' · '+(issue.kind==='opening'?'기초재고':'입고')+'에서 조정 가능한 수량을 넘었습니다. 현재 잔량을 고치려면 남은수량 칸을 사용하세요.':p.name+' · 입고·실사 기록의 수량을 확인해 주세요.'});continue}const threshold=manualThreshold(p,preview);changes.push({id:p.id,preview,events,...threshold,before:difference(preview.before.physicalHand,preview.before.ordered),actual:preview.remaining,boxFactor:p.boxFactor})}return {changes,errors}}
function countSnapshot(rows){return JSON.stringify({date:state.date,rows:rows.map(row=>({id:row.id,before:row.preview.before,opening:row.preview.opening,incoming:row.preview.incoming,waves:row.preview.waves,countDelta:row.preview.countDelta,hand:row.preview.hand,physicalHand:row.preview.physicalHand,events:row.events}))})}
function showEditError(error){toast(error.message);const input=document.querySelector(`[data-cell="${error.id}"][data-field="${error.field}"]`);if(input){input.setAttribute('aria-invalid','true');input.focus()}}
function saveCount(){const result=prepareEdits();if(result.errors.length){showEditError(result.errors[0]);return}if(!result.changes.length){state.draft={};state.pendingCounts=null;render();toast('변경된 수량이 없습니다.');return}state.pendingCounts=countSnapshot(result.changes);const large=result.changes.filter(row=>row.large);if(!large.length){commitCount(false);return}modal('5박스 이상 재고 조정을 확인해 주세요.',`<p>주문수량 변경은 제외하고, 재고·입고·실사 조정의 합계 또는 개별 차이가 5박스 이상인 품목입니다.</p><div class="table-wrap"><table><thead><tr><th>품목 / 변경 내역</th><th class="right">수정 전 남은수량</th><th class="right">수정 후 남은수량</th><th class="right">재고 조정 (박스)</th></tr></thead><tbody>${large.map(row=>{const p=pById(row.id);return `<tr><td><b>${p.name}</b><div class="cell-note">${row.components.map(change=>FIELD_LABELS[change.field]+' '+signedBox(change.boxDelta)+'박스').join(' · ')}</div><div class="cell-note">${boxBasis(p)}</div></td><td class="right">${qty(row.before,p)}</td><td class="right">${qty(row.actual,p)}</td><td class="right"><b>${signedBox(row.boxDelta)}</b></td></tr>`}).join('')}</tbody></table></div><p class="small" style="margin-top:14px;margin-bottom:0">사유 입력 없이 한 번 확인합니다. 품목별 박스 환산 기준을 적용합니다.</p>`,btn('다시 수정','close-modal')+btn('입력한 수량으로 저장','confirm-count','save','primary'))}

function commitCount(confirmed=false){
 if(confirmed&&!state.pendingCounts)return;
 const check=prepareEdits();
 if(check.errors.length||countSnapshot(check.changes)!==state.pendingCounts)return toast('수정 내용을 다시 확인하세요.');
 write('edit',{draft:state.draft,confirmed})
}
function positionFrom(p,sources,events,expectedQty){const openingIds=new Set(openingLots(p).map(row=>row.id)),seen=new Set(),poolIssues=[];let rows=[],unavailable=0;const addSources=ids=>{for(const source of sources)if(!seen.has(source.id)&&(!ids||ids.includes(source.id))){rows.push({...source,stockPool:openingIds.has(source.id)?'opening':'incoming'});seen.add(source.id)}};events.forEach((event,index)=>{if(adjustmentKind(event)==='orders')return;addSources(event.sourceLotIds||null);const kind=adjustmentKind(event),delta=countFixed(event.poolDelta??adjustmentDelta(event));if(delta<0n){const scoped=event.poolOnly||kind==='opening'||kind==='incoming',selected=scoped?rows.filter(row=>row.stockPool===kind):rows,consumed=fifoAllocate(selected,countNumber(-delta));if(scoped){const byId=new Map(consumed.lots.map(row=>[row.id,row]));rows=rows.map(row=>byId.get(row.id)||row)}else rows=consumed.lots;if(consumed.shortage>0){unavailable=sumQuantity([unavailable,consumed.shortage]);poolIssues.push({kind,shortage:consumed.shortage})}}else if(delta>0n)rows.push({...unknownLot(p,countNumber(delta),index,event),stockPool:kind==='opening'||kind==='incoming'?kind:'count'})});addSources(null);const result=fifoAllocate(rows,0),sourceIssue=unavailable>0||expectedQty<0||countFixed(result.quantity)!==countFixed(expectedQty);return {...result,sourceIssue,unavailable,poolIssues,average:sourceIssue?null:result.average,value:sourceIssue?null:result.value}}
// Reset only lots still present in each selected pool, including after physical counts.
function resetChanges(fields){
 const changes=[];
 const both=fields.includes('opening')&&fields.includes('incoming');
 for(const p of items){
  const pos=stockPosition(p);
  if(pos.sourceIssue)throw new Error('재고 조정 내역 확인 필요');
  const events=[],ids=lots(p).map(r=>r.id);
  let countOffset=0;
  for(const kind of ['opening','incoming']){
   if(!fields.includes(kind))continue;
   const before=kind==='opening'?opening(p):incoming(p);
   const actual=sumQuantity(pos.lots.filter(x=>x.stockPool===kind).map(x=>x.qty));
   if(!before&&!actual)continue;
   events.push({id:p.id,kind,delta:-before,poolDelta:-actual,sourceLotIds:ids,fieldBefore:before,fieldAfter:0,inventoryDate:state.date});
   countOffset=sumQuantity([countOffset,before,-actual]);
  }
  const extra=both?sumQuantity(pos.lots.filter(x=>x.stockPool==='count').map(x=>x.qty)):0;
  if(countOffset||extra)events.push({id:p.id,kind:'count',delta:sumQuantity([countOffset,-extra]),poolOnly:true,poolDelta:-extra,sourceLotIds:ids,fieldBefore:stockHand(p),fieldAfter:both?0:fields.includes('opening')?incoming(p):opening(p),inventoryDate:state.date});
  const prev=waves(p),next=prev.map((n,i)=>fields.includes('wave'+i)?0:n);
  const waveChanged=prev.some((n,i)=>n!==next[i]);
  if(waveChanged)events.push({id:p.id,kind:'orders',waves:next,beforeWaves:[...prev],inventoryDate:state.date});
  if(events.length)changes.push({preview:{p,waves:next,waveChanged},id:p.id,events});
 }
 return changes;
}
function stockPosition(p){return positionFrom(p,lots(p),adjustmentEvents(p),stockHand(p))}
function eventLabel(event){const kind=adjustmentKind(event);return kind==='opening'?'재고':kind==='incoming'?'입고':kind==='orders'?'1·2·3차':'남은수량 실사'}
function eventValue(event,after=false){if(adjustmentKind(event)==='orders')return (after?event.waves:event.beforeWaves).map(value=>fmt(value,8)).join(' / ');return fmt(after?(event.fieldAfter??event.actual):(event.fieldBefore??event.before),8)}

function searchKey(value){return String(value??'').normalize('NFC').toLowerCase().replace(/\s+/g,'')}
function initials(value){const leads='ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';return [...String(value)].map(char=>{const code=char.charCodeAt(0)-0xac00;return code>=0&&code<11172?leads[Math.floor(code/588)]:char}).join('')}
function productMatches(p,query){const q=searchKey(query);if(!q)return true;const text=searchKey(p.name+p.excel+rm(p));return text.includes(q)||/^[ㄱ-ㅎ]+$/.test(q)&&initials(text).includes(q)}
function filtered(arr=items){return arr.filter(p=>productMatches(p,state.query))}
function visibleStockItems(){let rows=filtered(sortedItems());if(state.stockFilter==='short')rows=rows.filter(p=>remaining(p)<0);if(state.stockFilter==='old')rows=rows.filter(p=>agedStockQuantity(p)>0);return rows}
// Round only the inactive control. The draft and ledger keep exact quantities.
function stockDisplay(value){
  if(value==null||value==='')return '';
  return Number(value).toLocaleString('en-US',{useGrouping:false,maximumFractionDigits:2});
}
function stockCell(p,field,preview){const invalid=preview.errors.some(error=>error.field===field),changed=cellChanged(p,field,preview);return `<input id="stock-${field}-${p.id}" class="qty-input cell-input ${changed?'changed':''}" type="number" ${field==='remaining'?'':'min="0"'} step="any" inputmode="decimal" data-cell="${p.id}" data-field="${field}" value="${safe(stockDisplay(inputCellValue(p,field,preview)))}" aria-invalid="${invalid}" aria-label="${p.name} ${FIELD_LABELS[field]} ${p.unit}" ${field==='remaining'&&fieldAdjustmentLabel(p,preview)?`aria-description="${safe(fieldAdjustmentLabel(p,preview))}"`: ''}>`}
function stockRowsHtml(){return visibleStockItems().map(p=>{const preview=rowPreview(p),agedQty=agedStockQuantity(p),adjust=fieldAdjustmentLabel(p,preview);return `<tr data-stock-row="${p.id}" class="${preview.remaining<0?'stock-negative':''}"><td class="stock-product"><div class="stock-product-label">${productCell(p)}<span class="aged-stock-slot" data-aged-stock="${p.id}" ${agedQty>0?'':'hidden'}>${agedStockBadge(p,agedQty)}</span>${!linked(p)?'<span class="tag blue">연결 필요</span>':''}</div></td><td class="right">${stockCell(p,'opening',preview)}</td><td class="right">${stockCell(p,'incoming',preview)}</td><td class="right hold-column auto-total"><b data-hand="${p.id}">${fmt(preview.hand,2)}</b></td>${[0,1,2].map(index=>`<td class="right">${stockCell(p,'wave'+index,preview)}</td>`).join('')}<td class="right orders-column auto-total"><b data-order-total="${p.id}">${fmt(preview.ordered,2)}</b></td><td class="right ${stockTone(preview.remaining)}" data-rem="${p.id}">${stockCell(p,'remaining',preview)}</td></tr>`}).join('')||'<tr><td colspan="9" class="empty">검색된 품목이 없습니다.</td></tr>'}
function updateDraftStatus(){const count=draftChangeCount(),dirty=hasDirtyDraft(),label=document.getElementById('draft-count'),note=document.getElementById('aged-save-note');if(label)label.textContent=count?'변경 '+count+'개':'변경 없음';if(note)note.hidden=!dirty}
function updateStockRow(p,active=null){const preview=rowPreview(p);document.querySelectorAll(`[data-cell="${p.id}"]`).forEach(input=>{if(input!==active)input.value=stockDisplay(inputCellValue(p,input.dataset.field,preview));if(input.dataset.field==='remaining')input.setAttribute('aria-description',fieldAdjustmentLabel(p,preview));input.classList.toggle('changed',cellChanged(p,input.dataset.field,preview));input.setAttribute('aria-invalid',String(preview.errors.some(error=>error.field===input.dataset.field)))});document.querySelectorAll(`[data-hand="${p.id}"]`).forEach(cell=>cell.textContent=fmt(preview.hand,2));document.querySelectorAll(`[data-order-total="${p.id}"]`).forEach(cell=>cell.textContent=fmt(preview.ordered,2));document.querySelectorAll(`[data-rem="${p.id}"]`).forEach(cell=>{cell.classList.remove('remain-negative','remain-low','remain-normal','remain-high');const tone=stockTone(preview.remaining);if(tone)cell.classList.add(tone)});document.querySelectorAll(`[data-stock-row="${p.id}"]`).forEach(row=>row.classList.toggle('stock-negative',preview.remaining<0));document.querySelectorAll(`[data-adjustment="${p.id}"]`).forEach(note=>{const label=fieldAdjustmentLabel(p,preview);note.textContent=label;note.hidden=!label});document.querySelectorAll(`[data-aged-stock="${p.id}"]`).forEach(slot=>{slot.innerHTML=agedStockBadge(p);slot.hidden=agedStockQuantity(p)<=0});updateDraftStatus()}
function refreshStockRows(){const txt=document.getElementById('short-txt');if(txt)txt.hidden=state.stockFilter!=='short';const body=document.getElementById('stock-body');if(body)body.innerHTML=stockRowsHtml();updateDraftStatus();document.querySelectorAll('[data-stock-filter]').forEach(button=>{const selected=button.dataset.stockFilter===state.stockFilter;button.classList.toggle('active',selected);button.setAttribute('aria-pressed',String(selected))})}
function searchCandidates(){return sortedItems().filter(p=>state.searchShowAll||productMatches(p,state.query))}
function updateSearchDropdown(){const input=document.getElementById('stock-search'),panel=document.getElementById('stock-search-panel'),list=document.getElementById('stock-search-options');if(!input||!panel||!list)return;const candidates=searchCandidates();if(state.searchIndex>=candidates.length)state.searchIndex=candidates.length-1;panel.hidden=!state.searchOpen;input.setAttribute('aria-expanded',String(state.searchOpen));list.innerHTML=candidates.map((p,index)=>`<button type="button" role="option" id="stock-option-${p.id}" class="search-option ${index===state.searchIndex?'active':''}" aria-selected="${index===state.searchIndex}" data-search-product="${p.id}" tabindex="-1">${safe(p.name)}</button>`).join('')||'<div class="search-empty">일치하는 품목이 없습니다.</div>';const active=candidates[state.searchIndex];if(state.searchOpen&&active)input.setAttribute('aria-activedescendant','stock-option-'+active.id);else input.removeAttribute('aria-activedescendant');const clear=document.getElementById('stock-search-clear');if(clear)clear.hidden=!state.query}
function openSearch(){state.searchOpen=true;state.searchShowAll=true;state.searchIndex=-1;updateSearchDropdown()}
function closeSearch(){state.searchOpen=false;state.searchIndex=-1;updateSearchDropdown()}
function applySearch(value){state.query=value;state.searchOpen=true;state.searchShowAll=false;state.searchIndex=-1;refreshStockRows();updateSearchDropdown()}
function focusSearch(){const input=document.getElementById('stock-search');if(input){state.suppressSearchFocus=true;input.focus({preventScroll:true});state.suppressSearchFocus=false}}
function selectSearchProduct(id){const p=pById(id);state.query=p.name;state.stockFilter='all';state.searchOpen=false;state.searchIndex=-1;const input=document.getElementById('stock-search');if(input)input.value=p.name;refreshStockRows();updateSearchDropdown();focusSearch()}
function clearSearch(all=false){state.query='';if(all)state.stockFilter='all';const input=document.getElementById('stock-search');if(input)input.value='';state.searchOpen=!all;state.searchShowAll=true;state.searchIndex=-1;refreshStockRows();updateSearchDropdown();focusSearch()}
function setStockFilter(filter){state.stockFilter=['all','short','old'].includes(filter)?filter:'all';state.query='';state.searchOpen=false;state.searchIndex=-1;if(state.view!=='overview')go('overview');else{const input=document.getElementById('stock-search');if(input)input.value='';refreshStockRows();updateSearchDropdown()}}
function handleSearchKey(event){if(event.isComposing||event.keyCode===229||state.searchComposing)return;if(!['ArrowDown','ArrowUp','Enter','Escape'].includes(event.key))return;if(event.key==='Escape'){event.preventDefault();closeSearch();return}if(event.key==='Enter'){if(state.searchOpen){const candidate=searchCandidates()[state.searchIndex];if(candidate){event.preventDefault();selectSearchProduct(candidate.id)}}return}event.preventDefault();if(!state.searchOpen){state.searchOpen=true;state.searchShowAll=!state.query;state.searchIndex=-1}const candidates=searchCandidates();if(!candidates.length){updateSearchDropdown();return}state.searchIndex=event.key==='ArrowDown'?(state.searchIndex+1)%candidates.length:(state.searchIndex<=0?candidates.length-1:state.searchIndex-1);updateSearchDropdown();document.getElementById('stock-option-'+candidates[state.searchIndex].id)?.scrollIntoView({block:'nearest'})}

function sortedItems(){return items.slice().sort((a,b)=>a.name.localeCompare(b.name,'ko-KR'))}
function stockTone(value){return !Number.isFinite(value)?'':value<0?'remain-negative':value<=10?'remain-low':value<=30?'remain-normal':'remain-high'}
function shortage(){return items.filter(p=>remaining(p)<0)}

function productCell(p){return `<button class="product-link" data-product="${p.id}">${p.name}</button>`}
function btn(text,action,icon='',cls=''){return `<button type="button" class="btn ${cls}" data-action="${action}">${icon?ic(icon):''}${text}</button>`}
function stat(label,value,unit,sub,icon,cls='',action=''){return `<${action?'button':'div'} class="stat ${cls} ${action?'interactive':''}" ${action?`data-action="${action}"`:''}><div class="stat-label">${label}${ic(icon)}</div><div class="stat-value">${value}${unit?`<small>${unit}</small>`:''}</div><div class="stat-sub">${sub}</div></${action?'button':'div'}>`}
function header(title,subtitle,actions='',eyebrow=''){return `<section class="page-head"><div><h1>${title}</h1>${subtitle?`<p>${subtitle}</p>`:''}</div><div class="actions">${actions}</div></section>`}
function footer(){return ''}
function fold(title,content,key,cls=''){return `<details class="help-fold ${cls}" data-fold="${key}" ${state.folds[key]?'open':''}><summary>${title}</summary><div class="fold-body">${content}</div></details>`}

const byId=id=>document.getElementById(id);
let serial=data.serial;
function unresolved(){return effectivePurchaseRecords().filter(r=>{const p=receiptProduct(r);return !!p&&(!linked(p)||!receiptConversion(p,r))})}
function exceptionBar(){return unresolved().length?'<div class="v-alert"><span><b>입고 확인 필요</b>　'+unresolved().map(r=>(receiptProduct(r)?.name||'미등록')+' '+fmt(r.quantity)+r.unit).join(', ')+' · 연결 후 마감할 수 있습니다.</span>'+btn('전표 확인','missing','','small')+'</div>':''}
function showMissing(){modal('입고 전표를 먼저 연결해 주세요',unresolved().map(r=>'<div class="v-entry"><b>'+safe(receiptProduct(r)?.name||'미등록')+' '+fmt(r.quantity)+r.unit+'</b> · '+safe(r.slip_number)+' · '+won(r.amount)+'원</div>').join('')+'<p>미반영 수량이 있어 마감을 보류했습니다. 연결 후 재고를 다시 확인해 주세요.</p>',btn('닫기','close-modal')+btn('품목·단위 설정','mapping-from-modal','','primary'))}
function shortageText(){
 return sortedItems().filter(p=>remaining(p)<0).map(p=>p.name+' - '+(-remaining(p)).toLocaleString('en-US',{maximumFractionDigits:2,useGrouping:false})).join('\n');
}
function picklist(){
 if(hasDirtyDraft())return toast('먼저 수정 저장하세요.');
 const txt=shortageText();
 if(!txt)return toast('부족 상품이 없습니다.');
 modal('부족상품 · '+txt.split('\n').length+'품목','<textarea id="picktext" style="width:100%;min-height:260px;line-height:1.75;padding:14px" aria-label="부족 상품 목록" spellcheck="false">'+safe(txt)+'</textarea><p class="small muted">여기서 수정한 내용은 복사할 때만 사용합니다. 재고 수량은 바뀌지 않습니다.</p>',btn('닫기','close-modal')+btn('목록 복사','copylist','','primary'));
}
async function copyShortage(){
 const field=byId('picktext');field.focus();field.select();
 try{await navigator.clipboard.writeText(field.value);toast('목록을 복사했습니다.')}
 catch{field.focus();field.select();toast(document.execCommand?.('copy')?'목록을 복사했습니다.':'Ctrl+C 또는 ⌘C로 복사하세요.')}
}
function addBatch(data){
 const b={id:++serial,date:state.date,time:seoulTime(new Date().toISOString()),...data};
 journal.unshift(b);return b
}
function recordManual(changes){
 let lines=[],physical=[];
 for(const row of changes){
  const p=row.preview.p;
  for(const e of row.events){
   if(e.kind==='orders'){e.waves.forEach((n,w)=>{if(n!==e.beforeWaves[w])lines.push({id:p.id,w,from:e.beforeWaves[w],to:n})})}
   else{physical.push(p.id);lines.push({id:p.id,w:-1,label:{count:'남은수량',opening:'재고',incoming:'입고'}[e.kind],from:e.fieldBefore,to:e.fieldAfter})}
  }
 }
 return addBatch({title:'직접 수정',lines,physical})
}
function locked(b){
 if(b.undone)return '취소 완료';
 if(b.date!==state.date)return '마감 완료';
 for(const c of journal.filter(c=>!c.undone&&c.id>b.id&&c.date===b.date)){
  if(b.w!==undefined&&c.w===b.w&&!c.add)return '후속 대체 등록';
  for(const x of b.lines)for(const y of c.lines){
   if(x.id!==y.id)continue;
   if(x.w<0&&y.w<0||x.w>=0&&y.w<0)return '후속 실사 확인';
   if(x.w>=0&&x.w===y.w&&!c.add)return '후속 차수 변경';
  }
 }
 return ''
}
function undoBatch(b){
 if(!b||locked(b)||hasDirtyDraft())return false;
 for(const x of b.lines)if(x.w>=0){
  const v=[...waves(pById(x.id))];
  v[x.w]=difference(v[x.w],difference(x.to,x.from));state.orders[x.id]=v;
 }
 for(const e of state.adjustments)if(e.batchId===b.id)e.undone=true;
 b.undone=true;b.cancelTime=seoulTime(new Date().toISOString());return true
}
function logView(){
 modal('되돌리기 · '+dateLabel(state.date), '<p class="v-help">한 번에 저장한 단위로 취소합니다. 같은 수량을 다시 입력하면 새 조정으로 기록됩니다.</p>'+ (journal.filter(b=>b.date===state.date).sort((a,b)=>b.id-a.id).map(b=>{
 const reason=locked(b);
 return '<div class="v-entry"><div class="v-row"><strong>#'+b.id+'　'+b.title+'</strong>'+(reason?'<span class="tag">'+reason+'</span>':btn('되돌리기','undo-'+b.id,'','small'))+'</div><div class="cell-note">작업일 '+dateLabel(b.date)+' · '+b.time+(b.cancelTime?' · 취소 '+b.cancelTime:'')+'</div><details><summary>'+new Set(b.lines.map(x=>x.id)).size+'품목 · 변경 내역</summary>'+(b.ignored?.length?'<p>제외 · '+safe(b.ignored.join(', '))+'</p>':'')+b.lines.map(x=>{const p=pById(x.id);return '<div class="v-row"><span>'+p.name+' · '+(x.label||x.w+1+'차')+'</span><b>'+fmt(x.from,8)+' → '+fmt(x.to,8)+p.unit+'</b></div>'}).join('')+'</details></div>'
 }).join('')||'<div class="empty">저장한 수정이나 차수 등록이 없습니다.</div>'),btn('닫기','close-modal'))
}
function overview(){const pending=draftChangeCount(),dirty=hasDirtyDraft();return '<div class="stock-workspace overview-workspace">'+header('오늘 현황',`기준일 ${dateLabel(state.date)}`,btn('새로고침','refresh')+btn('되돌리기','journal','clock')+btn('수량 초기화','reset-columns'))+`<div class="summary-strip" aria-label="재고 알림"><button class="summary-item shortage-summary" data-action="open-shortage"><span>주문 부족</span><strong>${shortage().length}<small>품목</small></strong></button><button class="summary-item" data-action="open-aged"><span>3일 이상 재고</span><strong>${agedStockItems().length}<small>품목</small></strong></button></div>${exceptionBar()}<div class="toolbar"><div class="search-combobox" id="stock-search-control"><div class="searchbox">${ic('search')}<input id="stock-search" type="text" placeholder="품목 검색 · 전체 목록" value="${safe(state.query)}" autocomplete="off" spellcheck="false" role="combobox" aria-label="재고 품목 검색" aria-autocomplete="list" aria-expanded="false" aria-controls="stock-search-options"><button type="button" class="search-clear" id="stock-search-clear" data-action="search-clear" aria-label="검색 지우기" ${state.query?'':'hidden'}>${ic('x')}</button></div><div class="search-menu" id="stock-search-panel" hidden><button type="button" class="search-all" data-action="search-all">전체 품목 보기</button><div id="stock-search-options" role="listbox" aria-label="품목 선택"></div></div></div><div class="table-extra"><button id="short-txt" class="btn small" data-action="short-txt" ${state.stockFilter==='short'?'':'hidden'}>부족상품 보기</button></div><div class="stock-filters" role="group" aria-label="재고표 필터">${[['all','전체'],['short','부족'],['old','3일 이상']].map(([value,label])=>`<button type="button" class="stock-filter ${state.stockFilter===value?'active':''}" data-stock-filter="${value}" aria-pressed="${state.stockFilter===value}">${label}</button>`).join('')}</div></div><section class="panel stock-panel"><div class="stock-sheet-scroll" role="region" aria-label="재고표 · 가로로 이동해 전체 열 보기" tabindex="0"><table class="stock-sheet"><colgroup><col class="sheet-col-product"><col class="sheet-col-base"><col class="sheet-col-incoming"><col class="sheet-col-hold"><col class="sheet-col-wave"><col class="sheet-col-wave"><col class="sheet-col-wave"><col class="sheet-col-orders"><col class="sheet-col-remaining"></colgroup><thead><tr><th scope="col">품목</th><th scope="col" class="right">재고</th><th scope="col" class="right">입고</th><th scope="col" class="right hold-column auto-total">보유수량</th><th scope="col" class="right">1차</th><th scope="col" class="right">2차</th><th scope="col" class="right">3차</th><th scope="col" class="right orders-column auto-total">주문수량</th><th scope="col" class="right">남은수량</th></tr></thead><tbody id="stock-body">${stockRowsHtml()}</tbody></table></div><div class="count-bar"><div class="stock-save-status"><strong id="draft-count">${pending?'변경 '+pending+'개':'변경 없음'}</strong><span>${data.autoEnabled?'한국 자정 자동 마감 · 수정한 수량은 자정 전에 저장하세요.':'박스 규격 등록 품목만 5박스 이상 조정 확인'}</span><span id="aged-save-note" class="aged-save-note" ${dirty?'':'hidden'}>요약·3일 알림은 저장 후 반영</span></div><div class="actions">${btn('재고수정','open-count-editor','','small')}${btn('수정 저장','save-count','save','primary')}${btn('확정','rollover','','finish')}</div></div></section>${fold('계산·입력 도움말','<p>재고·입고·1·2·3차·남은수량은 셀에서 수정합니다. 보유수량은 재고 + 입고, 주문수량은 1·2·3차 합계입니다. 남은수량 수정은 보유수량을 바꾸지 않습니다.</p><p>재고·입고 수정은 원본과 별도 조정으로 기록합니다. 남은수량을 직접 입력하면 그 순간의 실사 차이를 보존하고, 이후 주문 변경은 그 차이에 추가로 반영합니다. 빈칸은 그 칸의 수정 취소, 0은 실제 수량 0입니다.</p><p>FIFO는 오래된 입고부터 차감합니다. 증가 조정분은 저장 당시 최근 매입일 평균단가를 적용하며 추정원가로 표시합니다. 늘어난 수량은 수정한 날짜에 배치합니다. 원본 입고일과 매입전표는 바꾸지 않으며, 가격이 없으면 원가는 미확인입니다.</p><p>3일 이상 알림은 주문 반영 후 남은 입고분만 계산하며, 수량 수정으로 추가한 분량은 수정일을 기준으로 합니다. 마감·이월은 남은 LOT의 입고일·단가를 유지하고, 새날의 차수는 0으로 시작합니다. 확정된 수량은 품목별 흐름에서 확인하세요.</p>','stock-help')}</div>`}
function receiptPriceNote(row,linked){
  if(!linked||!Number.isFinite(row.receiptPrice)||!row.receiptUnit)return '';
  return '<div class="cell-note">매입단가 '+won(row.receiptPrice)+'원/'+safe(row.receiptUnit)+'</div>';
}
function lotDayTable(p,position){const valued=linked(p)&&!position.sourceIssue;if(!position.groups.length)return '<div class="empty">남은 재고 없음</div>';return `<div class="table-wrap"><table><thead><tr><th>입고일</th><th class="right">남은수량</th><th class="right">평균단가 (원/${safe(p.unit)})</th><th class="right">재고금액</th></tr></thead><tbody>${position.groups.map(group=>`<tr><td><b>${group.date}</b>${group.quantity===0?'<div class="cell-note">남은 수량 없음</div>':''}${group.unknownQty>0?'<div class="cell-note">원가 미확인분 포함</div>':''}</td><td class="right"><b>${qty(group.quantity,p)}</b></td><td class="right">${valued&&group.average!==null?won(group.average):'—'}${group.estimatedQty>0?'<div class="cell-note cost-estimate">추정원가 포함</div>':''}</td><td class="right">${valued&&group.value!==null?won(group.value)+'원':'—'}</td></tr><tr class="lot-expanded"><td colspan="4"><details><summary>입고 내역 ${group.lots.length}건 보기</summary><table class="lot-originals"><thead><tr><th>입고 내역 / 등록 순서</th><th class="right">남은수량</th><th class="right">적용 원가</th><th class="right">재고금액</th></tr></thead><tbody>${group.lots.map(row=>`<tr><td>${safe(row.slip)}${receiptPriceNote(row,linked(p))}${row.carried?'<span class="tag">이월</span>':''}${row.receivedAt?`<div class="cell-note">등록 순서 ${row.seq}</div>`:''}${row.priceSnapshot?`<div class="cell-note">가격 기준 ${dateLabel(row.priceSnapshot.priceDate)}</div>`:''}</td><td class="right">${qty(row.qty,p)}</td><td class="right">${linked(p)&&Number.isFinite(row.price)?won(row.price)+'원/'+safe(p.unit):'미확인'}${row.estimated?'<div class="cell-note cost-estimate">최근 단가 적용</div>':''}</td><td class="right">${valued&&Number.isFinite(row.price)?won(row.qty*row.price)+'원':'미확인'}</td></tr>`).join('')}</tbody></table></details></td></tr>`).join('')}</tbody></table></div>`}
function changesPanel(p){return `<section class="panel"><div class="panel-head"><h2>수정 이력</h2></div><div class="table-wrap"><table><thead><tr><th>저장 시각 (한국시간)</th><th>항목</th><th class="right">수정 전</th><th class="right">수정 후</th><th>확인</th></tr></thead><tbody>${state.adjustments.filter(event=>event.id===p.id).map(event=>`<tr><td>${safe(seoulTime(event.savedAt))}</td><td>${eventLabel(event)}${event.priceSnapshot?`<div class="cell-note cost-estimate">최근 단가 ${won(event.priceSnapshot.stockPrice)}원/${safe(event.priceSnapshot.stockUnit)} · ${dateLabel(event.priceSnapshot.priceDate)}</div>`:''}</td><td class="right">${eventValue(event)}</td><td class="right">${eventValue(event,true)}</td><td><span class="tag ${event.largeConfirmed?'orange':'green'}">${event.undone?'취소됨':event.largeConfirmed?'5박스 이상 확인':'바로 저장'}</span></td></tr>`).join('')||'<tr><td colspan="5" class="empty">저장된 수정 이력이 없습니다.</td></tr>'}</tbody></table></div><div class="panel-foot">수량 단위 ${safe(p.unit)} · 한국시간 자동 기록</div></section>`}

function dayAfter(day,offset=1){const date=new Date(day+'T00:00:00Z');date.setUTCDate(date.getUTCDate()+offset);return date.toISOString().slice(0,10)}
function dateLabel(day){return day.replaceAll('-','.')}
function deepCopy(value){return JSON.parse(JSON.stringify(value))}
function openingLots(p){return (state.dayOpenings[state.date]?.[p.id]||[]).map(r=>({...r}))}
function sourceOpening(p){return sumQuantity(openingLots(p).map(row=>row.qty))}
function opening(p){return sumQuantity([sourceOpening(p),sourceAdjustment(p,'opening')])}
// Historical closes are immutable. If several old receipts from one date
// were carried at separate prices, pool only their remaining book value.
// Never apply today's purchase prices to a prior day's balance.
function costedOpenings(p){
  const rows=openingLots(p);
  if(rows.length<2)return rows;
  const days=new Map();
  for(const row of rows){
    const day=lotDate(row);
    if(!day||row.sourceType!=='receipt'||row.estimated||row.unknown||
       !(row.qty>0)||!Number.isFinite(row.price)||row.price<0)continue;
    if(!days.has(day))days.set(day,[]);
    days.get(day).push(row);
  }
  for(const group of days.values()){
    if(group.every(row=>row.price===group[0].price))continue;
    const price=lotTotals(group).average;
    for(const row of group){
      if(row.receiptPrice==null){row.receiptPrice=row.price;row.receiptUnit=p.unit}
      row.price=price;
    }
  }
  return rows;
}
function lots(p){
  // receiptRows(p) contains only this item's valid receipts on the current
  // work date. Compute the cost before adjustments and orders. Retain line
  // IDs for corrections and the actual record price in its original unit.
  const rows=costedOpenings(p), receipts=receiptRows(p);
  if(!receipts.length)return rows;
  const quantity=sumQuantity(receipts.map(row=>row.stock_quantity));
  const amount=sumQuantity(receipts.map(row=>row.amount));
  const price=amount/quantity;
  for(const row of receipts){
    rows.push({
      id:'receipt-'+row.line_id,date:row.day.slice(5).replace('-','.'),receivedAt:row.day,
      seq:Number(row.line_id),slip:row.slip_number,qty:row.stock_quantity,price,
      receiptPrice:row.price,receiptUnit:row.unit,sourceLineId:row.line_id,
      sourceRecordId:row.record_id,sourceSlipId:row.slip_id,sourceType:'receipt'
    });
  }
  return rows;
}

function lotTotals(rows){
  let qtyFixed=0n,knownFixed=0n,unknownFixed=0n,unknownDateFixed=0n,estimatedFixed=0n,estimatedValue=0;
  // Sum fixed-point quantities sharing one cost before multiplying. Changing
  // the receipt order must not change the rounded won value or unit price.
  const buckets=new Map();
  for(const row of rows){
    const q=countFixed(row.qty);
    qtyFixed+=q;
    if(!lotDate(row))unknownDateFixed+=q;
    if(Number.isFinite(row.price)&&row.price>=0){
      knownFixed+=q;
      if(q)buckets.set(row.price,(buckets.get(row.price)||0n)+q);
      if(row.estimated){estimatedFixed+=q;estimatedValue+=countNumber(q)*row.price}
    }else unknownFixed+=q;
  }
  let knownValue=0;
  for(const [cost,q] of buckets)knownValue+=countNumber(q)*cost;
  const quantity=countNumber(qtyFixed),unknownQty=countNumber(unknownFixed);
  const average=qtyFixed>0n&&unknownFixed===0n
    ?(buckets.size===1?buckets.keys().next().value:knownValue/quantity):null;
  return {quantity,knownQty:countNumber(knownFixed),unknownQty,unknownDateQty:countNumber(unknownDateFixed),
    estimatedQty:countNumber(estimatedFixed),estimatedValue,knownValue,value:unknownFixed===0n?knownValue:null,average};
}
function lotDate(row){return row.stockDate||row.receivedAt||null}
function fifoAllocate(source,quantity=0){
  if(!Number.isFinite(Number(quantity))||Number(quantity)<0)throw new Error('출고 수량은 0 이상의 숫자여야 합니다.');let need=countFixed(quantity);const requested=need;
  const orderedLots=source.map((row,index)=>{if(!Number.isFinite(Number(row.qty))||Number(row.qty)<0)throw new Error('입고 수량 확인 필요');return {...row,seq:row.seq??index,sourceIndex:index,originalQty:row.originalQty??row.qty,beforeQty:row.qty}}).sort((a,b)=>{const ad=lotDate(a),bd=lotDate(b);if(ad&&bd)return ad.localeCompare(bd)||a.seq-b.seq||a.sourceIndex-b.sourceIndex;if(ad)return -1;if(bd)return 1;return a.seq-b.seq||a.sourceIndex-b.sourceIndex});
  const remainingLots=orderedLots.map(row=>{const available=countFixed(row.qty),take=need<available?need:available;need-=take;return {...row,qty:countNumber(available-take),usedQty:countNumber(take)}}),totals=lotTotals(remainingLots),groupMap=new Map();
  for(const row of remainingLots){const stockDate=lotDate(row),key=stockDate||'unknown';if(!groupMap.has(key))groupMap.set(key,{stockDate,receivedAt:row.receivedAt||null,date:stockDate?stockDate.slice(5).replace('-','.'):'날짜 미확인',lots:[]});groupMap.get(key).lots.push(row)}
  const groups=[...groupMap.values()].map(group=>({...group,...lotTotals(group.lots)}));return {lots:remainingLots,groups,...totals,requested:countNumber(requested),used:countNumber(requested-need),shortage:countNumber(need)};
}
function unknownLot(p,quantity,index,event={}){const snapshot=event.priceSnapshot||null,estimated=!!(snapshot&&Number.isFinite(snapshot.stockPrice)&&snapshot.stockPrice>=0),stockDate=event.stockDate||event.inventoryDate||INITIAL_DATE;return {id:'adjustment-'+p.id+'-'+(event.eventId||(stockDate+'-'+index)),date:stockDate.slice(5).replace('-','.'),receivedAt:null,stockDate,adjustmentDate:event.adjustmentDate||stockDate,seq:1000000000000+index,slip:'수량 수정으로 추가',qty:quantity,price:estimated?snapshot.stockPrice:null,unknown:!estimated,unknownDate:false,estimated,priceSnapshot:snapshot?deepCopy(snapshot):null,sourceType:'adjustment',sourceEventId:event.eventId||null,adjustmentKind:adjustmentKind(event)}}
// Orders allocate once against physical stock; display holding remains opening + incoming.
function netPosition(p){const base=stockPosition(p),result=fifoAllocate(base.lots,ordered(p));return {...result,groups:result.groups.map(group=>({...group,usedQuantity:sumQuantity(group.lots.map(row=>row.usedQty||0))})),sourceIssue:base.sourceIssue,unavailable:base.unavailable,average:base.sourceIssue?null:result.average,value:base.sourceIssue?null:result.value}}
const averageCost=p=>netPosition(p).average;
const canValue=p=>{const position=netPosition(p);return linked(p)&&position.unknownQty===0&&!position.sourceIssue};
const allocationPending=p=>{const position=netPosition(p);return position.unknownQty>0||position.sourceIssue};

function lotAge(row){const day=lotDate(row);return day?Math.floor((Date.parse(state.date+'T00:00:00Z')-Date.parse(day+'T00:00:00Z'))/86400000):null}
function agedStockQuantity(p){const position=netPosition(p);if(position.sourceIssue||remaining(p)<=0)return 0;return sumQuantity(position.lots.filter(row=>row.qty>0&&lotDate(row)&&lotAge(row)>=3).map(row=>row.qty))}
function agedStockItems(){return items.filter(p=>agedStockQuantity(p)>0)}
function agedStockBadge(p,quantity=agedStockQuantity(p)){if(quantity<=0)return '';const preview=rowPreview(p),pending=preview.changed||preview.errors.length>0,label=pending?'저장 후 반영':'3일 이상 '+fmt(quantity,2)+p.unit;return `<button type="button" class="aged-stock-badge ${pending?'pending':''}" data-product="${p.id}" aria-label="${p.name} ${label} · 입고일별 상세">${label}</button>`}
function firstRemainingDate(p){const position=netPosition(p);return position.sourceIssue?'9999-12-31':lotDate(position.lots.find(row=>row.qty>0&&lotDate(row))||{})||'9999-12-31'}
function inventoryValuation(){let knownValue=0,incomplete=0,valued=0,estimated=0;for(const p of items){const stock=netPosition(p);if(linked(p)){if(stock.sourceIssue){incomplete++;continue}knownValue+=stock.knownValue;if(stock.knownQty>0)valued++;if(stock.unknownQty>0)incomplete++;if(stock.estimatedQty>0)estimated++}else if(stock.quantity>0)incomplete++}return {knownValue,incomplete,valued,estimated}}



function detail(){
  const p=pById(state.selected),position=netPosition(p),valuationNote=!linked(p)?'품목 연결 필요':position.sourceIssue?'전표 변경 영향 확인':position.unknownQty>0?`원가 미확인 ${fmt(position.unknownQty,8)}${p.unit}`:position.estimatedQty>0?'최근 단가 적용분 포함':'';
  const alerts=[position.sourceIssue?'전표 변경 영향으로 수량 확인이 필요합니다.':position.shortage>0?'주문 수량 '+fmt(position.shortage,8)+p.unit+' 부족':'',!linked(p)?'품목 연결 후 원가를 확인할 수 있습니다.':position.unknownQty>0?'원가 미확인 수량이 있어 전체 평균원가는 표시하지 않습니다.':''].filter(Boolean);
  const range=priceRange();
  return `<section class="flow-period"><div id="range">
  <div class="flow-bar"><span class="material-picker" data-material-picker><select id="detail-picker" aria-label="품목 선택">${sortedItems().map(x=>`<option value="${x.id}" ${x.id===p.id?'selected':''}>${safe(x.name)}</option>`).join('')}</select></span></div>
  <div class="flow-tools"><div class="flow-tabs" role="group" aria-label="품목 흐름 조회 기간">${[7,30,90,'custom'].map(n=>`<button type="button" data-price-period="${n}" class="${state.pricePeriod===n?'on':''}" aria-pressed="${state.pricePeriod===n}">${n==='custom'?'직접 선택':'최근 '+n+'일'}</button>`).join('')}</div>${btn('재고 수정','edit-selected','clipboard','primary')}</div>
  ${state.pricePeriod==='custom'?`<div class="flow-ctrl"><input type="date" aria-label="시작일" id="price-start" value="${safe(range.start)}" max="${state.date}"> ~ <input type="date" aria-label="종료일" id="price-end" value="${safe(range.end)}" max="${state.date}"><button data-action="apply-price-dates">조회</button></div>`:''}
  </div></section>`+
  `<div class="stats flow-summary">${stat('남은수량',position.sourceIssue?'—':fmt(remaining(p)),position.sourceIssue?'':p.unit,'입고일별 잔량 보기 ›','box',position.shortage>0?'warn':'','flow-lots')}${stat('남은 재고 평균원가',linked(p)&&position.average!==null?won(position.average):'—',linked(p)&&position.average!==null?`원/${p.unit}`:'',valuationNote,'scale','accent','flow-lots')}</div>${alerts.length?`<div class="flow-alert" role="status">${alerts.join(' ')}</div>`:''}${purchaseHistoryPanel(p,position)}${footer()}`;
}
// Purchase price analysis remains independent of stock corrections.
function priceUnitKey(value){const unit=String(value||'').trim().replace(/\s/g,'').toUpperCase();return ({'박스':'BOX','PACK':'팩','개':'EA'})[unit]||unit}
function priceInfo(p){return {id:p.id,unit:p.unit,linked:linked(p),receiptMapping:receiptLinks[p.id]||null}}
function effectivePriceRecords(source=null,endDate=state.date){
  source=source||[...purchaseRecords,...state.receiptUpdates];const seenRecords=new Set(),seenLines=new Set(),rows=[];
  for(let i=source.length-1;i>=0;i--){const raw=source[i],recordId=raw.record_id??raw.id;if(recordId==null)continue;const recordKey=String(recordId),lineKey=raw.line_id==null?null:String(raw.line_id);if(seenRecords.has(recordKey))continue;seenRecords.add(recordKey);if(lineKey!==null){if(seenLines.has(lineKey))continue;seenLines.add(lineKey)}
    const materialId=raw.raw_material_id??raw.material_id;if(materialId==null||!/^\d{4}-\d{2}-\d{2}$/.test(raw.day||'')||raw.day>endDate||raw.cancelled||raw.legacy||raw.compensation||raw.deleted||raw.active===false||(raw.status!=null&&raw.status!=='입력완료'))continue;
    if(raw.quantity==null||raw.amount==null||String(raw.quantity).trim()===''||String(raw.amount).trim()==='')continue;const quantity=Number(raw.quantity),amount=Number(raw.amount);if(!Number.isFinite(quantity)||quantity<0||!Number.isFinite(amount)||amount<=0)continue;
    rows.push({...raw,record_id:recordId,raw_material_id:materialId,quantity:countNumber(countFixed(quantity)),amount});
  }
  return rows.sort((a,b)=>a.day.localeCompare(b.day)||String(a.record_id).localeCompare(String(b.record_id),undefined,{numeric:true}));
}
function recordDisplayQuantity(row,mapping){const recordUnit=mapping?.record_unit||row.unit||'',displayUnit=mapping?.display_unit||recordUnit,factor=mapping?.display_factor??1;if(!Number.isFinite(Number(factor))||Number(factor)<=0)return {quantity:row.quantity,unit:recordUnit};if(mapping?.display_unit&&row.source_quantity!=null&&Number.isFinite(Number(row.source_quantity))&&priceUnitKey(row.source_unit)===priceUnitKey(displayUnit))return {quantity:Number(row.source_quantity),unit:displayUnit};return {quantity:countNumber(countFixed(row.quantity/Number(factor))),unit:displayUnit}}
function aggregatePriceDays(info,records){const mapping=info.receiptMapping,materialId=mapping?.raw_material_id??info.id,recordUnit=mapping?.record_unit||info.unit||'',groups=new Map();for(const row of records){if(String(row.raw_material_id)!==String(materialId))continue;if(!groups.has(row.day))groups.set(row.day,[]);groups.get(row.day).push(row)}return [...groups].map(([date,sourceRows])=>{const quantity=sumQuantity(sourceRows.map(row=>row.quantity)),amount=sourceRows.reduce((sum,row)=>sum+row.amount,0),displayRows=sourceRows.map(row=>recordDisplayQuantity(row,mapping)),displayUnit=displayRows[0]?.unit||recordUnit,unitValid=sourceRows.every(row=>!!row.unit&&priceUnitKey(row.unit)===priceUnitKey(recordUnit)),displayValid=displayRows.every(row=>priceUnitKey(row.unit)===priceUnitKey(displayUnit)),basisValid=!!(info.linked&&mapping&&unitValid),price=basisValid&&quantity>0?amount/quantity:null;return {date,quantity,amount,displayQuantity:displayValid?sumQuantity(displayRows.map(row=>row.quantity)):quantity,displayUnit:displayValid?displayUnit:recordUnit,recordUnit,basisValid,price,priceStatus:price===null?'unknown':'confirmed',recordIds:sourceRows.map(row=>row.record_id),lineIds:sourceRows.filter(row=>row.line_id!=null).map(row=>row.line_id),slipIds:[...new Set(sourceRows.filter(row=>row.slip_id!=null).map(row=>row.slip_id))],sourceRows,synthetic:false}}).sort((a,b)=>a.date.localeCompare(b.date))}
function dailyPurchasePrice(info,records){const rows=aggregatePriceDays(info,effectivePriceRecords(records));if(!rows.length)return {price:null,priceStatus:'none'};const unit=rows[0].recordUnit,quantity=sumQuantity(rows.map(row=>row.quantity)),amount=rows.reduce((sum,row)=>sum+row.amount,0),valid=rows.every(row=>row.basisValid&&priceUnitKey(row.recordUnit)===priceUnitKey(unit));return {price:valid&&quantity>0?amount/quantity:null,priceStatus:valid&&quantity>0?'confirmed':'unknown'}}
function latestPurchaseCost(p){const mapping=receiptLinks[p.id];if(!linked(p)||!mapping||priceUnitKey(mapping.stock_unit)!==priceUnitKey(p.unit)||!Number.isFinite(mapping.factor)||mapping.factor<=0)return null;const row=purchaseDailyHistory(p).filter(day=>day.quantity>0&&day.price!==null&&Number.isFinite(day.price)&&day.price>=0).at(-1);if(!row)return null;return {method:'latest-purchase-day',basisDate:state.date,priceDate:row.date,recordPrice:row.price,stockPrice:row.price*(mapping.divisor||1/mapping.factor),recordUnit:row.recordUnit,stockUnit:p.unit,factor:mapping.factor,divisor:mapping.divisor,materialId:mapping.raw_material_id,recordQuantity:row.quantity,amount:row.amount,recordIds:[...row.recordIds],lineIds:[...row.lineIds],slipIds:[...row.slipIds],status:'estimated'}}


function purchaseDailyHistory(p){
 const rows=aggregatePriceDays(priceInfo(p),effectivePriceRecords(priceIndex.get(p.id)||[]));
 return rows.map((row,i)=>({...row,delta:row.price!==null&&rows[i-1]?.price?(row.price/rows[i-1].price-1)*100:null}))
}
function trendSeries(p){
 const series=new Map(purchaseDailyHistory(p).map(r=>[r.date,{date:r.date,price:r.price,priceStatus:r.priceStatus,orderQty:null,orderStatus:'unknown'}]));
 for(const record of dates)if(record.totals[p.id]!=null){
  const daily=record.daily?.[p.id];
  const converted=daily?.chartOrder!==undefined;
  const orderQty=converted?daily.chartOrder:record.totals[p.id];
  series.set(record.fromDate,{...series.get(record.fromDate),date:record.fromDate,orderQty,converted,orderStatus:orderQty==null?'unknown':'confirmed'});
 }
 series.set(state.date,{...series.get(state.date),date:state.date,orderQty:ordered(p),orderStatus:'confirmed'});
 return [...series.values()].sort((a,b)=>a.date.localeCompare(b.date))
}
function priceRange(){if(state.pricePeriod==='custom'&&state.priceStart&&state.priceEnd)return {start:state.priceStart,end:state.priceEnd};const days=[7,30,90].includes(Number(state.pricePeriod))?Number(state.pricePeriod):30;return {start:dayAfter(state.date,1-days),end:state.date}}
function priceAggregate(rows,unit){const quantity=sumQuantity(rows.map(row=>row.quantity)),amount=rows.reduce((sum,row)=>sum+row.amount,0),valid=rows.every(row=>(row.synthetic||row.basisValid)&&priceUnitKey(row.recordUnit)===priceUnitKey(unit));return {quantity,amount,price:quantity>0&&valid?amount/quantity:null,count:rows.length}}
function purchasePriceSummary(p,range=priceRange()){const unit=receiptLinks[p.id]?.record_unit||p.unit,history=purchaseDailyHistory(p).filter(row=>row.date<=range.end),daily=history.filter(row=>row.date>=range.start),last=history.at(-1)||null,previous=history.at(-2)||null,windows=Object.fromEntries([7,30].map(days=>[days,priceAggregate(history.filter(row=>row.date>=dayAfter(range.end,1-days)),unit)]));return {unit,history,daily,last,previous,windows,total:priceAggregate(daily,unit)}}
function priceChange(value){if(value===null||!Number.isFinite(value))return '<span class="muted">—</span>';const rounded=Math.round(value*10)/10;if(rounded===0)return '<span class="muted">변동 없음</span>';return `<span class="price-change ${rounded>0?'up':'down'}">${rounded>0?'▲':'▼'} ${fmt(Math.abs(rounded),1)}%</span>`}
function priceCard(label,row,unit,caption){return `<div class="price-card"><span>${label}</span><strong>${row?.price!==null&&Number.isFinite(row?.price)?won(row.price):'—'}${row?.price!==null&&Number.isFinite(row?.price)?`<small>원/${safe(unit)}</small>`:''}</strong><small>${caption}</small></div>`}
function purchaseRecordFold(p){const rows=purchaseRowsFor(p);return fold('전표별 매입 내역',`<section class="panel"><div class="panel-head"><div><h2>기준일 매입 내역</h2><p>${dateLabel(state.date)} · 당일 전표만</p></div><div class="actions"><button class="btn small" data-receipts="${p.id}">전표 내역</button>${btn('CSV 내려받기','export-lots','download','small')}</div></div><div class="table-wrap"><table><thead><tr><th>전표</th><th class="right">최종 기록수량</th><th class="right">단가</th><th class="right">금액</th></tr></thead><tbody>${rows.map(row=>`<tr><td><b>${safe(row.slip_number)}</b><div class="cell-note">${row.day}</div></td><td class="right">${fmt(row.quantity,8)} ${safe(row.unit)}</td><td class="right">${won(row.amount/row.quantity)}원/${safe(row.unit)}</td><td class="right">${won(row.amount)}원</td></tr>`).join('')||'<tr><td colspan="4" class="empty">이 기준일의 매입 전표가 없습니다.</td></tr>'}</tbody></table></div></section>`,'purchase-records-'+p.id)}
function flowDayRows(p,range){
 const purchases=new Map(purchaseDailyHistory(p).map(r=>[r.date,r]));
 const ledger=new Map();
 for(const day of dates){
  const snapshot=day.daily?.[p.id];
  if(snapshot)ledger.set(day.fromDate,snapshot);
 }
 ledger.set(state.date,{opening:opening(p),incoming:incoming(p),onhand:onhand(p),
   ordered:ordered(p),remaining:remaining(p),adjustment:sourceAdjustment(p,'count')});
 return [...new Set([...purchases.keys(),...ledger.keys()])]
  .filter(date=>date>=range.start&&date<=range.end).sort().reverse()
  .map(date=>({date,purchase:purchases.get(date),daily:ledger.get(date)}));
}
function flowDayDetails(p,row){
  const {purchase,daily}=row,money=purchase?won(purchase.amount)+'원':'—';
  const status=!daily?'재고 기록 없음':row.date===state.date?'진행 중':'마감 완료';
  const adjustment=daily?.adjustment?` · 실사 조정 ${fmt(daily.adjustment,8)} ${safe(daily.unit||p.unit)}`:'';
  const receiptRows=purchase?.sourceRows||[];
  const purchaseDetails=receiptRows.length?`<div class="flow-subtitle">매입전표</div><div class="table-wrap"><table class="lot-originals"><thead><tr><th>전표</th><th class="right">기록수량</th><th class="right">단가</th><th class="right">금액</th></tr></thead><tbody>${receiptRows.map(receipt=>`<tr><td>${safe(receipt.slip_number||'매입 기록')}</td><td class="right">${fmt(receipt.quantity,8)} ${safe(receipt.unit||purchase.recordUnit)}</td><td class="right">${receipt.quantity>0?won(receipt.amount/receipt.quantity)+'원':'—'}</td><td class="right">${won(receipt.amount)}원</td></tr>`).join('')}</tbody></table></div>`:'';
  return `<div class="flow-day-details"><div class="flow-day-meta"><span>매입금액 <b>${money}</b></span>${purchase?`<span>직전 매입일 대비 ${priceChange(purchase.delta)}</span>`:''}<span>${status}${adjustment}</span></div>${purchaseDetails}</div>`;
}
function flowTableRows(p,rows){
 const display=value=>Number.isFinite(value)?fmt(value,2):'—';
 return rows.map(row=>{
  const {daily,purchase,date}=row,key=p.id+'-'+date,expanded=!!state.flowExpanded[key];
  return `<tr class="${date===state.date?'flow-current':''}"><td><button type="button" class="flow-date-toggle" data-flow-date="${safe(key)}" aria-controls="flow-day-${safe(key)}" aria-expanded="${expanded}">${dateLabel(date)}${daily?.unit&&daily.unit!==p.unit?" ("+safe(daily.unit)+")":""} <span class="flow-toggle-mark">${expanded?'−':'＋'}</span></button></td>
  ${['opening','incoming','onhand','ordered'].map(k=>`<td class="right">${display(daily?.[k])}</td>`).join('')}
  <td class="right ${daily?.remaining<0?'flow-short':''}"><b>${display(daily?.remaining)}</b></td>
  <td class="right">${Number.isFinite(purchase?.price)?won(purchase.price):'—'}</td></tr>
  <tr id="flow-day-${safe(key)}" class="flow-detail-row" ${expanded?'':'hidden'}><td colspan="7">${flowDayDetails(p,row)}</td></tr>`;
 }).join('');
}
function purchaseHistoryPanel(p,position=netPosition(p)){
  const range=priceRange(),summary=purchasePriceSummary(p,range),historyRows=flowDayRows(p,range),size=[10,20,50,100].includes(state.priceSize)?state.priceSize:10,total=historyRows.length,offset=Math.min(Math.max(0,state.priceOffset||0),Math.max(0,Math.floor((total-1)/size)*size)),rows=historyRows.slice(offset,offset+size);
  const series=trendSeries(p);
  const note=series.some(r=>r.converted&&r.date>=range.start&&r.date<=range.end)
   ?'<p class="trend-example-note">그래프는 주문량을 현재 재고 단위로 환산합니다. 환산할 수 없는 날짜는 미확인으로 표시합니다. 아래 표는 마감 당시 수량입니다.</p>':'';
  const graph=(window.InventoryTrend?.render({name:p.name,unit:p.unit,priceUnit:summary.unit,asOf:state.date,startDate:range.start,endDate:range.end,hideRangeControls:true,hideDataTable:true,daily:summary.daily,series,priceLabel:'평균 매입단가'})||'<div class="empty">그래프를 준비하고 있습니다.</div>')+note;
  const comparison=`<div class="price-set" aria-label="매입단가 비교">${priceCard('최근 매입단가',summary.last,summary.unit,summary.last?dateLabel(summary.last.date):'매입 기록 없음')}${priceCard('직전 매입단가',summary.previous,summary.unit,summary.previous?dateLabel(summary.previous.date):'이전 매입 없음')}${priceCard('최근 7일 평균',summary.windows[7],summary.unit,'종료일 기준 · '+summary.windows[7].count+'일 매입')}${priceCard('최근 30일 평균',summary.windows[30],summary.unit,'종료일 기준 · '+summary.windows[30].count+'일 매입')}</div>`;
  return `<div class="price-workspace flow-workspace">${graph}<section class="panel flow-daily-panel"><div class="panel-head"><h2>날짜별 흐름</h2><span class="small muted">수량 ${safe(p.unit)} · 평균 매입단가 원/${safe(summary.unit)}</span></div><div class="flow-table-note">작업일은 현재 수량, 지난 날짜는 마감 수량입니다. 날짜를 누르면 실사 조정과 전표를 확인할 수 있습니다.</div><div class="table-wrap"><table class="flow-daily-table daily-ledger"><thead><tr><th>날짜</th>${['재고','입고','보유수량','주문수량','남은수량','평균 매입단가'].map(label=>`<th class="right">${label}</th>`).join('')}</tr></thead><tbody>${flowTableRows(p,rows)||'<tr><td colspan="7" class="empty">조회 기간에 기록이 없습니다.</td></tr>'}</tbody></table></div><div class="price-pagination"><label>기록 표시 <select class="select" id="price-page-size" aria-label="기간 내 기록 표시 개수">${[10,20,50,100].map(n=>`<option value="${n}" ${size===n?'selected':''}>${n}개</option>`).join('')}</select></label><span>${total?offset+1:0}–${Math.min(offset+size,total)} / ${total}일</span><div class="actions"><button class="btn small" data-price-offset="${Math.max(0,offset-size)}" ${offset===0?'disabled':''}>이전</button><button class="btn small" data-price-offset="${offset+size}" ${offset+size>=total?'disabled':''}>다음</button></div></div></section><p class="trend-example-note">재고 기록이 없는 날짜는 — 로 표시합니다. 음수로 마감한 수량은 다음 날 0으로 이월합니다.</p><div class="flow-support">${fold('단가 비교',comparison,'flow-price-comparison')}${purchaseRecordFold(p)}${fold('수정 이력',changesPanel(p),'flow-changes-'+p.id)}${fold('계산 기준','<p>보유수량은 재고 + 입고입니다. 남은수량에 입력한 차이는 별도로 기록하며, 이후 주문 변경과 마감·이월에 한 번만 반영합니다.</p><p>오래된 입고일부터 사용한 것으로 계산합니다. 수량 수정으로 추가한 분량은 수정일에 배치하고, 날짜별 남은수량과 3일 이상 알림도 이 날짜를 기준으로 합니다. 실제 매입전표는 변경하지 않습니다.</p><p>평균 매입단가는 날짜별 매입금액 합계 ÷ 기록수량 합계입니다. 재고 평균원가는 현재 남아 있는 물량의 가중평균이며, 수정 증가분에는 저장 당시 최근 매입일 단가를 적용합니다.</p><p>매입 없는 날의 단가는 비워 두고 확인된 주문량만 표시합니다. 원가 미확인분이 있으면 전체 재고 평균원가는 계산하지 않습니다.</p>','flow-help')}</div></div>`;
}
function purchaseTotal(){return effectivePurchaseRecords().reduce((sum,row)=>sum+row.amount,0)}
function purchaseRowsFor(p){return effectivePurchaseRecords().filter(row=>receiptProduct(row)?.id===p.id)}
function purchaseAmountFor(p){return purchaseRowsFor(p).reduce((sum,row)=>sum+row.amount,0)}
function rolloverRows(){return sortedItems().map(p=>{const base=stockPosition(p),position=netPosition(p),left=remaining(p),carryQuantity=Math.max(0,left);if(base.sourceIssue||position.sourceIssue||countFixed(position.quantity)!==countFixed(carryQuantity))throw new Error(p.name+'의 재고 수량을 먼저 확인해 주세요.');return {id:p.id,name:p.name,excel:p.excel,group:p.group,unit:p.unit,linked:linked(p),receiptMapping:deepCopy(receiptLinks[p.id]||null),boxFactor:p.boxFactor,opening:opening(p),incoming:incoming(p),onhand:onhand(p),physicalHand:stockHand(p),waves:[...waves(p)],ordered:ordered(p),remaining:left,adjustment:sourceAdjustment(p,'count'),adjustments:deepCopy(adjustmentEvents(p)),base:deepCopy(base),position:deepCopy(position),value:linked(p)?position.value:null,average:linked(p)?position.average:null,carryQuantity}})}
function rolloverBlocked(){if(data.blockers.length){toast('상단 확인 항목을 먼저 처리하세요.');return true}if(unresolved().length){showMissing();return true}if(hasDirtyDraft()){toast('저장하지 않은 입력이 있습니다. 수정 저장을 누르거나 변경한 칸을 비워 주세요.');return true}if(state.closedDates.has(state.date)){toast('이미 마감한 기준일입니다.');return true}return false}
function startRollover(){
 if(data.drift.length){toast('마감일 변경 확인을 먼저 완료하세요.');return}
 if(data.date>data.now){toast('미래 작업일은 마감할 수 없습니다.');return}
 state.pendingRollover=null;if(rolloverBlocked())return;let rows;try{rows=rolloverRows()}catch(error){toast(error.message);return}const fromDate=state.date,toDate=dayAfter(fromDate),positive=rows.filter(row=>row.carryQuantity>0).length,short=rows.filter(row=>row.remaining<0).length,unknown=rows.filter(row=>row.position.unknownQty>0||!row.linked&&row.carryQuantity>0).length;state.pendingRollover={fromDate,toDate,fingerprint:JSON.stringify(rows)};modal('재고를 확정하시겠습니까?',`${data.outside.length?'<div class="v-alert">이번 마감에서 제외되는 매입 원물 · '+safe(data.outside.join(', '))+'</div>':''}<div class="rollover-dates"><span>${dateLabel(fromDate)}</span><b>→</b><span>${dateLabel(toDate)}</span></div><div class="rollover-summary"><div><span>재고 이월</span><b>${positive}품목</b></div><div><span>다음날 재고 0</span><b>${rows.length-positive}품목</b></div><div><span>부족 이력 보관</span><b>${short}품목</b></div></div><ul class="rollover-rules"><li>남은수량을 다음날 기초로 넘깁니다. 음수는 0으로 이월합니다.</li><li>입고일과 재고에 적용한 원가를 유지하고, 1·2·3차는 0으로 시작합니다.</li><li>소진된 입고분은 이력에 남고, 새날 목록에서는 빠집니다.</li></ul>${unknown?`<p class="exception-line">원가·연결 미확인 ${unknown}품목도 현재 상태로 보관합니다.</p>`:''}<p class="small muted" style="margin-bottom:0">마감 후 해당 날짜의 직접 수정과 등록 취소가 잠깁니다.</p>`,btn('취소','close-modal')+btn('확정','confirm-rollover','','finish'))}

function confirmRollover(){if(state.pendingRollover&&!rolloverBlocked())write('close',{reviewed:true})}
function rolloverRowDetails(row){const position=row.position,amount=row.value===null?'미확인':won(row.value)+'원',average=row.average===null?'—':won(row.average)+'원/'+row.unit;return `<div class="rollover-row-content"><p>재고금액 <b>${amount}</b> · 평균원가 <b>${average}</b>${!row.linked?' · 당시 품목 연결 미확인':''}${position.unknownQty>0?' · 원가 미확인 '+fmt(position.unknownQty,8)+safe(row.unit):''}${position.estimatedQty>0?' · 추정원가 포함':''}${position.unknownDateQty>0?' · 입고일 미확인 '+fmt(position.unknownDateQty,8)+safe(row.unit):''}</p><table class="lot-originals"><thead><tr><th>입고일 / 입고 내역</th><th class="right">주문 전</th><th class="right">주문 반영</th><th class="right">마감 잔량</th><th class="right">적용 원가</th></tr></thead><tbody>${position.lots.map(lot=>`<tr><td><b>${lotDate(lot)?dateLabel(lotDate(lot)):'날짜 미확인'}</b><div class="cell-note">${safe(lot.slip)}${lot.carried?' · 이월':''}${lot.estimated?' · 최근 단가 적용':''}${lot.priceSnapshot?' · 가격 기준 '+dateLabel(lot.priceSnapshot.priceDate):''}</div>${receiptPriceNote(lot,row.linked)}</td><td class="right">${fmt(lot.beforeQty??lot.qty,8)}</td><td class="right">${fmt(lot.usedQty||0,8)}</td><td class="right">${fmt(lot.qty,8)}</td><td class="right">${row.linked&&Number.isFinite(lot.price)?won(lot.price)+'원/'+safe(row.unit):'미확인'}</td></tr>`).join('')||'<tr><td colspan="5" class="empty">보관된 입고분이 없습니다.</td></tr>'}</tbody></table>${row.adjustments.length?`<h3>당일 수정</h3><table class="lot-originals"><thead><tr><th>저장 시각 (한국시간)</th><th>항목</th><th class="right">수정 전</th><th class="right">수정 후</th><th>확인</th></tr></thead><tbody>${row.adjustments.map(change=>`<tr><td>${change.savedAt?safe(seoulTime(change.savedAt)):'기록'}</td><td>${eventLabel(change)}</td><td class="right">${eventValue(change)}</td><td class="right">${eventValue(change,true)}</td><td>${change.largeConfirmed?'5박스 이상 확인':'바로 저장'}</td></tr>`).join('')}</tbody></table>`:'<p class="small muted">당일 재고 수정 없음</p>'}</div>`}
function rolloverHistoryTable(snapshot){return `<div class="table-wrap"><table class="rollover-history-table"><thead><tr><th>품목</th><th class="right">재고</th><th class="right">입고</th><th class="right">보유수량</th><th class="right">1차</th><th class="right">2차</th><th class="right">3차</th><th class="right">주문수량</th><th class="right">남은수량</th></tr></thead><tbody>${snapshot.rows.map(row=>`<tr><td><button class="product-link history-toggle" data-history-row="${row.id}" aria-expanded="false" aria-controls="rollover-row-${row.id}">${safe(row.name)} <span aria-hidden="true">＋</span></button></td><td class="right">${fmt(row.opening,8)}</td><td class="right">${fmt(row.incoming,8)}</td><td class="right"><b>${fmt(row.onhand,8)}</b></td>${row.waves.map(n=>`<td class="right">${fmt(n,8)}</td>`).join('')}<td class="right">${fmt(row.ordered,8)}</td><td class="right ${row.remaining<0?'stock-out':''}"><b>${fmt(row.remaining,8)}</b>${row.adjustment?`<div class="cell-note">수량 조정 ${row.adjustment>0?'+':''}${fmt(row.adjustment,8)}</div>`:''}</td></tr><tr id="rollover-row-${row.id}" hidden><td colspan="9">${rolloverRowDetails(row)}</td></tr>`).join('')}</tbody></table></div>`}
async function showRolloverHistory(day=null){const snapshot=await getDay(day||dates[0].fromDate);if(!snapshot){toast('아직 이월한 기록이 없습니다.');return}modal('이월 이력 · 읽기 전용',`<label class="history-date-field">마감한 기준일 <select class="select" id="rollover-history-date" aria-label="마감 기록 날짜 선택">${state.rolloverHistory.map(row=>`<option value="${row.fromDate}" ${row.fromDate===snapshot.fromDate?'selected':''}>${dateLabel(row.fromDate)} → ${dateLabel(row.toDate)}</option>`).join('')}</select></label><p class="small muted">${snapshot.automatic?'자동 마감':'수동 마감'} ${safe(seoulTime(snapshot.closedAt))} · 품목을 누르면 입고·수정 내역을 볼 수 있습니다.</p>${rolloverHistoryTable(snapshot)}`,btn('닫기','close-modal'),true)}
function render(){if(embeddedInventory&&(!data.active||state.view==="mapping")){document.getElementById("app").innerHTML=alertsHtml()+'<section class="panel" style="padding:24px"><h2>재고 상품관리</h2><p>등록할 상품을 선택한 뒤 재고관리를 시작하세요.</p><a class="btn primary" href="/inventory/products" target="_top">재고 상품관리 열기</a></section>';hydrate();return}if(!data.active)state.view="mapping";document.querySelectorAll('details[data-fold]').forEach(e=>state.folds[e.dataset.fold]=e.open);const focus=document.activeElement?.id,ss=document.activeElement?.selectionStart,se=document.activeElement?.selectionEnd;const views={overview,detail,mapping};state.view=resolveView(state.view);document.getElementById('app').innerHTML=alertsHtml()+views[state.view]();mountFlowPicker();document.getElementById('breadcrumb').textContent=names[state.view];document.getElementById('basis-date').textContent='기준일 '+dateLabel(state.date);document.querySelectorAll('[data-view]').forEach(b=>{b.classList.toggle('active',b.dataset.view===state.view);if(b.dataset.view===state.view)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current')});document.getElementById('nav-shortage').textContent=shortage().length;const mappingCount=data.active?data.setup.filter(x=>!x.id).length:data.seed.length-items.length;document.getElementById('nav-mapping').textContent=mappingCount;document.getElementById('nav-mapping').hidden=!mappingCount;hydrate();if(state.view==='overview')updateSearchDropdown();window.InventoryTrend?.mount(document.getElementById('app'));if(focus){const e=document.getElementById(focus);if(e){e.focus();if(typeof e.setSelectionRange==='function'&&ss!==null)try{e.setSelectionRange(ss,se)}catch{}}}}
function resolveView(view){return Object.hasOwn(names,view)?view:'overview'}
function go(view){if(setupDirty){toast('설정을 먼저 저장하거나 새로고침하세요.');return}view=resolveView(view);if(embeddedInventory&&view==="mapping"){window.top.location.href="/inventory/products";return}state.view=view;state.searchOpen=false;document.getElementById('sidebar').classList.remove('open');history.replaceState(null,'','#'+view);render();window.scrollTo({top:0,behavior:'instant'})}
let toastTimer;function toast(text){const el=document.getElementById('toast');el.textContent=text;el.hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.hidden=true,4800)}
function modal(title,body,foot='',wide=false){document.getElementById('modal-title').textContent=title;document.getElementById('modal-body').innerHTML=body;document.getElementById('modal-foot').innerHTML=foot||btn('확인','close-modal','','primary');hydrate();const el=document.getElementById('modal');el.classList.toggle('receipt-modal',wide);if(!el.open)el.showModal()}
function closeModal(){state.pendingRollover=null;state.pendingCounts=null;document.getElementById('modal').close()}
function receipts(id=null){const product=id===null?null:pById(id),rows=effectivePurchaseRecords().filter(row=>!product||receiptProduct(row)?.id===product.id);const waiting=rows.filter(row=>{const p=receiptProduct(row);return !p||!linked(p)||!receiptConversion(p,row)}).length;const body=`<p>기준일 ${dateLabel(state.date)} · 전표 날짜 기준</p><div class="table-wrap"><table><thead><tr><th>전표 / 품목</th><th class="right">최종 기록수량</th><th class="right">단가</th><th class="right">금액</th><th>입고 반영</th></tr></thead><tbody>${rows.map(row=>{const p=receiptProduct(row),converted=p?receiptConversion(p,row):null,applied=p&&linked(p)&&converted;return `<tr><td><b>${safe(row.slip_number)}</b><div class="cell-note">${row.day} · ${p?safe(p.name):'원물 '+safe(row.raw_material_id)}</div></td><td class="right">${fmt(row.quantity,8)} ${safe(row.unit)}</td><td class="right">${won(row.amount/row.quantity)}원/${safe(row.unit)}</td><td class="right">${won(row.amount)}원</td><td>${applied?`${fmt(converted.stock_quantity,8)}${safe(converted.stock_unit)}${converted.factor!==1?`<div class="cell-note">기록수량 ÷ ${converted.divisor?fmt(converted.divisor,8):fmt(1/converted.factor,8)+(1/converted.factor===Number((1/converted.factor).toFixed(8))?'':' (기존 환산값 유지)')}</div>`:''}`:`<span class="tag blue">${!p||!linked(p)?'연결 필요':'단위 확인'}</span>`}</td></tr>`}).join('')||'<tr><td colspan="5" class="empty">이 날짜의 등록 완료 전표가 없습니다.</td></tr>'}</tbody></table></div>${product?`<p style="margin-top:14px">전표 입고 합계 <b>${fmt(receiptIncoming(product),8)}${product.unit}</b></p>`:''}${waiting?`<p class="exception-line" style="margin-top:14px">${waiting}개 전표행은 연결·단위 확인 후 반영됩니다.</p>`:''}<p class="small muted" style="margin-top:14px;margin-bottom:0">매입관리 DB의 확정 전표를 기준으로 표시합니다.</p>`;modal(product?product.name+' · 전표 입고':'전표 입고 내역',body,btn('닫기','close-modal')+(product?`<button class="btn primary" data-receipt-product="${product.id}">품목 상세</button>`:waiting?btn('연결 설정','mapping-from-modal','','primary'):''),true)}

function downloadCsv(filename,rows){rows=rows.map(row=>row.map(v=>typeof v==="string"&&/^[=+@-]/.test(v)?"'"+v:v));const text='\ufeff'+rows.map(row=>row.map(v=>'"'+String(v).replace(/"/g,'""')+'"').join(',')).join('\r\n');const url=URL.createObjectURL(new Blob([text],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),5000);toast('매입 전표 CSV를 내려받았습니다.')}

state.setCell=setDraftCell;if(server)return {state,shortageText,resetChanges,prepareEdits,recordManual,locked,undoBatch,addBatch,rolloverRows,netPosition,agedStockQuantity,remaining,ordered,opening,incoming,waves,dayAfter,sumQuantity,unresolved,priceUnitKey,latestPurchaseCost,receiptRows};
let submitting=false;
async function api(route,body){
 const r=await fetch(inventoryApiRoot+route,body?{method:'POST',headers:{'Content-Type':'application/json','X-Farm':'1'},body:JSON.stringify(body)}:{cache:'no-store'});
 const data=await r.json();if(!r.ok)throw Error(data.error||'연결 실패');return data
}
function refreshPage(){if(!hasDirtyDraft()&&!setupDirty||confirm('저장 전 입력을 버리고 다시 불러올까요?'))location.reload()}
let setupDirty=false;
async function getDay(date){try{return await api('archive?date='+date)}catch(e){alert(e.message)}}
function about(){modal('재고관리 안내','<p>매입은 작업일의 확정 전표에서 읽습니다. 변경된 전표와 stock 등록은 새로고침으로 확인하세요.</p><p>12.28 실사 이월분은 실제 입고일을 알 수 없어 12.28부터 경과일을 계산합니다. 기초 원가는 당시 최근 매입일의 추정치입니다.</p><p>새로 입력한 수량은 별도 실사 조정입니다. 입력 실수는 되돌리기에서 취소하세요. 마감한 날은 수정할 수 없습니다.</p>')}
async function write(kind,fields){
 if(submitting)return;if(['retry','ack'].includes(kind)&&(setupDirty||hasDirtyDraft()))return toast('저장 전 입력을 먼저 확인하세요.');
 submitting=true;
 const request={date:data.date,version:data.version,requestId:crypto.randomUUID(),...fields};
 try{
  const result=await api(kind,request);
  if(!result.ok)throw Error('처리 결과 확인 필요');
  sessionStorage.setItem('farm_selected',String(state.selected));setupDirty=false;state.draft={};
  if(kind==='setup'&&fields.activate)history.replaceState(null,'','#overview');
  location.reload()
 }catch(e){submitting=false;alert(e.message+'\n저장 여부가 불명확하면 새로고침 후 이력을 확인하세요.')}
}
// Keep a popup count independent of unfinished edits on the main sheet.
// The same ledger calculation validates both forms before the server commits it.
async function saveEditor(fields){
 if(submitting)throw Error('저장 중입니다. 잠시 후 다시 시도하세요.');
 submitting=true;
 try{
  const result=await api('edit',{date:data.date,version:data.version,requestId:crypto.randomUUID(),countEditor:true,...fields});
  if(!result.ok||!result.version||!Array.isArray(result.countLayout)||!Array.isArray(result.journal)||!Array.isArray(result.adjustments))
   throw Error('저장 결과를 확인하려면 새로고침하세요.');
  data.version=result.version;
  data.countLayout=result.countLayout;
  state.adjustments=data.adjustments=result.adjustments;
  journal.splice(0,journal.length,...result.journal);
  if(result.batch)serial=data.serial=result.batch;
  state.pendingCounts=null;
  // Discard only unchanged placeholders. Never include edits from other rows.
  for(const id of Object.keys(fields.draft||{}))delete state.draft[id];
  if(fields.draft){
   const scroller=document.querySelector('.stock-sheet-scroll');
   const top=scroller?.scrollTop,left=scroller?.scrollLeft;
   render();
   const next=document.querySelector('.stock-sheet-scroll');
   if(next&&scroller){next.scrollTop=top;next.scrollLeft=left}
  }
 }finally{submitting=false}
}
const countEditor=window.InventoryCountEditor?.mount({
 data,rowPreview,fieldAdjustmentLabel,fmt,safe,toast,ic,saveEditor,
 validate(draft){
  const calc=createInventory(data,true);
  for(const p of items)if(draft[p.id])calc.state.setCell(p,'remaining',draft[p.id].remainingRaw);
  return calc.prepareEdits();
 }
});
function alertsHtml(){
 const banner=(msg,controls='')=>'<div class="v-alert"><span>'+safe(msg)+'</span>'+controls+'</div>';
 const waiting=items.filter(p=>data.unitChanges?.[p.id]).map(p=>p.name);
 const sharedNotice=waiting.length?banner('기존 재고 기준 유지 중 · '+waiting.join(', ')+' · 재고 상품관리에서 새 기준을 적용하세요. 당일 거래가 있다면 마감 후 다음 작업일 첫 거래 전에 적용하세요.'):'';
 const mappingNotice=sharedNotice+(data.mappingNotices?.length?banner('매입 원물의 단위·환산 설정 변경 · '+data.mappingNotices.join(', ')+' · 기존 재고 환산값은 유지됩니다.',btn('품목 확인','mapping','','small')):'');
 if(!data.active)return banner('시작 전 · 12.28 남은수량으로 12.29 기초재고를 설정합니다. 저장 후 연결 내역을 검토하세요.')+mappingNotice;
 const pending=data.setup.filter(x=>!x.id);
 const pendingActions=pending.length?
  '<div class="pending-actions"><details class="pending-items">'+
  '<summary title="미연결 품목은 재고와 주문 합계에서 제외됩니다.">미연결 품목 '+pending.length+'개</summary>'+
  '<div>'+pending.map(x=>safe(x.name)).join('<br>')+'</div></details>'+
  btn('품목 연결','mapping','','small')+'</div>':'';
 return mappingNotice+(data.autoNotice?banner("자동 마감 대기 · "+data.autoNotice,btn("새로고침","refresh","","small")):"")+(data.date!==data.now?banner('현재 작업일 '+data.date+' · 한국 날짜 '+data.now+' · 등록 전 작업일을 확인하세요.'):'')+
 pendingActions+
 (data.blockers.length?banner(data.blockers.join(' / ')):'')+
 (data.drift.length?banner('마감 뒤 매입 변경 · '+data.drift.join(', ')+' · 이월 재고와 원가를 대조하세요.',btn('확인 처리','ack','','small')):'');
}
function materialOptions(value,onlyUnused=false){
 const used=new Set(data.setup.filter(x=>x.id).map(x=>x.id));
 const available=materials.filter(r=>!onlyUnused||(!used.has(r.id)&&r.unit));
 return available.map(r=>{
  const duplicate=materials.some(m=>m.id!==r.id&&m.name===r.name&&m.unit===r.unit);
  return '<option value="'+r.id+'" '+(r.id===value?'selected':'')+'>'+safe(r.name)+' ('+safe(r.unit||'단위 미설정')+(r.display_unit&&priceUnitKey(r.display_unit)!==priceUnitKey(r.unit)?' → '+safe(r.display_unit):'')+')'+(duplicate?' · '+r.id:'')+'</option>'
 }).join('');
}
function quantityPerStock(x){
 if(!x?.id)return '';
 return x.divisor||Number((1/x.factor).toFixed(8));
}
const suggestedQuantity=rec=>rec?(rec.divisor??Number((1/rec.factor).toFixed(8))):'';
function mapping(){
 const headerHtml=header('품목·단위 연결','재고 수량 = 매입 기록수량 ÷ 재고단위당 수량 · stock 최종 단위와 재고 단위를 일치시키세요.',(data.active?btn('품목 추가','add-item','plus','primary'):'')+btn('새로고침','refresh'));
 if(data.active){
  const rows=data.setup.map(x=>{
   const seed=data.seed.find(s=>s.name===x.name),m=materials.find(r=>r.id===x.id);
   return '<tr><td><b>'+safe(x.name)+'</b></td><td>'+(seed?fmt(seed.balance):'—')+'</td><td>'+(x.id?fmt(x.initialQty??Math.max(0,seed?.balance||0),8):'—')+'</td><td>'+safe(x.id?(m?.name||'원물 확인 필요')+' ('+x.record+')':'미연결')+'</td><td>'+safe(x.alias||'—')+'</td><td>'+safe(x.unit||'—')+'</td><td>'+safe(quantityPerStock(x)||'—')+'</td><td>'+safe(x.box||'—')+'</td><td>'+(x.id?'<span class="tag">'+(data.mappingNotices?.includes(x.name)?'원물 변경 확인':'연결 완료')+'</span><div class="cell-note">'+safe(x.addedOn||'2026-12-29')+'</div>':'<button class="btn small" data-add-pending="'+safe(x.name)+'">연결</button>')+'</td></tr>'
  }).join('');
  return headerHtml+'<p class="v-help">보류 품목은 원물 등록 후 연결할 수 있습니다. 새 품목도 추가할 수 있습니다. 이미 연결한 품목의 단위 변경은 이력 보호를 위해 잠겨 있습니다.</p><section class="panel"><div class="setup-wrap"><table class="setup"><thead><tr><th>품목</th><th>12.28 잔량</th><th>등록 기초재고</th><th>매입 원물 (기록단위)</th><th>stock 이름</th><th>재고 단위</th><th>재고단위당 수량</th><th>박스당 수량</th><th>상태 / 시작일</th></tr></thead><tbody>'+rows+'</tbody></table></div></section>';
 }
 const seedRows=data.seed.map((s,i)=>{
  const x=data.setup[i]||{};
  return '<tr data-config="'+i+'"><td>'+safe(s.name)+'</td><td>'+s.balance+'</td><td>'+Math.max(0,s.balance)+'</td><td><select name="id" aria-label="'+safe(s.name)+' 원물"><option value="">미연결 · 보류</option>'+materialOptions(x.id)+'</select></td><td><input name="alias" value="'+safe(x.alias||s.name)+'"></td><td><input name="unit" value="'+safe(x.unit||'')+'" placeholder="예) kg"></td><td><input name="quantityPerStock" type="number" step="any" value="'+quantityPerStock(x)+'" placeholder="재고 1단위당"></td><td><input name="box" type="number" step="any" value="'+(x.box??'')+'" placeholder="1박스당"></td><td><span data-config-status>'+(x.id?'연결':'보류')+'</span><div><button type="button" class="btn small" data-apply-default>원물값 적용</button></div></td></tr>' 
 }).join('');
 return headerHtml+'<p class="v-help">12.28 실사 잔량은 재고 단위 그대로 사용합니다. 음수는 0으로 시작합니다. 미연결 품목은 잔량이 있어도 보류되며 재고 합계에 포함되지 않습니다. 나중에 직접 기초재고를 입력하고 연결하세요. 원물 선택 시 매입량 표시단위와 재고 1단위에 해당하는 매입 기록수량을 자동 입력합니다. 예: 1BOX=10단이면 10. 시트·stock의 실제 단위와 다르면 직접 수정하세요. 박스당 수량은 원물 정보로 확인 가능할 때만 자동 입력합니다.</p><section class="panel"><div class="setup-wrap"><table class="setup"><thead><tr><th>시트 품목</th><th>12.28 잔량</th><th>연결 시 시작 재고</th><th>매입 원물 (기록단위)</th><th>stock 이름</th><th>재고 단위</th><th>재고단위당 수량</th><th>박스당 수량</th><th>상태</th></tr></thead><tbody>'+seedRows+'</tbody></table></div><div class="setup-footer">'+btn('같은 이름·단위 찾기','suggest')+btn('설정 저장','save-mapping','','primary')+(data.setup.length?btn('12.29 재고 시작','activate') :'')+'</div></section>'
}
function configRows(){return [...document.querySelectorAll('[data-config]')].map((r,i)=>{
 const v=n=>r.querySelector('[name="'+n+'"]')?.value.trim(),id=Number(v('id'));
 return {name:data.seed[i].name,id,unit:v('unit'),alias:v('alias'),box:v('box'),quantityPerStock:v('quantityPerStock'),skip:!id,auto:r.dataset.auto==='1'}
})}
function saveMapping(){write('setup',{rows:configRows(),activate:false})}
function openAddItem(name=''){
 if(hasDirtyDraft())return toast('재고 입력을 먼저 저장하거나 취소하세요.');
 const seed=data.seed.find(x=>x.name===name);
 const field=(label,control)=>'<tr><th>'+label+'</th><td>'+control+'</td></tr>';
 modal(name?name+' · 원물 연결':'신규 품목 추가',
 '<p>기준일 '+safe(data.date)+'부터 관리합니다. 원물 선택 시 이름·재고 단위·재고단위당 수량을 자동 입력합니다. 실제 stock 단위를 확인해 주세요.</p>'+
 (seed?'<p class="small muted">12.28 참고 잔량 '+fmt(seed.balance,8)+' · 현재 기초재고를 직접 확인해 입력하세요.</p>':'')+
 '<table class="setup" id="add-item-form"><tbody>'+
 field('재고 품목명','<input name="name" value="'+safe(name)+'" '+(name?'readonly':'')+' placeholder="품목명">')+
 field('매입 원물','<select name="id"><option value="">원물 선택</option>'+materialOptions(null,true)+'</select>')+
 field('stock 이름','<input name="alias" value="'+safe(name)+'" placeholder="미입력 시 품목명">')+
 field('재고 단위','<input name="unit" placeholder="예) kg">')+
 field('재고단위당 수량','<input name="quantityPerStock" type="number" min="0" step="any" placeholder="재고 1단위당">')+
 field('박스당 수량','<input name="box" type="number" min="0" step="any" placeholder="확인 필요 시 직접 입력">')+
 field('기초재고','<input name="opening" type="number" min="0" step="any" placeholder="없으면 0 입력">')+
 '</tbody></table><p class="small">기초재고는 당일 입고·주문을 반영하기 전 수량입니다. 당일 확정 매입은 별도로 자동 반영됩니다. 이미 처리한 당일 주문은 추가 후 1~3차 수량을 수동 확인하세요. 구글시트에도 같은 품목명 행을 먼저 마련하세요.</p>',
 btn('취소','close-modal')+btn('품목 연결 저장','confirm-add-item','save','primary'));
 if(name){
  const used=new Set(data.setup.filter(x=>x.id).map(x=>x.id)),matches=materials.filter(m=>m.name===name&&m.unit&&!used.has(m.id));
  if(matches.length===1){const form=document.getElementById('add-item-form');form.querySelector('[name=id]').value=matches[0].id;applyMaterial(form,'select')}
 }
}
function saveAddedItem(){
 const form=document.getElementById('add-item-form');if(!form)return;
 const v=n=>form.querySelector('[name="'+n+'"]').value.trim();
 const item={name:v('name'),id:Number(v('id')),alias:v('alias'),unit:v('unit'),quantityPerStock:v('quantityPerStock'),box:v('box'),opening:v('opening')};
 if(!item.name||!item.id||!item.unit||!item.quantityPerStock||item.opening==='')return alert('원물·단위·재고단위당 수량·기초재고를 모두 확인하세요.');
 if(confirm('기준일 '+data.date+'부터 이 품목을 관리할까요? 기초재고에 당일 입고와 주문은 포함하지 마세요.'))write('setup',{item});
}
function suggestedForUnit(m,unit){
 if(!m?.purchaseBasis)return null;
 const b=m.purchaseBasis,requested=unit||b.display;
 if(!b.record)return null;
 if(m.shared&&priceUnitKey(requested)===priceUnitKey(m.shared.unit))return m.shared;
 if(priceUnitKey(requested)===priceUnitKey(b.record))return {unit:requested,divisor:1,box:priceUnitKey(requested)==='BOX'?1:priceUnitKey(b.display)==='BOX'?b.quantityPerDisplay:null};
 if(priceUnitKey(requested)===priceUnitKey(b.display)){
  if(!m.shared)return m.suggestion;
  return b.quantityPerDisplay?{unit:requested,divisor:b.quantityPerDisplay,box:priceUnitKey(requested)==='BOX'?1:null}:null;
 }
 return null;
}
function applyMaterial(row,mode){
 const f=n=>row.querySelector('[name="'+n+'"]'),m=materials.find(m=>m.id===Number(f('id').value));
 if(mode==='select'){
  if(row.id==='add-item-form'&&m){
   if(!f('name').readOnly&&(!f('name').value||f('name').value===row.dataset.lastName))f('name').value=m.name;
   if(!f('alias').value||f('alias').value===row.dataset.lastAlias)f('alias').value=f('name').value||m.name;
   row.dataset.lastName=f('name').value;row.dataset.lastAlias=f('alias').value;
  }
  const unit=m?.suggestion?.unit||m?.unit||'';
  f('unit').value=unit;
  const rec=suggestedForUnit(m,unit);
  f('quantityPerStock').value=suggestedQuantity(rec);
  f('box').value=rec?.box??'';
  row.dataset.auto='1';
 }else if(mode==='unit'){
  const rec=suggestedForUnit(m,f('unit').value.trim());
  f('quantityPerStock').value=suggestedQuantity(rec);
  f('box').value=rec?.box??'';
  row.dataset.auto='1';
 }else if(mode==='missing'&&m){
  // Fill blanks only. Do not overwrite saved or manually edited conversion.
  const unit=f('unit').value.trim()||m.suggestion?.unit||m.unit||'';
  if(!f('unit').value.trim())f('unit').value=unit;
  const rec=suggestedForUnit(m,unit);
  if(!f('quantityPerStock').value.trim()&&rec)f('quantityPerStock').value=suggestedQuantity(rec);
  if(!f('box').value.trim()&&rec?.box!=null)f('box').value=rec.box;
 }
 if(f('box'))f('box').placeholder='1박스당 · 확인 필요';
 const status=row.querySelector('[data-config-status]');
 if(status)status.textContent=m?(f('unit').value&&f('quantityPerStock').value&&f('box').value?'연결':'단위 확인'):'보류';
}
document.addEventListener('input',e=>{
 const row=e.target.closest('[data-config]');
 if(row){setupDirty=true;if(e.target.name==='quantityPerStock')row.dataset.auto='0';}
});
document.addEventListener('change',e=>{
 const row=e.target.closest('[data-config],#add-item-form');
 if(!row)return;
 if(e.target.name==='id'||e.target.name==='unit')applyMaterial(row,e.target.name==='id'?'select':'unit');
 else if(row.querySelector('[data-config-status]')){
  const f=n=>row.querySelector('[name="'+n+'"]')?.value;
  row.querySelector('[data-config-status]').textContent=f('id')?(f('unit')&&f('quantityPerStock')&&f('box')?'연결':'단위 확인'):'보류';
 }
});
document.addEventListener('click',e=>{
 const button=e.target.closest('button'),act=button?.dataset.action;
 if(button?.dataset.addPending){openAddItem(button.dataset.addPending);return}
 if(button?.hasAttribute('data-apply-default')){
  const row=button.closest('[data-config]');
  if(!row?.querySelector('[name=id]').value)return toast('매입 원물을 먼저 선택하세요.');
  if(confirm('이 품목의 재고 단위·재고단위당 수량·박스당 수량을 원물관리 기본값으로 다시 채울까요?')){applyMaterial(row,'select');setupDirty=true}
  return
 }
 if(act==='add-item')openAddItem();
 if(act==='confirm-add-item')saveAddedItem();
 if(act==='suggest'){
  const rows=[...document.querySelectorAll('[data-config]')],used=new Set(rows.map(r=>Number(r.querySelector('select').value)).filter(Boolean));
  rows.forEach((r,i)=>{
   const select=r.querySelector('select'),matches=materials.filter(m=>m.name===data.seed[i].name&&m.unit&&!used.has(m.id));
   if(!select.value&&matches.length===1){select.value=matches[0].id;used.add(matches[0].id);r.classList.add('connected');applyMaterial(r,'select');setupDirty=true}
   else if(select.value){applyMaterial(r,'missing');setupDirty=true}
  })
 }
 if(act==='activate'){
  if(setupDirty)return alert('변경된 설정을 먼저 저장하세요.');
  const pending=data.setup.filter(x=>!x.id),positive=pending.filter(x=>data.seed.find(s=>s.name===x.name)?.balance>0);
  if(confirm('12.28 잔량과 stock 집계 단위가 각 재고 단위와 일치하는지 확인했나요? 2026.12.29부터 시작합니다. 보류 '+pending.length+'품목은 재고·주문 관리에서 제외됩니다.'+(positive.length?' 잔량이 있는 보류 품목: '+positive.map(x=>x.name).join(', ')+'. 나중에 기초재고를 직접 입력하세요.':'')+' 구글시트는 연결 품목 기준으로 선택 차수 전체를 다시 씁니다.'))write('setup',{rows:data.setup,activate:true})
 }
 if(act==='ack'&&confirm('마감 재고는 자동으로 바뀌지 않습니다. 원가 차이와 필요 수량을 검토한 뒤 확인 기록을 남길까요?'))write('ack',{})
});
window.addEventListener('beforeunload',e=>{if(!submitting&&(setupDirty||hasDirtyDraft()||countEditor?.dirty())){e.preventDefault();e.returnValue=''}});
document.getElementById('nav').addEventListener('click',e=>{const b=e.target.closest('[data-view]');if(b){state.query='';state.stockFilter='all';go(b.dataset.view)}});
document.querySelector('.brand').addEventListener('click',e=>{e.preventDefault();go('overview')});
document.getElementById('menu-toggle').addEventListener('click',()=>document.getElementById('sidebar').classList.toggle('open'));
document.getElementById('about-button').addEventListener('click',about);
document.getElementById('modal-close').addEventListener('click',closeModal);
  const normalize = value => value.normalize('NFKC').toLocaleLowerCase('ko-KR').replace(/\s+/g, '');
  const matches = (value, query) => query.split(/\s+/).filter(Boolean).every(part => normalize(value).includes(normalize(part)));
  let activePicker = null;
  let nextId = 0;
  // Keep the original select for no-JS fallback and as the submitted ID.
  function mountFlowPicker(){
    activePicker?.close();
    document.querySelectorAll('.picker-list').forEach(node=>node.remove());
    const picker=document.querySelector('[data-material-picker]');
    if(!picker?.hasAttribute?.('data-material-picker'))return;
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
    function choose(option) {committed=option.value;showValue();close();select.dispatchEvent(new Event('change',{bubbles:true}));}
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
    input.addEventListener('blur',()=>{showValue();close();});
    select.addEventListener('preset',()=>{committed=select.value;showValue();});
    showValue();
  }
  document.addEventListener('pointerdown',e=>{if(activePicker&&!activePicker.picker.contains(e.target)&&!activePicker.list.contains(e.target))activePicker.close();});
  window.addEventListener('resize',()=>activePicker?.position());
  window.addEventListener('scroll',e=>{if(activePicker&&(!(e.target instanceof Node)||!activePicker.list.contains(e.target)))activePicker.position();},true);
document.getElementById('modal').addEventListener('cancel',()=>{state.pendingRollover=null;state.pendingCounts=null});
document.addEventListener('click',e=>{const el=e.target.closest('button');if(!el)return;
if(el.dataset.searchProduct){selectSearchProduct(el.dataset.searchProduct);return}
if(el.dataset.flowDate){const key=el.dataset.flowDate,row=document.getElementById('flow-day-'+key);if(row){state.flowExpanded[key]=!state.flowExpanded[key];row.hidden=!state.flowExpanded[key];el.setAttribute('aria-expanded',String(state.flowExpanded[key]));el.querySelector('.flow-toggle-mark').textContent=state.flowExpanded[key]?'−':'＋'}return}
if(el.dataset.pricePeriod){const range=priceRange();state.pricePeriod=el.dataset.pricePeriod==='custom'?'custom':Number(el.dataset.pricePeriod);if(state.pricePeriod==='custom'){state.priceStart=range.start;state.priceEnd=range.end}state.priceOffset=0;render();return}
if(el.dataset.priceOffset!==undefined){state.priceOffset=Math.max(0,Number(el.dataset.priceOffset)||0);render();return}
if(el.dataset.product){state.priceOffset=0;state.selected=Number(el.dataset.product);state.detailTab='lots';go('detail');return}
if(el.dataset.historyRow){const row=document.getElementById('rollover-row-'+el.dataset.historyRow);row.hidden=!row.hidden;el.setAttribute('aria-expanded',String(!row.hidden));const indicator=el.querySelector('span');if(indicator)indicator.textContent=row.hidden?'＋':'−';return}
if(el.dataset.stockFilter){setStockFilter(el.dataset.stockFilter);return}
if(el.dataset.detailTab){state.detailTab=el.dataset.detailTab;render();return}
if(el.dataset.receipts){receipts(el.dataset.receipts);return}
if(el.dataset.receiptProduct){closeModal();state.selected=Number(el.dataset.receiptProduct);state.detailTab='lots';go('detail');return}
const action=el.dataset.action;if(!action)return;
if(action==='missing'){showMissing();return}
if(action==='short-txt')return picklist();
if(['reset-columns','reset-review','reset-now'].includes(action)&&hasDirtyDraft())return toast('먼저 수정 저장을 누르거나 변경한 칸을 비워 주세요.');
if(action==='reset-columns'){
 modal('수량 초기화','<p>검색·필터와 관계없이 전체 '+items.length+'품목에 적용됩니다.</p><div class="reset-list"><label><input type="checkbox" id="reset-all"> 전체 선택</label>'+['opening','incoming','wave0','wave1','wave2'].map(k=>'<label><input type="checkbox" data-reset-field="'+k+'"> '+FIELD_LABELS[k]+'</label>').join('')+'</div>',btn('취소','close-modal')+btn('선택 항목 초기화','reset-review','','primary'));return
}
if(action==='reset-review'){
 const fields=Array.from(document.querySelectorAll('[data-reset-field]:checked'),x=>x.dataset.resetField);
 if(!fields.length)return toast('초기화할 열을 선택하세요.');
 let count;
 try{count=resetChanges(fields).length}catch(error){toast(error.message);return}
 if(!count)return toast('선택한 수량이 이미 0입니다.');
 modal('수량을 0으로 변경할까요?', '<p>'+dateLabel(state.date)+' · '+count+'품목</p><b>'+fields.map(k=>FIELD_LABELS[k]).join(', ')+'</b><p>원본 전표는 유지합니다. 재고와 입고를 함께 선택하면 실사 잔량도 0이 됩니다. 주문 차수 변경은 구글시트에도 전송됩니다.</p>',btn('취소','close-modal')+btn('초기화','reset-now','','primary'));
 document.querySelector('[data-action="reset-now"]').dataset.fields=fields.join(',');return
}
if(action==='reset-now')return write('reset',{fields:el.dataset.fields.split(','),confirmed:true});
if(action==='journal'){logView();return}
if(action==='picklist'){picklist();return}
if(action==='copylist')return copyShortage();
if(action.startsWith('undo-')){
 const b=journal.find(b=>b.id===+action.split('-')[1]);if(!b||locked(b))return;
 if(hasDirtyDraft()){modal('저장 전 입력이 있습니다','수정 저장을 누르거나 변경한 칸을 비운 후 다시 시도하세요.');return}
 modal('변경을 되돌릴까요?','<b>#'+b.id+' '+b.title+'</b><p>이 작업만 취소하고 입고일별 잔량, 원가와 3일 이상 재고를 다시 계산합니다.</p>',btn('돌아가기','journal')+btn('되돌리기 확정','revert-'+b.id,'','primary'));return
}

if(action.startsWith('revert-')){write('undo',{id:Number(action.split('-')[1])});return}
if(action==='save-mapping'){saveMapping();return}
if(action==='refresh'){refreshPage();return}
if(action==='retry-sheet'){write('retry',{});return}
if(names[action]||action==='stock'){state.query='';state.stockFilter='all';go(action);return}
if(action==='close-modal'){closeModal();return}
if(action==='receipts'){receipts();return}
if(action==='search-clear'){clearSearch(false);return}
if(action==='search-all'){clearSearch(true);return}
if(action==='open-shortage'){setStockFilter('short');return}
if(action==='open-aged'){setStockFilter('old');return}
if(action==='mapping-from-modal'){closeModal();go('mapping');return}
if(action==='receipt-detail'){closeModal();state.selected=1;state.detailTab='lots';go('detail');return}
if(action==='stock-unchecked'){state.query='';state.stockFilter='all';go('stock');return}
if(action==='flow-lots'){
 const p=pById(state.selected),pos=netPosition(p);
 modal(safe(p.name)+' · 입고일별 잔량',lotDayTable(p,{...pos,groups:pos.groups.filter(g=>g.quantity>0)})+'<p class="small muted">같은 날 매입한 상품은 총매입금액을 총입고수량으로 나눠 원가를 계산합니다. 오래된 입고분부터 차감하며 같은 날의 전표별 잔량은 등록 순서로 표시합니다.<br>최초 기초재고는 실제 입고일을 알 수 없어 이월 기준일로 표시합니다.</p>','',true);return
}
if(action==='edit-selected'){state.query=pById(state.selected).name;state.stockFilter='all';go('stock');return}
if(action==='open-count-editor')return countEditor.open();
if(action==='rollover'){startRollover();return}
if(action==='confirm-rollover'){confirmRollover();return}
if(action==='rollover-history'){showRolloverHistory();return}
if(action==='apply-price-dates'){const start=document.getElementById('price-start').value,end=document.getElementById('price-end').value;if(!start||!end||start>end||end>state.date){toast('시작일과 종료일을 확인해 주세요. 종료일은 현재 기준일까지 선택할 수 있습니다.');return}state.priceStart=start;state.priceEnd=end;state.pricePeriod='custom';state.priceOffset=0;render();return}
if(action==='save-count'){saveCount();return}
if(action==='confirm-count'){commitCount(true);return}
if(action==='export-lots'){const p=pById(state.selected);downloadCsv('채소팜_품목별매입_'+state.date+'.csv',[['기준일 매입 전표만 / 이월 재고 제외'],['기준일',state.date],['품목','전표일','전표','최종 기록수량','기록단위','단가(원/기록단위)','금액(원)'],...purchaseRowsFor(p).map(row=>[p.name,row.day,row.slip_number,row.quantity,row.unit,row.amount/row.quantity,row.amount])]);return}
});
function stockPrecision(event){
  const input=event.target;
  if(!input.dataset?.cell)return;
  const raw=inputCellValue(pById(input.dataset.cell),input.dataset.field);
  input.value=event.type==='focusin'?raw:stockDisplay(raw);
}
document.addEventListener('focusin',stockPrecision);
document.addEventListener('focusout',stockPrecision);
document.addEventListener('focusin',event=>{if(event.target.id==='stock-search'&&!state.suppressSearchFocus)openSearch()});
document.addEventListener('pointerdown',event=>{if(state.searchOpen){const control=document.getElementById('stock-search-control');if(control&&!control.contains(event.target))closeSearch()}});
document.addEventListener('focusout',event=>{if(state.searchOpen&&event.relatedTarget){const control=document.getElementById('stock-search-control');if(control&&!control.contains(event.relatedTarget))closeSearch()}});
document.addEventListener('compositionstart',event=>{if(event.target.id==='stock-search')state.searchComposing=true});
document.addEventListener('compositionend',event=>{if(event.target.id==='stock-search'){state.searchComposing=false;applySearch(event.target.value)}});
document.addEventListener('input',event=>{const el=event.target;if(el.id==='stock-search'){state.query=el.value;if(event.isComposing||state.searchComposing)return;applySearch(el.value);return}if(el.dataset.cell){const p=pById(el.dataset.cell);setDraftCell(p,el.dataset.field,el.value);updateStockRow(p,el)}});
document.addEventListener('change',event=>{const el=event.target;if(el.id==='reset-all')document.querySelectorAll('[data-reset-field]').forEach(x=>x.checked=el.checked);
if(el.dataset.resetField){const all=document.getElementById('reset-all'),n=document.querySelectorAll('[data-reset-field]:checked').length;all.checked=n===5;all.indeterminate=n>0&&n<5}
if(el.id==='detail-picker'){state.selected=Number(el.value);state.priceOffset=0;render()}if(el.id==='price-page-size'){state.priceSize=Number(el.value);state.priceOffset=0;render()}if(el.id==='rollover-history-date')showRolloverHistory(el.value)});
document.addEventListener('keydown',event=>{if(event.target.id==='stock-search'){handleSearchKey(event);return}if(event.isComposing||event.keyCode===229)return;if(event.key==='Enter'&&event.target.dataset.cell){event.preventDefault();const inputs=[...document.querySelectorAll('[data-cell]')].filter(input=>input.offsetParent!==null),index=inputs.indexOf(event.target);if(inputs[index+1]){inputs[index+1].focus();inputs[index+1].select()}else saveCount()}});
window.addEventListener('hashchange',()=>{const hash=location.hash.slice(1),view=resolveView(hash);if(view!==state.view||hash!==view)go(view)});
const lastItem=Number(sessionStorage.getItem('farm_selected'));
if(items.some(p=>p.id===lastItem))state.selected=lastItem;
state.view=resolveView(location.hash.slice(1));if(location.hash.slice(1)==='stock')history.replaceState(null,'','#overview');render();hydrate();

}
if(typeof module!=='undefined')module.exports=createInventory;
else fetch(inventoryApiRoot+'state',{cache:'no-store'}).then(async r=>{const d=await r.json();if(!r.ok)throw Error(d.error);createInventory(d)}).catch(e=>document.getElementById('app').textContent='재고를 불러오지 못했습니다. '+e.message);
