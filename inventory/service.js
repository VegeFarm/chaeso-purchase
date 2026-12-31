'use strict';
const {transaction,local}=require('./db');
const create=require('./public/app');
const seed=require('./seed.json');
const {createHash}=require('node:crypto');
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const start='2026-12-29',base='2026-12-28';
// The count dialog is a separate, manually curated list. It can include
// placeholders before registration and can be emptied without resetting it.
const DEFAULT_COUNT_LAYOUT=Object.freeze([
 '고수','공심채','그린빈','당귀잎','딜','라디치오','적환','로즈마리','로케트','모듬쌈','바질',
 '로즈잎','비타민','쌈샐러리','쌈배추','애플민트','와일드','잎로메인','적겨자','적근대',
 '적양파','적치커리','청경채','청치커리','케일','타임','통로메인','향나물','뉴그린','처빌',
 '차이브','세이지','시금치'
]);
const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul'}).format(new Date());
function requireThat(ok,msg){if(!ok)throw Object.assign(Error(msg),{status:409})}
function number(v,positive=false){
 const n=Number(v);
 requireThat(['string','number'].includes(typeof v)&&String(v).trim()&&Number.isFinite(n)&&n>=0&&n<=10000000&&Number(n.toFixed(8))===n&&(!positive||n>0),'수량과 환산값은 소수점 8자리 이내로 확인해 주세요.');
 return n
}
const text=(s)=>{requireThat(typeof s==='string'&&s.trim()&&s.length<=100&&!/[<>"'&\x00-\x1f]/.test(s),'품목명·단위를 확인하세요.');return s.trim()};
const key=s=>s.trim().toLowerCase();
const unitKey=v=>({박스:'BOX',PACK:'팩',개:'EA'})[String(v||'').trim().replace(/\s/g,'').toUpperCase()]||String(v||'').trim().replace(/\s/g,'').toUpperCase();
function purchaseBasis(m){
 const record=String(m?.unit||'').trim(),display=String(m?.display_unit||record).trim()||record;
 const factor=unitKey(record)===unitKey(display)?1:Number(m?.display_factor);
 return {record,display,quantityPerDisplay:Number.isFinite(factor)&&factor>0?factor:null};
}
function suggest(m,unit=''){
 const b=purchaseBasis(m);
 if(!b.record)return null;
 const requested=unit||b.display;
 const recordMatch=unitKey(requested)===unitKey(b.record),displayMatch=unitKey(requested)===unitKey(b.display);
 if(!recordMatch&&!displayMatch)return null;
 const divisor=recordMatch?1:b.quantityPerDisplay;
 if(!divisor)return null;
 const factor=Number((1/divisor).toFixed(8));
 if(!factor||factor>10000000)return null;
 const box=unitKey(requested)==='BOX'?1:unitKey(b.display)==='BOX'&&recordMatch?b.quantityPerDisplay:unitKey(b.record)==='BOX'&&displayMatch?factor:null;
 return {unit:requested,factor,divisor,box};
}
function sameBasis(a,b){return !!a&&unitKey(a.record)===unitKey(b.record)&&unitKey(a.display)===unitKey(b.display)&&a.quantityPerDisplay===b.quantityPerDisplay;}

// The purchase app owns this optional table. Never rewrite an existing
// inventory unit on read, including when the shared rule is first imported.
async function sharedUnits(q){
 if(process.env.SHARED_RULES_ENABLED==='0')return null;
 const exists=local
  ? (await q("SELECT name FROM sqlite_master WHERE type='table' AND name='purchase_shared_units'")).length
  : (await q("SELECT to_regclass('public.purchase_shared_units') IS NOT NULL AS ready"))[0].ready;
 if(!exists)return null;
 return new Map((await q('SELECT material_id,config FROM purchase_shared_units ORDER BY material_id'))
   .map(row=>[row.material_id,JSON.parse(row.config)]));
}
function sharedSuggestion(m,config){
 if(!m.unit||!config||(config.divisor==null&&config.factor==null))return null;
 const unit=unitKey(config.unit)==='BOX'?'BOX':text(config.unit);
 // Use only the exact direction. 150 pieces per box is a multiplier,
 // whereas 150 pieces recorded per stock box is a divisor.
 const divisor=config.divisor==null?null:number(config.divisor,true);
 const factor=divisor?1/divisor:number(config.factor,true);
 requireThat(unitKey(unit)!==unitKey(m.unit)||factor===1,m.name+' 상품 환산관리에서 같은 단위의 환산수량을 확인하세요.');
 const box=unit==='BOX'?1:config.box==null?null:number(config.box,true);
 return {unit,divisor,factor,box};
}
const conversionFields=s=>s.divisor!=null?{quantityPerStock:s.divisor}:{factor:s.factor};
// Compare and rebase in the exact saved direction, never via the rounded
// reciprocal displayed in the legacy configuration form.
const scale=100000000n;
const fixed=n=>BigInt(Number(n).toFixed(8).replace('.',''));
function stockRatio(old,next){
 const numerator=(old.divisor?fixed(old.divisor):scale)*(next.divisor?scale:fixed(next.factor));
 const denominator=(old.divisor?scale:fixed(old.factor))*(next.divisor?fixed(next.divisor):scale);
 return {numerator,denominator};
}
function rebasedQuantity(qty,old,next){
 const {numerator,denominator}=stockRatio(old,next);
 const source=fixed(qty);
 const scaled=(source*numerator+denominator/2n)/denominator;
 // Recover a whole piece if and only if its inverse rounds back to the
 // identical stored box quantity (e.g. 1/150 stored as 0.00666667).
 if(unitKey(next.unit||next.stock_unit)==='EA' && numerator>denominator && numerator<scale*denominator){
  const whole=(scaled+scale/2n)/scale;
  if((whole*scale*denominator+numerator/2n)/numerator===source)return Number(whole);
 }
 return Number(String(scaled)+'e-8');
}
// Keep the ledger in its own day's units. Only the chart needs comparable
// values across days. An absent conversion on a legacy row is not a 1:1 link.
function projectChartOrder(row,old,next){
 if(!next||!Number.isFinite(row.ordered))return;
 const sameUnit=unitKey(row.unit)===unitKey(next.stock_unit);
 if(!old||!old.record_unit||!old.stock_unit||unitKey(old.stock_unit)!==unitKey(row.unit)||
    !Number.isFinite(old.divisor??old.factor)||!((old.divisor??old.factor)>0)){
  if(!sameUnit)row.chartOrder=null;
  return;
 }
 if(unitKey(old.record_unit)!==unitKey(next.record_unit)||String(old.raw_material_id)!==String(next.raw_material_id)){
  row.chartOrder=null;
  return;
 }
 if(sameUnit&&old.divisor===next.divisor&&old.factor===next.factor)return;
 const {numerator,denominator}=stockRatio(old,next);
 if(!sameUnit||numerator!==denominator)row.chartOrder=rebasedQuantity(row.ordered,old,next);
}
function pendingUnit(m,x){
 const s=m?.shared;
 if(!s)return null;
 const {numerator,denominator}=stockRatio(x,s);
 return unitKey(s.unit)!==unitKey(x.unit)||numerator!==denominator?s:null;
}
const unitNotice=name=>name+' · 재고 상품관리에서 새 재고 기준을 적용하세요. 당일 거래가 있으면 마감 후 다음 작업일 첫 거래 전에 변경할 수 있습니다.';
const missingShared='상품 환산관리에서 재고 단위와 환산 기준을 먼저 설정하세요.';
const blank=()=>({date:start,serial:0,revision:0,orders:{},adjustments:[],openings:{},journal:[],setup:[],active:false});
async function load(q){
 const raw=(await q('SELECT body FROM cf_inventory_head WHERE id=1'))[0];
 const head=raw?JSON.parse(raw.body):blank();
 head.setup=head.setup.map(x=>x.id?x:{name:x.name,skip:true});
 const materials=(await q('SELECT id,name,unit,display_unit,display_factor FROM purchase_materials ORDER BY id')).map(m=>({...m,display_factor:m.display_factor==null?null:Number(m.display_factor)}));
 // Backfill metadata only for pre-1.0.3 settings. Never change saved conversion.
 // The prior display configuration was not stored, so the current one is the migration baseline.
 if(raw&&head.setup.some(x=>x.id&&!x.purchaseBasis&&materials.some(m=>m.id===x.id))){
  for(const x of head.setup)if(x.id&&!x.purchaseBasis){
   const m=materials.find(m=>m.id===x.id);if(m)x.purchaseBasis=purchaseBasis(m);
  }
  await q('UPDATE cf_inventory_head SET body=$1 WHERE id=1',[JSON.stringify(head)]);
 }
 const configured=await sharedUnits(q),sharedRequired=configured!==null,shared=configured||new Map();
 const sizes=new Map();
 for(const r of await q("SELECT material_id,unit,multiplier FROM purchase_rules WHERE active=TRUE")){
  if(unitKey(r.unit)!=='BOX'||!(Number(r.multiplier)>0))continue;
  if(!sizes.has(r.material_id))sizes.set(r.material_id,new Set());
  sizes.get(r.material_id).add(Number(r.multiplier));
 }
 for(const m of materials){
  m.purchaseBasis=purchaseBasis(m);m.shared=sharedSuggestion(m,shared.get(m.id));
  m.suggestion=m.shared||suggest(m);
  const values=sizes.get(m.id)||new Set(),b=m.purchaseBasis;
  if(unitKey(b.record)==='BOX')values.add(1);
  else if(unitKey(b.display)==='BOX'&&b.quantityPerDisplay)values.add(b.quantityPerDisplay);
  m.masterBoxConflict=values.size>1;
  m.masterBoxRecord=values.size===1?[...values][0]:null;
 }
 const dates=(await q('SELECT day,closed,totals FROM cf_inventory_days ORDER BY day DESC')).map(r=>({fromDate:r.day,totals:JSON.parse(r.totals),closedAt:r.closed}));
 const inputs=head.setup.filter(x=>x.id&&!x.disabled);
 const ids=inputs.map(x=>x.id);
 const records=await q(`SELECT r.id AS record_id,r.day,r.amount,r.quantity,r.material_id AS raw_material_id,
 m.unit,l.id AS line_id,l.quantity AS source_quantity,l.unit AS source_unit,l.status,
 s.id AS slip_id,s.number AS slip_number,s.legacy
 FROM purchase_records r JOIN purchase_materials m ON r.material_id=m.id
 LEFT JOIN purchase_lines l ON r.line_id=l.id LEFT JOIN purchase_slips s ON s.id=l.slip_id
 WHERE r.day<=$1 AND (r.day=$1 OR r.material_id IN (${ids.length?ids.map((_,i)=>'$'+(i+2)).join(','):'NULL'}))
 AND r.quantity>=0 AND r.amount>0 AND (s.cancelled IS NULL OR s.cancelled=FALSE)
 AND (l.id IS NULL OR l.status='입력완료') ORDER BY r.day,r.id`,[head.date,...ids]);
 const purchaseRecords=records.map(r=>({...r,quantity:Number(r.quantity),amount:Number(r.amount),source_quantity:r.source_quantity==null?null:Number(r.source_quantity),legacy:!!r.legacy}));
 const pending=await q(`SELECT l.id,l.original FROM purchase_lines l JOIN purchase_slips s ON s.id=l.slip_id
 WHERE s.day=$1 AND s.cancelled=FALSE AND s.legacy=FALSE AND l.quantity>=0 AND l.amount>0
 AND l.status NOT IN ('입력완료','미사용제외','음수제외') ORDER BY l.id`,[head.date]);
 const blockers=[],items=[],receiptLinks={},mappingNotices=[],unitChanges={};
 for(const x of inputs){
  const m=materials.find(m=>m.id===x.id);
  if(!m||m.unit!==x.record)blockers.push(x.name+' 원물 또는 기록단위 변경 확인');
  if(m&&x.purchaseBasis&&!sameBasis(x.purchaseBasis,m.purchaseBasis))mappingNotices.push(x.name);
  const change=pendingUnit(m,x);
  if(change)unitChanges[x.id]=change;
  items.push({id:x.id,name:x.name,excel:x.name,unit:x.unit,boxFactor:x.box,linked:true,waves:[0,0,0]});
  receiptLinks[x.id]={raw_material_id:x.id,stock_unit:x.unit,record_unit:x.record,factor:x.factor,divisor:x.divisor,display_unit:m?.display_unit,display_factor:m?.display_factor??1};
 }
 // Read after purchase rows under the same write lock used for inventory edits.
 const receiptRev=String((await q('SELECT rev FROM cf_inventory_receipt_rev WHERE day=$1',[head.date]))[0]?.rev??0);
 for(const event of head.adjustments){
  if(event.kind==='incoming'&&!event.undone&&String(event.receiptRev??0)!==receiptRev){
   event.undone=true;
   event.replacedByReceipt=true;
  }
 }
 for(const batch of head.journal){
  const events=head.adjustments.filter(e=>e.batchId===batch.id);
  if(events.some(e=>e.replacedByReceipt)){
   batch.receiptReplaced=true;
   batch.receiptOnly=events.every(e=>e.undone)&&!batch.lines.some(line=>line.w>=0);
  }
 }
 const current=purchaseRecords.filter(r=>r.day===head.date);
 const outside=[...new Set(current.filter(r=>!ids.includes(r.raw_material_id)).map(r=>materials.find(m=>m.id===r.raw_material_id)?.name))];
 for(const r of current)if(ids.includes(r.raw_material_id)&&(!r.line_id||r.legacy||!r.quantity))blockers.push('입고 확인 필요 · 매입기록 #'+r.record_id);
 if(pending.length)blockers.push('매입 미처리 '+pending.length+'건 · '+pending.slice(0,6).map(x=>x.original).join(', '));
 const sheet=await q('SELECT id,attempts,problem FROM cf_inventory_outbox ORDER BY id');
 // A count edit changes only the head. Hash the original purchase snapshot
 // with its new revision so concurrent external changes still cause conflicts.
 const currentVersion=()=>hash([head.revision,receiptRev,materials,purchaseRecords,pending,sharedRequired,[...shared]]);
 const data={...head,receiptRev,countLayout:head.countLayout??[...DEFAULT_COUNT_LAYOUT],countDefaults:DEFAULT_COUNT_LAYOUT,
  version:currentVersion(),materials,sharedRequired,unitChanges,purchaseRecords,receiptLinks,items,dates,blockers,mappingNotices,outside,sheet,seed,now:today()};
 data.past=Object.fromEntries(dates.map(x=>[x.fromDate,dayHash(purchaseRecords.filter(r=>Object.hasOwn(x.totals,r.raw_material_id)),x.fromDate)]));
 data.drift=dates.filter(x=>data.past[x.fromDate]!==head.accepted?.[x.fromDate]).map(x=>x.fromDate);
 data.autoEnabled=process.env.INVENTORY_AUTO_CLOSE!=='0';
 if(data.autoEnabled&&head.active&&head.date<data.now){
  data.autoNotice=head.date!==dueDay(data.now)?'이틀 이상 지난 작업일입니다. 날짜별로 수동 마감하세요.':
    blockers.length?'미처리 전표 또는 재고 설정 확인 필요':
    data.drift.length?'마감 후 변경된 전표 확인 필요':mappingNotices.length?'원물 환산 확인 후 수동 마감 필요':
    outside.length?'관리 외 품목 확인 후 수동 마감 필요':'마감 조건 확인 중 · 새로고침 후에도 남아 있으면 수동 마감에서 확인하세요.';
 }
 const calc=create(data,true);
 calc.receiptRev=receiptRev;
 if(head.active)for(const p of items)if(calc.netPosition(p).sourceIssue)blockers.push(p.name+' 전표 변경 영향 · 기존 조정 취소 필요');
 return {data,head,calc,currentVersion}
}
// Legacy settings are interpreted in their original direction, without changing
// their arithmetic. The displayed reciprocal is only a UI view of that setting.
function quantityPerStock(x){
 return x.divisor||Number((1/x.factor).toFixed(8));
}
function mappingRow(x,d,used,names,prior=null){
 const name=text(x.name);
 const m=d.materials.find(m=>m.id===Number(x.id));
 requireThat(m&&m.unit&&!used.has(m.id),name+' 원물 단위 또는 중복 확인');used.add(m.id);
 requireThat(!d.sharedRequired||m.shared||prior?.id===m.id,missingShared);
 const alias=text(x.alias||name);
 requireThat(!names.has(key(alias)),'중복된 stock 이름 '+alias);names.add(key(alias));
 const unit=text(x.unit),box=x.box==null||x.box===''?(unitKey(unit)==='BOX'?1:null):number(x.box,true);
 const common={id:m.id,name,record:text(m.unit),alias,unit,box};
 const multiplier=m.shared&&m.shared.divisor==null&&unitKey(m.shared.unit)===unitKey(unit)?m.shared.factor:null;
 if(Object.hasOwn(x,'quantityPerStock')){
  const raw=x.quantityPerStock,entered=Number(raw);
  requireThat(['string','number'].includes(typeof raw)&&String(raw).trim()&&Number.isFinite(entered)&&entered>0,'재고단위당 수량을 확인하세요.');
  // Unchanged old mappings keep the original multiplier/divisor, even if the
  // reciprocal shown to the user was rounded. Name/box edits do not change it.
  if(prior&&prior.id===m.id&&prior.record===common.record&&prior.unit===unit&&quantityPerStock(prior)===entered&&x.auto!==true){
   if(Object.entries(common).every(([k,v])=>prior[k]===v))return {...prior};
   return {...prior,...common};
  }
  if(multiplier&&quantityPerStock(m.shared)===entered)
   return {...common,factor:multiplier,purchaseBasis:m.purchaseBasis};
  const divisor=number(raw,true);
  if(unitKey(unit)===unitKey(m.unit))requireThat(divisor===1,name+' 동일 단위는 재고단위당 수량 1을 사용하세요.');
  return {...common,factor:1/divisor,divisor,quantityPerStock:divisor,purchaseBasis:m.purchaseBasis};
 }
 // Accept the old multiplier protocol as well, including previously saved
 // activation payloads. Never reinterpret an old factor as a divisor.
 const factor=number(x.factor,true);
 if(unitKey(unit)===unitKey(m.unit))requireThat(factor===1,name+' 동일 단위는 재고단위당 수량 1을 사용하세요.');
 const row={id:m.id,name,record:text(m.unit),alias,unit,factor,box};
 // Preserve all previously saved conversion metadata if settings have not changed.
 if(prior&&Object.entries(row).every(([k,v])=>prior[k]===v)&&x.auto!==true)return {...prior};
 if(multiplier===factor)
  return {...row,purchaseBasis:m.purchaseBasis};
 const defaults=suggest(m,unit);
 const divisor=defaults&&defaults.factor===factor&&defaults.divisor!==1?defaults.divisor:null;
 return {...row,purchaseBasis:m.purchaseBasis,...(divisor?{divisor}:{})};
}
function openingFor(head,x,qty,records,asOf,initial=false){
 const valid=records.filter(r=>r.raw_material_id===x.id&&r.day<=asOf&&r.unit===x.record&&r.quantity>0);
 const last=valid.at(-1)?.day,same=valid.filter(r=>r.day===last);
 const price=last?same.reduce((s,r)=>s+r.amount,0)/same.reduce((s,r)=>s+r.quantity,0)*(x.divisor||1/x.factor):null;
 // The real receipt date of opening stock is unknown; use the previous day
 // as an explicit age reference, matching the original opening policy.
 head.openings[x.id]=qty?[{id:(initial?'seed-':'added-')+x.id,stockDate:asOf,receivedAt:null,seq:0,slip:initial?'12.28 실사 이월 · 실제 입고일 미상':'추가 품목 기초재고 · 실제 입고일 미상',qty,price,estimated:price!==null,sourceType:'seed',priceSnapshot:last?{priceDate:last,stockPrice:price,recordIds:same.map(r=>r.record_id)}:null}]:[];
}
function configure(head,d,rows,activate){
 requireThat(!head.active&&Array.isArray(rows)&&rows.length===seed.length,'시작 설정을 확인해 주세요.');
 const used=new Set(),names=new Set();
 head.setup=seed.map((s,i)=>{
  const x=rows[i];requireThat(x.name===s.name,'품목 순서 확인');
  if(!x.id)return {name:s.name,skip:true};
  requireThat(!x.skip,s.name+' 원물 선택과 보류를 동시에 할 수 없습니다.');
  return mappingRow(x,d,used,names,head.setup[i]);
 });
 if(!activate)return;
 requireThat(JSON.stringify(rows)===JSON.stringify(head.setup),'기록단위 변경 · 설정을 다시 확인하고 저장하세요.');
 requireThat(used.size>0,'최소 한 품목은 연결하세요.');
 for(const x of head.setup.filter(x=>x.id)){
  const qty=Math.max(0,seed.find(s=>s.name===x.name).balance);
  openingFor(head,x,qty,d.purchaseRecords,base,true);
 }
 head.active=true;
}
async function addItem(q,head,d,c,a){
 requireThat(head.active,'재고 시작 후 품목을 추가하세요.');
 requireThat(a.item&&typeof a.item==='object','추가 품목을 확인하세요.');
 const x=a.item,name=text(x.name);
 const existing=head.setup.find(y=>key(y.name)===key(name));
 requireThat(!existing?.id,'이미 연결된 품목입니다.');
 requireThat(!Object.hasOwn(head.openings,Number(x.id)),'이미 등록된 원물입니다.');
 const used=new Set(head.setup.filter(y=>y.id).map(y=>y.id));
 const names=new Set(head.setup.filter(y=>y.id).map(y=>key(y.alias)));
 const link=mappingRow({...x,name:existing?.name||name},d,used,names);
 const qty=number(x.opening),asOf=c.dayAfter(head.date,-1);
 // The material was not linked yet, so its earlier records must be fetched separately.
 const records=await q(`SELECT r.id AS record_id,r.day,r.amount,r.quantity,r.material_id AS raw_material_id,m.unit
 FROM purchase_records r JOIN purchase_materials m ON r.material_id=m.id
 LEFT JOIN purchase_lines l ON r.line_id=l.id LEFT JOIN purchase_slips s ON s.id=l.slip_id
 WHERE r.material_id=$1 AND r.day<=$2 AND r.quantity>0 AND r.amount>0
 AND (s.cancelled IS NULL OR s.cancelled=FALSE) AND (l.id IS NULL OR l.status='입력완료') ORDER BY r.day,r.id`,[link.id,asOf]);
 openingFor(head,link,qty,records.map(r=>({...r,quantity:Number(r.quantity),amount:Number(r.amount)})),asOf);
 const added={...link,addedOn:head.date,initialQty:qty};
 if(existing)head.setup=head.setup.map(y=>y===existing?added:y);
 else head.setup.push(added);
 // No order, adjustment, archived inventory, or sheet queue is altered here.
}
function masterSuggestion(m){
 if(m.shared)return m.shared;
 const b=m.purchaseBasis;
 if(!b.record)return null;
 const weight=unitKey(b.display)==='KG'&&['100G','G'].includes(unitKey(b.record));
 const divisor=weight?b.quantityPerDisplay:1;
 if(weight&&divisor!==(unitKey(b.record)==='100G'?10:1000))return null;
 const unit=weight?b.display:b.record;
 const box=unitKey(unit)==='BOX'?1:m.masterBoxRecord/divisor;
 return {unit,divisor,factor:1/divisor,box:box>0&&box<=10000000&&Number(box.toFixed(8))===box?box:null};
}
function masterState(d){
 return {date:d.date,active:d.active,version:d.version,seed:d.seed,setup:d.setup.length?d.setup.map(x=>x.id?{...x,quantityPerStockUI:quantityPerStock(x),unitChange:pendingUnit(d.materials.find(m=>m.id===x.id),x)}:x):d.seed.map(x=>({name:x.name,skip:true})),materials:d.materials.map(m=>({...m,suggestion:masterSuggestion(m)})),mappingNotices:d.mappingNotices,blockers:d.blockers};
}
function masterDraft(head){
 if(!head.setup.length)head.setup=seed.map(x=>({name:x.name,skip:true}));
}
function masterName(head,name){
 const existing=head.setup.find(x=>key(x.name)===key(name));
 return existing?.name||name;
}
async function masterSave(q,head,d,c,a){
 requireThat(a.item&&typeof a.item==='object','재고 설정을 확인하세요.');
 const x=a.item,id=Number(x.id);
 const m=d.materials.find(m=>m.id===id);
 requireThat(m,'등록된 매입 원물을 선택하세요.');
 masterDraft(head);
 const prior=head.setup.find(y=>y.id===id);
 if(head.active&&prior&&a.manage===true){
  const product=d.items.find(p=>p.id===id);
  const touched=head.journal.some(b=>!b.undone&&b.lines.some(line=>line.id===id));
  const received=d.purchaseRecords.some(r=>r.day===head.date&&r.raw_material_id===id);
  if(a.disable===true){
   requireThat(product&&d.items.length>1,'마지막 재고 품목은 유지하세요.');
   requireThat(!touched&&!received&&!c.opening(product)&&!c.ordered(product),'이력 보호를 위해 기초재고와 당일 거래가 없는 날에 미사용으로 변경하세요.');
   prior.disabled=true;return;
  }
  const aliases=new Set(head.setup.filter(y=>y.id&&y.id!==id).map(y=>key(y.alias)));
  const next=mappingRow({...x,name:prior.name},d,new Set(),aliases,prior);
  if(next.unit!==prior.unit||next.factor!==prior.factor||next.divisor!==prior.divisor){
   requireThat(!touched&&!received,'단위 변경은 당일 입고·수정·주문 등록 전에 가능합니다. 미리 등록한 입고도 포함되며, 마감 후 거래가 없는 작업일에 다시 시도하세요.');
   for(const lot of head.openings[id]||[]){
    const qty=rebasedQuantity(lot.qty,prior,next);
    requireThat(Number.isFinite(qty)&&qty>0,'환산 후 수량을 확인하세요.');
    if(lot.price!=null)lot.price=lot.price*lot.qty/qty;
    lot.qty=qty;
   }
  }
  if(!next.divisor){delete prior.divisor;delete prior.quantityPerStock}
  Object.assign(prior,next,{disabled:false,purchaseBasis:m.purchaseBasis});
  return;
 }
 if(a.disable===true){
  requireThat(!head.active,'이력 보호를 위해 운영 중인 품목은 사용 해제할 수 없습니다.');
  if(prior){
   if(seed.some(z=>z.name===prior.name))head.setup=head.setup.map(y=>y===prior?{name:prior.name,skip:true}:y);
   else head.setup=head.setup.filter(y=>y!==prior);
  }
  return
 }
 const name=masterName(head,text(x.name||m.name));
 if(head.active){
  requireThat(!prior,'운영 중 연결된 품목 설정은 이력 보호를 위해 잠겨 있습니다.');
  return addItem(q,head,d,c,{item:{...x,name}});
 }
 const target=head.setup.find(y=>key(y.name)===key(name));
 requireThat(!target?.id||target.id===id,'이미 다른 원물에 연결된 재고 품목입니다.');
 const used=new Set(head.setup.filter(y=>y.id&&y!==prior).map(y=>y.id));
 const aliases=new Set(head.setup.filter(y=>y.id&&y!==prior).map(y=>key(y.alias)));
 const row=mappingRow({...x,name},d,used,aliases,prior&&prior.name===name?prior:null);
 const original=seed.find(z=>z.name===name);
 const saved=original?row:{...row,initialQty:number(x.opening)};
 if(prior&&prior!==target){
  if(seed.some(z=>z.name===prior.name))head.setup=head.setup.map(y=>y===prior?{name:prior.name,skip:true}:y);
  else head.setup=head.setup.filter(y=>y!==prior);
 }
 if(target)head.setup=head.setup.map(y=>y===target?saved:y);
 else head.setup.push(saved);
}
// Only an explicit, version-checked operator action may change an existing
// receipt mapping. masterSave reprices opening lots and protects active days.
async function applySharedUnit(q,head,d,c,id){
 const m=d.materials.find(m=>m.id===id),prior=head.setup.find(x=>x.id===id);
 requireThat(Number.isSafeInteger(id)&&m&&prior&&prior.record===m.unit,'연결 원물과 기록단위를 확인하세요.');
 const next=pendingUnit(m,prior);
 requireThat(next,'적용할 새 재고 기준이 없습니다. 새로고침하세요.');
 const disabled=!!prior.disabled;
 const item={id,name:prior.name,alias:prior.alias,unit:next.unit,...conversionFields(next),
             box:next.box,auto:true,opening:prior.initialQty||0};
 if(!head.active&&item.opening)item.opening=number(rebasedQuantity(item.opening,prior,next),true);
 await masterSave(q,head,d,c,{manage:true,item});
 if(disabled)head.setup.find(x=>x.id===id).disabled=true;
}
function masterSuggest(head,d){
 requireThat(!head.active,'재고 시작 전만 일괄 연결할 수 있습니다.');
 masterDraft(head);
 const used=new Set(head.setup.filter(x=>x.id).map(x=>x.id));
 const aliases=new Set(head.setup.filter(x=>x.id).map(x=>key(x.alias)));
 head.setup=head.setup.map(x=>{
  if(x.id)return x;
  const candidates=d.materials.filter(m=>m.name===x.name&&!used.has(m.id)&&(!d.sharedRequired||m.shared)&&masterSuggestion(m)!=null);
  if(candidates.length!==1||aliases.has(key(x.name)))return x;
  const m=candidates[0],s=masterSuggestion(m);
  return mappingRow({name:x.name,id:m.id,alias:x.name,unit:s.unit,...conversionFields(s),box:s.box},d,used,aliases);
 });
}
function masterActivate(head,d){
 requireThat(!head.active,'이미 재고관리를 시작했습니다.');
 masterDraft(head);
 const used=new Set(),aliases=new Set();
 for(const x of head.setup.filter(x=>x.id)){
  const verified=mappingRow(x,d,used,aliases,x);
  requireThat(JSON.stringify(verified)===JSON.stringify(x),'기록단위 변경 · 원물관리에서 설정을 다시 저장하세요.');
  const original=seed.find(z=>z.name===x.name);
  const qty=original?Math.max(0,original.balance):number(x.initialQty);
  openingFor(head,x,qty,d.purchaseRecords,base,true);
 }
 requireThat(used.size>0,'최소 한 품목은 연결하세요.');
 head.active=true;
}
function stock(d,c){
 const waiting=d.items.filter(p=>d.unitChanges[p.id]).map(p=>p.name);
 const blockers=waiting.length?[...d.blockers,unitNotice(waiting.join(', '))]:d.blockers;
 return {date:d.date,active:d.active,version:d.version,blockers,sources:d.journal.filter(b=>!b.undone&&b.source).map(b=>b.source),sheet:d.sheet,rows:d.items.map(p=>({name:p.name,alias:d.setup.find(x=>x.id===p.id).alias,unit:p.unit,opening:c.opening(p),incoming:c.incoming(p),waves:c.waves(p),remaining:c.remaining(p),ordered:c.ordered(p)}))}
}
function register(head,d,c,a){
 requireThat([0,1,2].includes(a.w)&&typeof a.add==='boolean'&&Array.isArray(a.lines)&&a.lines.length>0,'차수와 품목을 확인하세요.');
 requireThat(typeof a.source==='string'&&/^[a-f0-9]{64}$/.test(a.source),'원본 파일 확인 필요');
 requireThat(a.repeat===true||!head.journal.some(b=>!b.undone&&b.source===a.source),'같은 파일의 등록 내역 확인 필요');
 const values=new Map(),ignored=[];
 for(const line of a.lines){
  const orderName=text(line.name);
  const x=d.setup.find(x=>x.id&&!x.disabled&&key(x.alias)===key(orderName));
  if(!x){ignored.push(line.name);continue}
  requireThat(!d.unitChanges[x.id],unitNotice(x.name));
  requireThat(!values.has(x.id)&&c.priceUnitKey(line.unit)===c.priceUnitKey(x.unit),x.name+' 중복 또는 stock 단위 불일치 ('+line.unit+' / '+x.unit+')');
  values.set(x.id,number(line.qty));
 }
 requireThat(values.size>0&&(!ignored.length||a.exclude===true),'등록 대상 또는 제외 품목을 확인하세요.');
 const lines=[];
 for(const p of d.items){
  if(a.add&&!values.has(p.id))continue;
  if(d.unitChanges[p.id]&&c.waves(p)[a.w]!==0)requireThat(false,unitNotice(p.name));
  const v=[...c.waves(p)],from=v[a.w],to=c.sumQuantity([a.add?from:0,values.get(p.id)||0]);
  lines.push({id:p.id,w:a.w,from,to});v[a.w]=to;head.orders[p.id]=v;
 }
 return c.addBatch({title:'stock '+(a.w+1)+'차 · '+(a.add?'누적':'대체'),w:a.w,add:a.add,lines,ignored,source:a.source,requestId:a.requestId})
}
function validateCountLayout(d,rows){
 requireThat(Array.isArray(rows),'재고수정 목록을 확인하세요.');
 // Preserve existing rows even if a previously active product was disabled.
 const allowed=new Set([...DEFAULT_COUNT_LAYOUT,...d.countLayout,...d.items.map(p=>p.name)]);
 const seen=new Set();
 return rows.map(raw=>{
  const name=text(raw);
  requireThat(allowed.has(name),name+' · 재고표에 등록된 품목만 추가할 수 있습니다.');
  const display=name==='래디쉬'?'적환':name==='쌈추'?'쌈배추':name;
  requireThat(!seen.has(key(display)),display+' · 재고수정 목록에 중복된 품목입니다.');
  seen.add(key(display));
  return display;
 });
}
function edit(head,d,c,a){
 if(Object.hasOwn(a,'countLayout')){
  head.countLayout=validateCountLayout(d,a.countLayout);
  // Layout-only writes share version and retry protection with edits but
  // never produce a stock adjustment, a journal batch, or a sheet job.
  if(!Object.hasOwn(a,'draft'))return;
 }
 requireThat(a.draft&&typeof a.draft==='object'&&!Array.isArray(a.draft),'수정 내역 필요');
 for(const [id,x] of Object.entries(a.draft)){
  requireThat(d.items.some(p=>String(p.id)===id),'품목 오류');
  requireThat(x&&typeof x==='object'&&!Array.isArray(x),'수정 내역을 확인하세요.');
  if(a.countEditor===true){
   requireThat(Object.keys(x).length===1&&Object.hasOwn(x,'remainingRaw')&&
    ['string','number'].includes(typeof x.remainingRaw)&&String(x.remainingRaw).trim(),
    '재고수정에서는 남은수량만 입력하세요.');
  }
  for(const f of ['opening','incoming','wave0','wave1','wave2','remaining']) {
   const v=f==='remaining'?x.remainingRaw:x[f];
   if(v==null||v==='')continue;
   if(f!=='remaining')number(v);else number(Math.abs(+v));
   c.state.setCell(d.items.find(p=>String(p.id)===id),f,String(v));
  }
 }
 const result=c.prepareEdits();
 requireThat(!result.errors.length&&result.changes.length,result.errors[0]?.message||'변경 내역 없음');
 requireThat(!result.changes.some(x=>x.large)||a.confirmed===true,'5박스 이상 확인 필요');
 return saveChanges(head,c,result.changes)
}
function saveChanges(head,c,changes){
 const b=c.recordManual(changes);
 for(const row of changes){
  for(const event of row.events)head.adjustments.unshift({...event,...(event.kind==="incoming"?{receiptRev:c.receiptRev}:{}),batchId:b.id,eventId:b.id+'-'+event.id+'-'+event.kind,savedAt:new Date().toISOString(),largeConfirmed:row.large});
  if(row.preview.waveChanged)head.orders[row.id]=row.preview.waves;
 }
 return b
}
// Private scheduler entry, never accepted as an HTTP action.
const automatic = Symbol('kst-close');
function dueDay(now){
 const day=new Date(now+'T00:00:00Z');
 day.setUTCDate(day.getUTCDate()-1);
 return day.toISOString().slice(0,10);
}
function autoClose(now=today()){
 return handle(automatic,{now:local?now:today()},'scheduler');
}
async function handle(kind,a={},role='admin'){
 return transaction(async q=>{
  const scheduled=kind===automatic;
  if(scheduled){
   // transaction() already holds the same advisory lock used by manual closes.
   const row=(await q('SELECT body FROM cf_inventory_head WHERE id=1'))[0];
   const head=row&&JSON.parse(row.body);
   if(!head?.active||head.date!==dueDay(a.now))return {skipped:true};
   kind='close';
  }
  if(kind==='archive'){
   const row=(await q('SELECT body FROM cf_inventory_days WHERE day=$1',[a.date]))[0];
   requireThat(row,'마감 기록 없음');return JSON.parse(row.body)
  }
  if(!local)requireThat((await q('SELECT id FROM purchase_write_lock WHERE id=1 FOR SHARE')).length===1,'매입 DB 초기화 확인');
  const {head,data:d,calc:c,currentVersion}=await load(q);
  if(scheduled){
   if(d.mappingNotices.length)requireThat(false,'원물 환산 변경 확인');
   a={date:head.date,version:d.version,requestId:'automatic-close-'+head.date};
  }
  if(kind==='state'){
   // Project only the frozen quantities. Never send complete archived journals/lots.
   if(d.dates.length){
    const summaries=await q(local?
     `SELECT day,j.value AS item FROM cf_inventory_days, json_each(body,'$.rows') j`:
     `SELECT day, json_build_object('id',r->>'id','unit',r->>'unit','opening',r->'opening',
        'incoming',r->'incoming','onhand',r->'onhand','ordered',r->'ordered',
        'remaining',r->'remaining','adjustment',r->'adjustment','receiptMapping',r->'receiptMapping')::text AS item
        FROM cf_inventory_days CROSS JOIN LATERAL json_array_elements(body::json->'rows') AS entries(r)`);
    const byDay=new Map(d.dates.map(day=>[day.fromDate,day.daily={}]));
    for(const {day,item} of summaries){
     const {id,unit,opening,incoming,onhand,ordered,remaining,adjustment,receiptMapping}=JSON.parse(item);
     const row={unit,opening,incoming,onhand,ordered,remaining,adjustment};
     projectChartOrder(row,receiptMapping,d.receiptLinks[id]);
     byDay.get(day)[id]=row;
    }
   }
   return d;
  }
  if(kind==='stock')return stock(d,c);
  if(kind==='masterState')return masterState(d);
  requireThat(['setup','masterSave','masterSuggest','masterActivate','masterToggle','masterApplyUnit','register','reset','undo','close','edit','retry','ack'].includes(kind),'작업 확인 필요');
  requireThat(typeof a.requestId==='string'&&/^[a-zA-Z0-9_-]{16,96}$/.test(a.requestId),'요청 번호 확인');
  const digest=hash([kind,a]);
  const dup=(await q('SELECT digest FROM cf_inventory_events WHERE key_id=$1',[a.requestId]))[0];
  if(dup){requireThat(dup.digest===digest,'다른 내용으로 재사용된 등록 번호');return {ok:true,duplicate:true}}
  requireThat(typeof a.date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(a.date)&&a.date===head.date&&a.version===d.version,'작업일·전표·재고가 바뀌었습니다. 새로고침 후 확인하세요.');
  const old=head.date;
  let batch;
  if(kind==='masterApplyUnit'){await applySharedUnit(q,head,d,c,a.id);}
  else if(kind==='masterToggle'){
   const id=a.id;
   requireThat(Number.isSafeInteger(id)&&typeof a.enable==='boolean','재고 대상을 확인하세요.');
   const active=await q('SELECT material_id FROM purchase_rules WHERE active=TRUE AND material_id=$1 LIMIT 1',[id]);
   requireThat(active.length,'사용 중인 환산규칙이 없습니다. 새로고침하세요.');
   const prior=head.setup.find(x=>x.id===id);
   const material=d.materials.find(x=>x.id===id);
   requireThat(material,'연결 원물을 확인하세요.');
   requireThat(Boolean(prior&&!prior.disabled)!==a.enable,'이미 변경되었습니다. 새로고침하세요.');
   requireThat(!a.enable||!d.sharedRequired||material.shared,missingShared);
   if(!a.enable){
    await masterSave(q,head,d,c,{item:{id},manage:true,disable:true});
   }else if(prior){
    requireThat(prior.record===material.unit,'원물 기록단위를 확인하세요.');
    requireThat(!pendingUnit(material,prior),unitNotice(prior.name));
    prior.disabled=false;
   }else{
    const defaults=masterSuggestion(material);
    requireThat(defaults,'원물의 기록단위와 표시단위 환산을 확인하세요.');
    await masterSave(q,head,d,c,{item:{id,name:material.name,alias:material.name,unit:defaults.unit,
     ...conversionFields(defaults),box:defaults.box,opening:0}});
   }
  }
  else if(kind==='masterSave'){await masterSave(q,head,d,c,a);}
  else if(kind==='masterSuggest'){masterSuggest(head,d);}
  else if(kind==='masterActivate'){masterActivate(head,d);}
  else if(kind==='setup'){
   if(a.item){requireThat(!a.activate&&!a.rows,'품목 추가 요청 확인');await addItem(q,head,d,c,a);}
   else{
    if(a.activate)requireThat(JSON.stringify(a.rows)===JSON.stringify(head.setup)&&head.setup.length,'설정을 먼저 저장하세요.');
    configure(head,d,a.rows,!!a.activate);
   }
  }else if(kind==='retry'){
   await q("UPDATE cf_inventory_outbox SET attempts=0,problem=''");
  }else if(kind==='ack'){
   requireThat(d.drift.length,'변경 없음');head.accepted=d.past;
  }else{
   requireThat(head.active,'품목 설정 후 시작하세요.');
   if(kind==='reset'&&a.restoreReceipts===true){
    requireThat(a.confirmed===true&&!a.fields,'입고 교체를 확인하세요.');
    requireThat(!c.unresolved().length&&!d.blockers.length,'미처리 전표와 입고 단위를 먼저 확인하세요.');
    requireThat(head.adjustments.some(e=>e.kind==='incoming'&&!e.undone),'교체할 수기 입고가 없습니다.');
    // Reuse the same invalidation path as a new receipt, under the write lock.
    await q('INSERT INTO cf_inventory_receipt_rev(day,rev) VALUES($1,1) ON CONFLICT(day) DO UPDATE SET rev=cf_inventory_receipt_rev.rev+1',[head.date]);
    const next=await load(q);
    for(const p of next.data.items)requireThat(!next.calc.netPosition(p).sourceIssue,p.name+' 실사 수량을 먼저 확인하세요.');
    Object.assign(head,next.head);
   }else if(kind==='reset'){
    const labels={opening:'재고',incoming:'입고',wave0:'1차',wave1:'2차',wave2:'3차'};
    requireThat(Array.isArray(a.fields)&&a.fields.length&&a.fields.every(k=>Object.hasOwn(labels,k))&&a.confirmed===true,'초기화할 열을 확인하세요.');
    const fields=[...new Set(a.fields)];
    const changes=c.resetChanges(fields);
    requireThat(changes.length,'이미 0입니다.');
    batch=saveChanges(head,c,changes);
    batch.title='수량 초기화 · '+fields.map(k=>labels[k]).join(', ');
   }
   if(kind==='register'){
    requireThat(!d.blockers.some(x=>x.includes('기록단위 변경')),'원물 단위 확인 필요');
    batch=register(head,d,c,a);
   }
   if(kind==='edit')batch=edit(head,d,c,a);
   if(kind==='undo'){
    batch=head.journal.find(b=>b.id===a.id);
    requireThat(batch&&c.undoBatch(batch),'후속 변경이나 취소 이력을 확인하세요.');
   }
   if(batch){
    head.serial=Math.max(head.serial,batch.id);
    if(kind!=='undo')for(const p of d.items)requireThat(!c.netPosition(p).sourceIssue,p.name+' 전표 정정 후 수량 확인 필요');
    for(const w of new Set(batch.lines.filter(x=>x.w>=0).map(x=>x.w))){
     const job={day:old,w,items:d.items.map(p=>({name:p.name,qty:c.waves(p)[w]}))};
     await q("INSERT INTO cf_inventory_outbox(id,body) VALUES($1,$2) ON CONFLICT(id) DO UPDATE SET body=excluded.body,attempts=0,problem='' ",[old+'-'+w,JSON.stringify(job)]);
    }
   }
   if(kind==='close'){
    requireThat(local||old<=today(),'미래 작업일을 마감할 수 없습니다.');
    requireThat(!d.blockers.length&&!c.unresolved().length&&!d.drift.length,'전표 확인 후 마감하세요.');

    requireThat(!d.outside.length||a.reviewed,'관리 외 품목을 확인하세요.');
    let rows;try{rows=c.rolloverRows()}catch(e){requireThat(false,e.message)}
    const next=c.dayAfter(old),closed=new Date().toISOString();
    const archive={automatic:scheduled,fromDate:old,toDate:next,closedAt:closed,rows,journal:head.journal,receipts:d.purchaseRecords.filter(r=>r.day===old),outside:d.outside};
    head.accepted={...head.accepted,[old]:dayHash(d.purchaseRecords.filter(r=>d.items.some(p=>p.id===r.raw_material_id)),old)};
    await q('INSERT INTO cf_inventory_days(day,closed,totals,body) VALUES($1,$2,$3,$4)',[old,closed,JSON.stringify(Object.fromEntries(rows.map(r=>[r.id,r.ordered]))),JSON.stringify(archive)]);
    head.openings=Object.fromEntries(rows.map(r=>[r.id,r.position.lots.filter(l=>l.qty>0).map(({usedQty,beforeQty,sourceIndex,...lot})=>({...lot,carried:true,carriedFrom:old,carriedOn:next}))]));
    Object.assign(head,{date:next,orders:{},journal:[],adjustments:[]});
   }
  }
  head.revision++;
  await q('INSERT INTO cf_inventory_head(id,body) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET body=excluded.body',[JSON.stringify(head)]);
  await q('INSERT INTO cf_inventory_events(key_id,day,kind,digest,body) VALUES($1,$2,$3,$4,$5)',[a.requestId,old,kind,digest,JSON.stringify({at:new Date().toISOString(),role,input:a,batch})]);
  const result={ok:true,batch:batch?.id};
  if(kind==='edit'&&a.countEditor===true){
   Object.assign(result,{version:currentVersion(),countLayout:head.countLayout??d.countLayout,
    adjustments:head.adjustments,journal:head.journal});
  }
  return result;
 })
}
function dayHash(rows,day){return hash(rows.filter(r=>r.day===day).map(r=>[r.record_id,r.raw_material_id,r.quantity,r.amount,r.unit]))}
async function flushSheet(send=sendGoogle){
 return transaction(async q=>{
  const row=(await q('SELECT * FROM cf_inventory_outbox WHERE attempts<3 ORDER BY id LIMIT 1'))[0];
  if(!row)return;
  const job=JSON.parse(row.body);
  try{
   const response=await send(job);
   if(!response.ok||response.sheet_found===false||response.not_found_names?.length||Number(response.updated)!==job.items.length)throw Error('incomplete');
  }catch(e){
   await q('UPDATE cf_inventory_outbox SET attempts=attempts+1, problem=$1 WHERE id=$2',[e.message==='incomplete'?'시트 이름·품목·반영 건수 확인':'시트 설정 또는 전송 실패',row.id]);return
  }
  await q('DELETE FROM cf_inventory_outbox WHERE id=$1',[row.id])
 })
}
async function sendGoogle(job){
 const {GOOGLE_SYNC_WEBAPP_URL:url,GOOGLE_SYNC_TOKEN:token}=process.env;
 if(!token||!url?.startsWith('https://'))throw Error('config');
 const payload={token,sheet_name:Number(job.day.slice(5,7))+'.'+job.day.slice(-2),target_col:(job.w+1)+'차',add_mode:false,clear_target_first:true,source:'stock-app',sent_at:new Date().toISOString(),items:job.items};
 const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(6000)});
 if(!r.ok)throw Error('sheet');return r.json()
}
module.exports={handle,flushSheet,autoClose}
