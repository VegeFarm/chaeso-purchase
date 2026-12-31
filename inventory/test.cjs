'use strict';
process.env.LOCAL_TEST='1';delete process.env.DATABASE_URL;delete process.env.TEST_DB;
delete process.env.INVENTORY_PASSWORD;process.env.STOCK_API_TOKEN='only-for-test-'.repeat(4);
const {test}=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {db,init}=require('./db'),{handle,flushSheet,autoClose}=require('./service'),seed=require('./seed.json'),create=require('./public/app');
const state=()=>handle('state');
async function cmd(kind,fields={}){
 const d=await state();return {date:d.date,version:d.version,requestId:randomUUID(),...fields}
}
async function post(kind,fields){return handle(kind,await cmd(kind,fields))}
const reg=(w,add,qty)=>({w,add,source:require('node:crypto').randomBytes(32).toString('hex'),lines:[{name:'고수',unit:'kg',qty}]});
const first=async()=> (await handle('stock')).rows[0];
function screen(d,view){
  const html={querySelector(){return null}},el={addEventListener(){},classList:{toggle(){},remove(){}},setAttribute(){},querySelector(){return null}};
  const document={...el,querySelector(){return el},querySelectorAll(){return []},getElementById(id){return id==='app'?html:(id==='stock-search'?null:el)}};
  const fs=require('node:fs'),vm=require('node:vm');
  const ctx={module:{},window:el,document,sessionStorage:{getItem(){}},location:{hash:'#'+view}};
  vm.runInNewContext(fs.readFileSync(__dirname+'/public/inventory-trend.js','utf8')+';'+fs.readFileSync(__dirname+'/public/app.js','utf8'),ctx);
  ctx.module.exports(d);
  return html.innerHTML
 }
test('실사 → 전표 → 수정·취소 → 차수 → 이월',async t=>{
 db.exec(`CREATE TABLE purchase_materials(id INTEGER PRIMARY KEY,name TEXT,unit TEXT,display_unit TEXT,display_factor REAL);
 CREATE TABLE purchase_rules(material_id INTEGER,unit TEXT,multiplier REAL,active INTEGER);
 CREATE TABLE purchase_slips(id INTEGER PRIMARY KEY,number TEXT,day TEXT,cancelled INTEGER,legacy INTEGER);
 CREATE TABLE purchase_lines(id INTEGER PRIMARY KEY,slip_id INTEGER,status TEXT,quantity REAL,unit TEXT,original TEXT,amount REAL);
 CREATE TABLE purchase_records(id INTEGER PRIMARY KEY,day TEXT,material_id INTEGER,line_id INTEGER,quantity REAL,amount REAL);
 INSERT INTO purchase_slips VALUES(1,'A','2026-12-29',0,0);
 INSERT INTO purchase_lines VALUES(1,1,'입력완료',8,'kg','고수',56000);
 INSERT INTO purchase_records VALUES(1,'2026-12-29',1,1,80,56000),(2,'2026-12-27',1,NULL,10,8000)`);

 await init();
 await t.test('연결 전 초기 화면',async()=>{assert.match(screen(await state(),'overview'),/12.29 재고|설정 저장/)});
 const rows=seed.map((s,i)=>{
  db.prepare('INSERT INTO purchase_materials VALUES(?,?,?,?,?)').run(i+1,s.name,i?'kg':'100g','kg',i?1:10);
  return {id:i+1,name:s.name,unit:'kg',alias:s.name,box:1,factor:i?1:0.1}
 });
 await init();
 await t.test('실사 원본 및 음수 이월',async()=>{
  await post('setup',{rows});await post('setup',{rows:(await state()).setup,activate:true});
  const s=await handle('stock');assert.equal(s.rows.length,29);assert.equal(s.rows.filter(x=>x.opening===0).length,seed.filter(x=>x.balance<=0).length);assert.equal(s.rows[0].opening,30);assert.equal(s.rows[8].opening,1);
  assert.equal(s.rows[0].incoming,8);assert.equal(s.rows[0].remaining,38);
  const d=await state(),c=create(d,true);assert.equal(c.netPosition(d.items[0]).value,296000);
 });
 await t.test('화면 생성 및 잔량 초기값',async()=>{
  const d=await state();assert.match(screen(d,'overview'),/stock-remaining-1/);assert.match(screen(d,'detail'),/일자별 매입·판매/);assert.match(screen(d,'mapping'),/단위 변경/);
 });
 await t.test('날짜 통합 정렬과 상품 검색 및 재고표 표시',async()=>{
  const d=await state(),flow=screen(d,'detail'),overview=screen(d,'overview');
  assert.match(flow,/id="stock-side"/);
  assert.doesNotMatch(flow,/data-material-picker|품목별 흐름|data-flow-date/);
  assert.match(flow,/<th>입고수량<\/th><th>판매수량<\/th><th>매입 평균단가/);
  assert.match(flow,/입고일별 잔량/);
  const days=Array.from(flow.matchAll(/data-day="([0-9-]+)"/g),m=>m[1]);
  assert.equal(days.length,7);
  assert.deepEqual(days,[...new Set(days)].sort().reverse());
  assert.doesNotMatch(overview,/선취 목록/);
  assert.match(overview,/value="0.13"/);
  assert(d.items.some(x=>create(d,true).opening(x)===0.125));
 });
 await t.test('이월 재고 15와 새 입고 20 · 주문 및 실사 후 FIFO 원가',async()=>{
  const d=await state(),p=d.items.find(x=>x.id===1);
  d.date='2026-12-30';d.orders[1]=[10,0,0];
  d.openings[1]=[{id:'prev',stockDate:'2026-12-28',qty:15,price:5100,seq:0,carried:true}];
  const receipt=d.purchaseRecords.find(r=>r.raw_material_id===1&&r.day==='2026-12-29');
  d.purchaseRecords=[{...receipt,day:d.date,quantity:200,amount:106000}];
  const c=create(d,true);
  assert.equal(c.remaining(p),25);assert.equal(c.netPosition(p).average,5260);
  c.state.setCell(p,'remaining','23');
  const changes=c.prepareEdits().changes,batch=c.recordManual(changes);
  for(const event of changes[0].events)d.adjustments.unshift({...event,batchId:batch.id});
  assert.equal(c.remaining(p),23);assert.equal(c.netPosition(p).value,121300);
  assert.equal(c.netPosition(p).average,121300/23);
 });
 await t.test('같은 원본 재등록 보호',async()=>{
  const a=reg(0,true,1),b=await post('register',a);
  await assert.rejects(post('register',a),/같은 파일/);await post('undo',{id:b.batch});
 });
 await t.test('5박스 및 원가 복원',async()=>{
  const draft={1:{remainingRaw:'43'}};
  await assert.rejects(post('edit',{draft}),/5박스/);
  const b=await post('edit',{draft,confirmed:true});assert.equal((await first()).remaining,43);
  await post('undo',{id:b.batch});const d=await state();assert.equal(create(d,true).netPosition(d.items[0]).value,296000)
 });
 await t.test('등록 검증·응답 유실·중복 취소',async()=>{
  await assert.rejects(post('register',{...reg(0,true,1),lines:[{name:'고수',unit:'단',qty:'3'}]}),/불일치/);
  const a=await cmd('register',reg(0,true,4));
  const b=await handle('register',a);assert((await handle('register',a)).duplicate);assert.equal((await first()).remaining,34);
  await post('register',reg(1,false,3));await post('undo',{id:b.batch});
  assert.deepEqual((await first()).waves,[0,3,0]);await assert.rejects(post('undo',{id:b.batch}),/후속/);
 });
 await t.test('전체 대체 후 누락 품목 복구',async()=>{
  await post('edit',{draft:{2:{wave0:'4'}}});const b=await post('register',reg(0,false,2));
  assert.equal((await handle('stock')).rows[1].waves[0],0);
  await post('undo',{id:b.batch});assert.equal((await handle('stock')).rows[1].waves[0],4);
 });
 await t.test('동시 등록 충돌·후속 수정 보호',async()=>{
  const a=await cmd('register',reg(2,true,1));const rs=await Promise.allSettled([handle('register',a),handle('register',{...a,requestId:randomUUID()})]);
  assert.equal(rs.filter(r=>r.status==='fulfilled').length,1);const id=rs[0].value.batch;
  await post('edit',{draft:{1:{wave2:'2'}}});await assert.rejects(post('undo',{id}),/후속/);
 });
 await t.test('시트 실패 후 최종값 재전송',async()=>{
  assert((await state()).sheet.length);
  await flushSheet(async()=>({ok:false}));assert.equal((await state()).sheet[0].attempts,1);
  for(let i=0;i<3;i++)await flushSheet(async j=>{assert.equal(j.items.length,29);return {ok:true,updated:29}});
  assert.equal((await state()).sheet.length,0);
 });
 await t.test('미처리 차단·이월·과거 수정 감지',async()=>{
  db.exec("INSERT INTO purchase_lines VALUES(3,1,'확인 필요',1,'kg','미등록',1)");
  await assert.rejects(autoClose('2026-12-30'),/전표/);
  await assert.rejects(post('close'),/전표/);db.exec("UPDATE purchase_lines SET status='미사용제외' WHERE id=3");
  assert((await autoClose('2026-12-29')).skipped);
  assert((await autoClose('2026-12-31')).skipped);
  const saved=db.prepare('SELECT body FROM cf_inventory_head').get().body;
  const results=await Promise.all([autoClose('2026-12-30'),autoClose('2026-12-30')]);
  assert.equal(results.filter(x=>x.ok).length,1);
  assert.equal((await state()).date,'2026-12-30');
  assert.equal((await first()).opening,33);
  assert.equal((await handle('archive',{date:'2026-12-29'})).automatic,true);
  const live=await state();
  assert.equal(live.dates[0].daily[1].remaining,33);
  assert.equal(live.dates[0].daily[2].remaining,-4);
  const next=create(live,true);
  next.state.orders[1]=[10,0,0];
  assert.equal(next.remaining(live.items.find(p=>p.id===1)),23);
  const html=screen(live,'detail');
  assert(html.includes('data-day="2026-12-29"'));
  assert(html.split('data-day="2026-12-30"')[1].split('</tr>')[0].includes('data-sold>10<'));
  assert(html.includes('>23 kg<'));
  db.exec("DELETE FROM cf_inventory_days;DELETE FROM cf_inventory_events WHERE key_id LIKE 'automatic-close-%'");
  db.prepare('UPDATE cf_inventory_head SET body=?').run(saved);
  const a=await cmd('close');await handle('close',a);assert((await handle('close',a)).duplicate);
  assert((await autoClose('2026-12-30')).skipped);
  assert.equal((await first()).opening,33);assert.equal((await handle('stock')).rows[1].opening,0);
  assert.equal((await handle('archive',{date:a.date})).rows.find(x=>x.id===2).remaining,-4);assert.deepEqual((await state()).drift,[]);
  db.exec('UPDATE purchase_records SET amount=55000 WHERE id=1');assert.deepEqual((await state()).drift,[a.date])
 });
 await t.test('로그인 없는 재고 화면과 stock API 인증 분리',async()=>{
  const server=require('node:http').createServer(require('./server')).listen(0,'127.0.0.1');await require('node:events').once(server,'listening');
  try{const url='http://127.0.0.1:'+server.address().port;
   const root=await fetch(url+'/');
   assert.equal(root.status,200);assert.equal(root.headers.get('www-authenticate'),null);
   assert.equal((await fetch(url+'/app.js')).status,200);
   assert.equal((await fetch(url+'/api/state')).status,200);
   assert.equal((await fetch(url+'/api/stock')).status,403);
   const body=JSON.stringify(await cmd('register',reg(0,true,1)));
   const postHeaders={'x-farm':'1','Content-Type':'application/json'};
   const send=(kind,headers)=>fetch(url+'/api/'+kind,{method:'POST',headers,body});
   assert.equal((await send('register',postHeaders)).status,403);
   assert.equal((await fetch(url+'/api/stock',{headers:{Authorization:'Bearer invalid'}})).status,401);
   assert.equal((await fetch(url+'/api/state',{headers:{Authorization:'Bearer invalid'}})).status,401);
   const headers={Authorization:'Bearer '+process.env.STOCK_API_TOKEN};
   assert.equal((await fetch(url+'/api/state',{headers})).status,403);
   assert.equal((await fetch(url+'/api/stock',{headers})).status,200);
   assert.equal((await send('register',{...postHeaders,...headers})).status,200);
   const editBody=JSON.stringify(await cmd('edit',{draft:{1:{wave0:'2'}}}));
   assert.equal((await fetch(url+'/api/edit',{method:'POST',headers:postHeaders,body:editBody})).status,200);
   assert.equal((await first()).waves[0],2);
   assert.equal((await fetch(url+'/api/edit',{method:'POST',headers:{'Content-Type':'application/json'},body:editBody})).status,403);
   const token=process.env.STOCK_API_TOKEN;
   delete process.env.STOCK_API_TOKEN;
   try{assert.equal((await fetch(url+'/api/stock',{headers:{Authorization:'Bearer undefined'}})).status,401)}
   finally{process.env.STOCK_API_TOKEN=token}
  }finally{server.close()}
 });
});

test('보류 품목 및 신규 품목을 운영 중 추가',async t=>{
 db.exec(`DELETE FROM cf_inventory_head; DELETE FROM cf_inventory_days; DELETE FROM cf_inventory_events; DELETE FROM cf_inventory_outbox;
 DELETE FROM purchase_records; DELETE FROM purchase_lines; DELETE FROM purchase_slips;
 INSERT INTO purchase_slips VALUES(10,'B','2026-12-29',0,0),(11,'C','2026-12-30',0,0);
 INSERT INTO purchase_lines VALUES(10,10,'입력완료',5,'kg','바질',50000),(11,11,'입력완료',3,'kg','바질',36000);
 INSERT INTO purchase_records VALUES(10,'2026-12-29',9,10,5,50000),(11,'2026-12-30',9,11,3,36000);
 INSERT INTO purchase_materials VALUES(30,'신규 채소','kg','kg',1),(31,'다른 원물','kg','kg',1);`);
 const config=seed.map((s,i)=>i===0?{name:s.name,id:1,unit:'kg',alias:s.name,box:1,factor:.1}:{name:s.name});
 const basil={name:'바질',id:9,unit:'kg',alias:'바질',box:1,factor:1,opening:4};
 const newItem={name:'신규 채소',id:30,unit:'kg',alias:'신규 채소',box:2,factor:1,opening:2};
 const snapshot=()=>handle('stock');
 await t.test('양수 실사 미연결 보류 및 시작',async()=>{
  await assert.rejects(post('setup',{item:basil}),/시작 후/);
  await post('setup',{rows:config});
  const d=await state();assert.equal(d.setup[8].skip,true);assert.match(screen(d,'mapping'),/미연결 · 보류/);
  await post('setup',{rows:d.setup,activate:true});
  assert.equal((await snapshot()).rows.length,1);
  const html=screen(await state(),'mapping');assert.match(html,/품목 추가/);assert.match(html,/data-add-pending="바질"/);
  assert.equal((await first()).opening,30);
  await post('close',{reviewed:true});
  assert.deepEqual((await state()).drift,[]);
 });
 await t.test('추가 시 현재 입고와 이전 매입 원가 분리, 이전 일자 유지',async()=>{
  const previous=await handle('archive',{date:'2026-12-29'});
  await post('register',reg(0,true,3));
  const before=await state();
  assert.equal((await first()).remaining,27);
  await assert.rejects(post('setup',{item:{...basil,opening:''}}),/수량/);
  const request=await cmd('setup',{item:basil});
  await handle('setup',request);assert.equal((await handle('setup',request)).duplicate,true);
  const after=await state(),c=create(after,true),p=after.items.find(x=>x.id===9);
  assert.equal(c.opening(p),4);assert.equal(c.incoming(p),3);assert.equal(c.remaining(p),7);
  assert.equal(c.netPosition(p).value,76000);
  assert.equal(after.setup[8].addedOn,'2026-12-30');assert.doesNotMatch(screen(after,'mapping'),/data-add-pending="바질"/);
  assert.equal(after.openings[9][0].stockDate,'2026-12-29');
  assert.deepEqual(after.openings[1],before.openings[1]);
  assert.deepEqual(after.orders,before.orders);assert.deepEqual(after.journal,before.journal);
  assert.deepEqual(after.sheet,before.sheet);assert.deepEqual(after.drift,[]);
  assert.deepEqual(await handle('archive',{date:'2026-12-29'}),previous);
  assert.equal(previous.rows.length,1);
  await assert.rejects(post('setup',{item:basil}),/이미/);
  await assert.rejects(post('setup',{item:{...newItem,id:9}}),/이미/);
  await assert.rejects(post('setup',{item:{...newItem,alias:'바질'}}),/중복/);
  await assert.rejects(post('setup',{rows:config}),/시작 설정/);
 });
 await t.test('신규 품목 기초재고·원가 미확인 및 stock 등록, 되돌리기',async()=>{
  await post('setup',{item:newItem});
  const d=await state(),p=d.items.find(p=>p.id===30),c=create(d,true);
  assert.equal(c.opening(p),2);assert.equal(c.netPosition(p).unknownQty,2);
  const previousOrder=(await first()).waves;
  const b=await post('register',{...reg(1,true,1),lines:[{name:'신규 채소',unit:'kg',qty:1}]});
  assert.equal((await snapshot()).rows.find(r=>r.name==='신규 채소').remaining,1);
  await post('undo',{id:b.batch});
  assert.equal((await snapshot()).rows.find(r=>r.name==='신규 채소').remaining,2);
  assert.deepEqual((await first()).waves,previousOrder);
  while((await state()).sheet.length)await flushSheet(async job=>({ok:true,updated:job.items.length}));
  await post('close',{reviewed:true});
  assert.equal((await snapshot()).rows.find(r=>r.name==='바질').opening,7);
  assert.equal((await snapshot()).rows.find(r=>r.name==='신규 채소').opening,2);
  assert.equal((await snapshot()).rows.find(r=>r.name==='고수').opening,27);
  assert.deepEqual((await state()).drift,[]);
  db.exec("UPDATE purchase_records SET amount=51000 WHERE id=10"); // before basil was managed
  assert.deepEqual((await state()).drift,[]);
  db.exec("UPDATE purchase_records SET amount=37000 WHERE id=11"); // managed day
  assert.deepEqual((await state()).drift,['2026-12-30']);
 });
});

test('재고수정 전용 목록과 남은수량 저장',async t=>{
 db.exec(`DELETE FROM cf_inventory_head; DELETE FROM cf_inventory_days; DELETE FROM cf_inventory_events; DELETE FROM cf_inventory_outbox;
 DELETE FROM purchase_records; DELETE FROM purchase_lines; DELETE FROM purchase_slips;`);
 const rows=seed.map((s,i)=>[0,5,12].includes(i)?{id:i+1,name:s.name,unit:'kg',box:1,factor:i?1:.1}:{name:s.name});
 await post('setup',{rows});await post('setup',{rows:(await state()).setup,activate:true});
 const save=fields=>post('edit',{countEditor:true,...fields});
 const item={id:30,name:'신규 채소',alias:'신규 채소',unit:'kg',quantityPerStock:1,opening:0};
 const initial=(await state()).countLayout;
 const verifyResponse=async result=>{
  const d=await state();
  for(const k of ['version','countLayout','adjustments','journal'])assert.deepEqual(result[k],d[k],k);
  return d;
 };
 await t.test('저장 전 기존 DB에 기본 33개 표시 · 신규 재고는 자동 추가하지 않음',async()=>{
  assert.deepEqual(initial,('고수 공심채 그린빈 당귀잎 딜 라디치오 적환 로즈마리 로케트 모듬쌈 바질 로즈잎 비타민 쌈샐러리 쌈배추 애플민트 와일드 잎로메인 적겨자 적근대 적양파 적치커리 청경채 청치커리 케일 타임 통로메인 향나물 뉴그린 처빌 차이브 세이지 시금치').split(' '));
  assert.deepEqual((await state()).countDefaults,initial);
  await assert.rejects(save({countLayout:[item.name]}),/등록된 품목/);
  await post('masterSave',{item});
  assert.deepEqual((await state()).countLayout,initial);
 });
 await t.test('목록만 저장하면 변경 이력·실사·시트 불변, 중복 요청과 버전 충돌 보호',async()=>{
  const countLayout=['적환',item.name,'고수','쌈배추','딜'];
  const before=await state(),request=await cmd('edit',{countEditor:true,countLayout});
  const result=await handle('edit',request),after=await verifyResponse(result);
  assert.equal(result.batch,undefined);assert.deepEqual(after.countLayout,countLayout);
  assert.notEqual(after.version,before.version);
  for(const k of ['items','setup','openings','orders','journal','adjustments','serial','sheet'])assert.deepEqual(after[k],before[k],k);
  assert.deepEqual(await handle('edit',request),{ok:true,duplicate:true});
  await assert.rejects(handle('edit',{...request,requestId:randomUUID(),countLayout:[]}),/바뀌었습니다/);
  assert.equal((await state()).version,after.version);
 });
 await t.test('기본 이름·재고표 별칭 중복과 잘못된 입력 거절',async()=>{
  const before=await state();
  for(const countLayout of [null,{},'고수',[1],[' '],['<고수>'],['임의 상품'],['고수',' 고수 '],['적환','래디쉬'],['쌈추','쌈배추']]){
   await assert.rejects(save({countLayout}),{status:409});
  }
  for(const row of [{wave0:'1'},{opening:'1',remainingRaw:'32'},{remainingRaw:'1',remainingDelta:3},{remainingRaw:true},{remainingRaw:'  '}]){
   await assert.rejects(save({countLayout:[],draft:{1:row}}),/남은수량만/);
  }
  await assert.rejects(save({draft:{5:{remainingRaw:'1'}}}),/품목 오류/);
  assert.equal((await state()).version,before.version);
 });
 await t.test('목록·수량 동시 저장은 전체 성공 또는 전체 취소, 기존 주문 및 원본 보존',async()=>{
  await post('register',reg(0,true,2));
  const before=await state(),countLayout=[item.name,'고수','적환','쌈배추'];
  const draft={1:{remainingRaw:'-0.25'},6:{remainingRaw:1.25}};
  await assert.rejects(save({countLayout,draft}),/5박스/);
  assert.deepEqual((await state()).countLayout,before.countLayout);
  assert.equal((await first()).remaining,28);
  const result=await save({countLayout,draft,confirmed:true}),after=await verifyResponse(result);
  assert.deepEqual(after.countLayout,countLayout);
  assert.equal((await first()).remaining,-.25);
  assert.equal((await handle('stock')).rows.find(p=>p.name==='래디쉬').remaining,1.25);
  assert.equal(after.journal.length,before.journal.length+1);
  for(const k of ['openings','orders','sheet','purchaseRecords'])assert.deepEqual(after[k],before[k],k);
  await post('undo',{id:result.batch});
  assert.equal((await first()).remaining,28);assert.deepEqual((await state()).countLayout,countLayout);
  const updated=await save({draft:{1:{remainingRaw:'27.75'}}});
  await verifyResponse(updated);
  assert.equal((await first()).remaining,27.75);
 });
 await t.test('기존 배치의 미사용 품목 유지 · 전체 삭제 및 이월 · 삭제한 기본 품목 복원',async()=>{
  await post('masterSave',{manage:true,disable:true,item});
  const countLayout=['딜',item.name];
  await save({countLayout});
  assert.deepEqual((await state()).countLayout,countLayout);
  await save({countLayout:[]});
  await assert.rejects(save({countLayout}),/등록된 품목/);
  await post('close');
  const after=await state();
  assert.deepEqual(after.countLayout,[]);assert.deepEqual(after.countDefaults,initial);
  assert.equal((await first()).opening,27.75);
  const normal=await post('edit',{countLayout:['딜']});
  assert.deepEqual(Object.keys(normal).sort(),['batch','ok']);
  assert.deepEqual((await state()).countLayout,['딜']);
 });
});

test('매입 원물 자동 설정, 정확한 나눗셈 및 운영 변경 감지',async t=>{
 db.exec(`DELETE FROM cf_inventory_head; DELETE FROM cf_inventory_days; DELETE FROM cf_inventory_events; DELETE FROM cf_inventory_outbox;
 DELETE FROM purchase_records; DELETE FROM purchase_lines; DELETE FROM purchase_slips;
 UPDATE purchase_materials SET unit='100g',display_unit='kg',display_factor=10 WHERE id=1;
 UPDATE purchase_materials SET unit='통',display_unit='BOX',display_factor=12 WHERE id=2;
 UPDATE purchase_materials SET unit='BOX',display_unit='kg',display_factor=.25 WHERE id=3;
 UPDATE purchase_materials SET unit='kg',display_unit=NULL,display_factor=NULL WHERE id=4;
 UPDATE purchase_materials SET unit='',display_unit=NULL,display_factor=NULL WHERE id=5;
 INSERT INTO purchase_slips VALUES(20,'AUTO','2026-12-29',0,0);
 INSERT INTO purchase_lines VALUES(20,20,'입력완료',1,'BOX','공심채',12000);
 INSERT INTO purchase_records VALUES(20,'2026-12-29',2,20,12,12000),(21,'2026-12-28',2,NULL,12,12000);`);
 await t.test('기록단위·표시단위·BOX 환산 추천',async()=>{
  const d=await state(),m=id=>d.materials.find(r=>r.id===id);
  assert.deepEqual(m(1).suggestion,{unit:'kg',factor:.1,divisor:10,box:null});
  assert.deepEqual(m(2).suggestion,{unit:'BOX',factor:.08333333,divisor:12,box:1});
  assert.deepEqual(m(3).suggestion,{unit:'kg',factor:4,divisor:.25,box:4});
  assert.deepEqual(m(4).suggestion,{unit:'kg',factor:1,divisor:1,box:null});
  assert.equal(m(5).suggestion,null);
  assert.match(screen(d,'mapping'),/같은 이름·단위 찾기/);
 });
 await t.test('화면 자동 입력 이벤트와 수동 수정 유지',async()=>{
  const d=await state(),events={};
  const field=v=>{let value=String(v||'');return {get value(){return value},set value(x){value=String(x)},placeholder:''}};
  const rows=d.seed.map(s=>{
   const fields={id:field(''),unit:field(''),quantityPerStock:field(''),box:field(''),alias:field(s.name)},status={textContent:''};
   return {dataset:{},classList:{add(){}},querySelector(sel){
    if(sel==='select')return fields.id;
    if(sel==='[data-config-status]')return status;
    const name=sel.match(/name="?([a-zA-Z]+)"?/)?.[1];return fields[name];
   }}
  });
  const html={querySelector(){return null}},el={addEventListener(){},classList:{toggle(){},remove(){}},setAttribute(){},querySelector(){return null}};
  const document={...el,addEventListener(k,fn){(events[k]??=[]).push(fn)},querySelector(){return el},querySelectorAll(sel){return sel==='[data-config]'?rows:[]},getElementById(id){return id==='app'?html:(id==='stock-search'?null:el)}};
  const fs=require('node:fs'),vm=require('node:vm');
  const ctx={module:{},window:el,document,sessionStorage:{getItem(){}},location:{hash:'#mapping'}};
  vm.runInNewContext(fs.readFileSync(__dirname+'/public/inventory-trend.js','utf8')+';'+fs.readFileSync(__dirname+'/public/app.js','utf8'),ctx);
  ctx.module.exports(d);
  const suggestButton={dataset:{action:'suggest'},hasAttribute(){return false}};
  const click=()=>events.click[0]({target:{closest(){return suggestButton}}});
  const fieldAt=(i,n)=>rows[i].querySelector('[name="'+n+'"]');
  click();
  assert.equal(fieldAt(0,'unit').value,'kg');assert.equal(fieldAt(0,'quantityPerStock').value,'10');
  assert.equal(fieldAt(0,'box').value,'');
  assert.equal(fieldAt(1,'unit').value,'BOX');assert.equal(fieldAt(1,'quantityPerStock').value,'12');assert.equal(fieldAt(1,'box').value,'1');
  assert.equal(fieldAt(4,'id').value,''); // unit not configured
  fieldAt(0,'box').value='4';click();assert.equal(fieldAt(0,'box').value,'4');
  fieldAt(1,'unit').value='통';
  events.change[0]({target:{name:'unit',closest(){return rows[1]}}});
  assert.equal(fieldAt(1,'quantityPerStock').value,'1');assert.equal(fieldAt(1,'box').value,'12');
 });
 await t.test('자동 제안과 수동 선택 저장·실제 입고에 정확한 환산',async()=>{
  const rows=seed.map((s,i)=>i===0?{name:s.name,id:1,unit:'100g',quantityPerStock:1,box:10}:i===1?{name:s.name,id:2,unit:'BOX',quantityPerStock:12,box:1,auto:true}:{name:s.name});
  await post('setup',{rows});
  let d=await state();assert.equal(d.setup[0].unit,'100g');assert.equal(d.setup[0].factor,1);assert.equal(d.setup[1].divisor,12);
  // Old saved settings can be submitted again without losing metadata.
  const saved=d.setup;
  await post('setup',{rows:d.setup});d=await state();assert.deepEqual(d.setup,saved);
  await post('setup',{rows:d.setup,activate:true});
  d=await state();const c=create(d,true),p=d.items.find(x=>x.id===2);
  assert.equal(c.incoming(p),1);assert.equal(c.netPosition(p).value,12000);assert.equal(c.latestPurchaseCost(p).stockPrice,12000);
  assert.equal(c.agedStockQuantity(p),0);
 });
 await t.test('원물관리 표시단위 변경 감지·저장된 환산값 유지',async()=>{
  db.exec("UPDATE purchase_materials SET display_factor=24 WHERE id=2");
  const d=await state(),c=create(d,true),p=d.items.find(x=>x.id===2);
  assert.deepEqual(d.mappingNotices,['공심채']);
  assert.equal(d.setup[1].divisor,12);assert.equal(c.incoming(p),1);
  assert.equal(c.netPosition(p).value,12000);
  assert.match(screen(d,'mapping'),/원물 변경 확인/);
 });
 await t.test('기존 1.0.2 환산값 자동 변경 방지',async()=>{
  const head=JSON.parse(db.prepare('SELECT body FROM cf_inventory_head WHERE id=1').get().body);
  delete head.setup[1].purchaseBasis;delete head.setup[1].divisor;delete head.setup[1].quantityPerStock;head.setup[1].factor=.08333333;
  db.prepare('UPDATE cf_inventory_head SET body=? WHERE id=1').run(JSON.stringify(head));
  const d=await state();
  assert.equal(d.setup[1].factor,.08333333);assert.equal(d.setup[1].divisor,undefined);
  const stored=JSON.parse(db.prepare('SELECT body FROM cf_inventory_head WHERE id=1').get().body);
  assert.equal(stored.setup[1].purchaseBasis.quantityPerDisplay,24);
  db.exec("UPDATE purchase_materials SET display_factor=36 WHERE id=2");
  assert.deepEqual((await state()).mappingNotices,['공심채']);
 });
});

test('1.0.4 입력 방향 변경과 이전 곱셈형 설정 호환',async t=>{
 db.exec(`DELETE FROM cf_inventory_head; DELETE FROM cf_inventory_days; DELETE FROM cf_inventory_events; DELETE FROM cf_inventory_outbox;
 DELETE FROM purchase_records; DELETE FROM purchase_lines; DELETE FROM purchase_slips;
 UPDATE purchase_materials SET unit='단',display_unit='BOX',display_factor=10 WHERE id=1;
 UPDATE purchase_materials SET unit='통',display_unit='BOX',display_factor=12 WHERE id=2;
 UPDATE purchase_materials SET unit='kg',display_unit=NULL,display_factor=NULL WHERE id=3;
 INSERT INTO purchase_slips VALUES(40,'CHECK','2026-12-29',0,0);
 INSERT INTO purchase_lines VALUES(40,40,'입력완료',80,'단','고수',80000),(41,40,'입력완료',12,'통','공심채',12000),(42,40,'입력완료',3,'kg','그린빈',9000);
 INSERT INTO purchase_records VALUES(40,'2026-12-29',1,40,80,80000),(41,'2026-12-29',2,41,12,12000),(42,'2026-12-29',3,42,3,9000),(43,'2026-12-28',3,NULL,3,9000);`);
 await t.test('기존 저장값을 화면에서 역수로 변경하되 재저장 시 보존',async()=>{
  const rows=seed.map((s,i)=>i===0?{name:s.name,id:1,unit:'단',factor:1,box:10}:i===1?{name:s.name,id:2,unit:'BOX',factor:.08333333,box:1}:{name:s.name});
  await post('setup',{rows});
  // Simulate pre-1.0.3 multiplier-only setup (no exact divisor).
  const old=JSON.parse(db.prepare('SELECT body FROM cf_inventory_head WHERE id=1').get().body);
  delete old.setup[1].divisor;
  db.prepare('UPDATE cf_inventory_head SET body=? WHERE id=1').run(JSON.stringify(old));
  const prior=await state(),c=create(prior,true);
  const p=prior.items.find(x=>x.id===2);
  const incoming=c.incoming(p),value=c.netPosition(p).value;
  assert.equal(incoming,.99999996);
  const html=screen(prior,'mapping');
  assert.match(html,/재고단위당 수량/);assert.match(html,/name="quantityPerStock"[^>]+value="12\.00000048"/);
  const uiRows=prior.setup.map(x=>x.id?{...x,quantityPerStock:Number((1/x.factor).toFixed(8)),auto:false}:x);
  await post('setup',{rows:uiRows});
  const after=await state();assert.deepEqual(after.setup,prior.setup);
  assert.equal(create(after,true).incoming(after.items.find(x=>x.id===2)),incoming);
  assert.equal(create(after,true).netPosition(after.items.find(x=>x.id===2)).value,value);
 });
 await t.test('직접 입력한 재고단위당 수량 3으로 정확히 계산',async()=>{
  const d=await state(),rows=d.setup.map((x,i)=>i===2?{name:x.name,id:3,unit:'팩',quantityPerStock:3,box:2}:x);
  await post('setup',{rows});
  const saved=await state();assert.equal(saved.setup[2].divisor,3);
  assert.equal(saved.setup[2].factor,1/3);
  assert.equal(saved.setup[2].quantityPerStock,3);
  await post('setup',{rows:saved.setup,activate:true});
  const cur=await state(),c=create(cur,true),p=cur.items.find(x=>x.id===3);
  assert.equal(c.incoming(p),1);assert.equal(c.latestPurchaseCost(p).stockPrice,9000);
  assert.equal((await first()).remaining,110); // 30단 + 80단
 });
 await t.test('운영 중 신규 품목 나눗셈 설정 및 단위 검증',async()=>{
  await assert.rejects(post('setup',{item:{name:'당귀잎',id:4,unit:'kg',quantityPerStock:0,box:1,opening:0}}),/재고단위당 수량/);
  await assert.rejects(post('setup',{item:{name:'당귀잎',id:4,unit:'kg',quantityPerStock:2,box:1,opening:0}}),/동일 단위/);
  await post('setup',{item:{name:'당귀잎',id:4,unit:'kg',quantityPerStock:1,box:1,opening:2}});
  assert.equal((await snapshotFallback()).rows.find(x=>x.name==='당귀잎').remaining,2);
  // Existing quantities, and multiplier-only legacy precision remain unchanged.
  assert.equal((await first()).remaining,110);
  const d=await state();assert.equal(d.setup[1].factor,.08333333);assert.equal(d.setup[1].divisor,undefined);
 });
});
function snapshotFallback(){return handle('stock')}

test('통합 원물관리 설정·시작·추가 및 기존 재고 보존', async t=>{
 db.exec(`DELETE FROM cf_inventory_head; DELETE FROM cf_inventory_days; DELETE FROM cf_inventory_events; DELETE FROM cf_inventory_outbox;
 UPDATE purchase_materials SET unit='단',display_unit='BOX',display_factor=10 WHERE id=1;
 UPDATE purchase_materials SET unit='kg',display_unit=NULL,display_factor=NULL WHERE id=2;
 INSERT INTO purchase_materials VALUES(1001,'신규품목','kg',NULL,NULL);`);
 await t.test('같은 이름 자동 연결 및 실제 시트 단위로 수정',async()=>{
  await post('masterSuggest',{});let m=await handle('masterState');
  assert.equal(m.setup.find(x=>x.name==='고수').quantityPerStockUI,1);assert.equal(m.setup.find(x=>x.name==='고수').box,10);
  await post('masterSave',{item:{id:1,name:'고수',unit:'단',alias:'고수',quantityPerStock:1,box:10}});
  m=await handle('masterState');assert.equal(m.setup.find(x=>x.name==='고수').quantityPerStockUI,1);
  assert.equal(m.setup.find(x=>x.name==='고수').box,10);
  await post('masterSave',{item:{id:1001,name:'신규품목',unit:'kg',box:2,quantityPerStock:1,opening:4}});
  assert.equal((await handle('masterState')).setup.find(x=>x.id===1001).initialQty,4);
  await post('masterSave',{disable:true,item:{id:1001}});
  assert.ok(!(await handle('masterState')).setup.some(x=>x.id===1001));
  await post('masterSave',{item:{id:1001,name:'신규품목',unit:'kg',box:2,quantityPerStock:1,opening:4}});
 });
 await t.test('기존 실사 잔량 및 신규 기초재고를 시작하고 기존 단위·수량 보존',async()=>{
  await post('masterSave',{disable:true,item:{id:2}});
  await post('masterActivate',{});
  const s=await handle('stock');assert.equal(s.rows.find(x=>x.name==='고수').opening,30);assert.equal(s.rows.find(x=>x.name==='신규품목').opening,4);
  await assert.rejects(post('masterSave',{disable:true,item:{id:1}}),/이력 보호/);
  await post('masterSave',{item:{id:2,name:'공심채',unit:'kg',box:1,quantityPerStock:1,opening:2}});
  const after=await handle('stock');assert.deepEqual(after.rows.find(x=>x.name==='고수'),s.rows.find(x=>x.name==='고수'));
  assert.equal(after.rows.find(x=>x.name==='공심채').opening,2);
 });
});
test('BOX 규칙이 일치할 때만 기록단위로 추천하고 저장된 예외 유지',async()=>{
 const before=(await handle('masterState')).setup;
 db.exec("UPDATE purchase_materials SET unit='통',display_unit=NULL,display_factor=NULL WHERE id=3; INSERT INTO purchase_rules VALUES(3,'BOX',12,1),(3,'BOX',8,0),(3,'kg',6,1)");
 const get=async()=> (await handle('masterState')).materials.find(m=>m.id===3);
 assert.deepEqual((await get()).suggestion,{unit:'통',divisor:1,factor:1,box:12});
 db.exec("INSERT INTO purchase_rules VALUES(3,'박스',8,1)");
 assert.equal((await get()).masterBoxConflict,true);
 assert.equal((await get()).suggestion.box,null);
 assert.deepEqual((await handle('masterState')).setup,before);
});
test('박스 미등록 kg 연결·100g 환산·기초잔량·실사·취소',async()=>{
 db.exec(`DELETE FROM cf_inventory_head; DELETE FROM cf_inventory_days; DELETE FROM cf_inventory_events; DELETE FROM cf_inventory_outbox;
 UPDATE purchase_materials SET name='기존'||id WHERE name IN ('로즈마리','바질');
 INSERT INTO purchase_materials VALUES(2001,'로즈마리','100g','kg',10),(2002,'바질','kg',NULL,NULL);
 INSERT INTO purchase_lines VALUES(2001,40,'입력완료',66,'100g','로즈마리',66000);
 INSERT INTO purchase_records VALUES(2001,'2026-12-29',2001,2001,66,66000);`);
 await post('masterSave',{item:{id:1,name:'고수',alias:'고수',unit:'단',quantityPerStock:1,box:10}});
 const old=(await state()).setup[0];
 await post('masterSuggest',{});
 assert.deepEqual((await state()).setup[0],old);
 await post('masterActivate',{});
 const rows=(await handle('stock')).rows,r=rows.find(x=>x.name==='로즈마리');
 assert.equal(r.unit,'kg');assert.equal(r.opening,6.6);assert.equal(r.incoming,6.6);assert.equal(r.remaining,13.2);
 assert.equal(rows.find(x=>x.name==='바질').opening,1);
 const a=await post('edit',{draft:{2001:{remainingRaw:'25'}}});
 assert.equal((await state()).adjustments[0].boxDelta,null);
 await post('undo',{id:a.batch});
 assert.equal((await handle('stock')).rows.find(x=>x.name==='로즈마리').remaining,13.2);
});
test('선택 차수 초기화·전체 초기화 및 역순 복구',async()=>{
 const base=await state();
 await post('edit',{draft:{2001:{wave0:'1',wave1:'2',wave2:'3',remainingRaw:'5'}}});
 const before=await handle('stock');
 const one=await post('reset',{confirmed:true,fields:['wave0']});
 assert.deepEqual((await handle('stock')).rows.find(x=>x.id===2001||x.name==='로즈마리').waves,[0,2,3]);
 const all=await post('reset',{confirmed:true,fields:['opening','incoming','wave0','wave1','wave2']});
 for(const r of (await handle('stock')).rows)assert.deepEqual([r.opening,r.incoming,r.ordered,r.remaining],[0,0,0,0]);
 assert.deepEqual((await state()).purchaseRecords,base.purchaseRecords);
 await post('undo',{id:all.batch});await post('undo',{id:one.batch});
 assert.deepEqual((await handle('stock')).rows,before.rows);
});
test('재고 단위 변경과 재고 금액 보존',async()=>{
 const d=await state();
 const before=create(d,true).netPosition(d.items.find(p=>p.id===2002));
 await post('masterSave',{manage:true,item:{id:2002,alias:'바질테스트',unit:'100g',quantityPerStock:0.1}});
 const next=await state(),p=next.items.find(p=>p.id===2002);
 assert.equal(create(next,true).opening(p),10);
 assert.equal(create(next,true).netPosition(p).value,before.value);
 await assert.rejects(post('masterSave',{manage:true,disable:true,item:{id:2002}}),/기초재고/);
 await assert.rejects(post('masterSave',{manage:true,item:{id:2001,unit:'100g',quantityPerStock:1}}),/당일/);
});
test('재고 미사용·복원',async()=>{
 db.exec("INSERT INTO purchase_materials VALUES(2999,'새원물','kg',NULL,NULL)");
 const item={id:2999,name:'새원물',alias:'새원물',unit:'kg',quantityPerStock:1,opening:0};
 await post('masterSave',{item});
 await post('masterSave',{manage:true,disable:true,item});
 assert(!(await state()).items.some(p=>p.id===2999));
 await post('masterSave',{manage:true,item});assert((await state()).items.some(p=>p.id===2999));
});
test('시트 전송 대기 중 확정, 미전송 내역 보존',async()=>{
 const d=await state();assert(d.sheet.length);
 await post('close',{reviewed:true});
 assert.deepEqual((await state()).sheet,d.sheet);
});
test('미전송 내역이 있어도 다음 날 자동 확정 가능',async()=>{
 const d=await state();assert(d.sheet.length>0);
 const result=await autoClose(create(d,true).dayAfter(d.date));
 assert(result.ok);assert.deepEqual((await state()).sheet,d.sheet);
});
test('확정과 되돌리기 및 초기화 버튼, 시트 경고 숨김',async()=>{
 const html=screen(await state(),'overview');
 assert.match(html,/수량 초기화/);assert.match(html,/되돌리기/);
 assert.match(html,/수정 저장[\s\S]*data-action="rollover">확정/);
 assert.doesNotMatch(html,/시트 재시도|상태 갱신|data-action="rollover-history"/);
});
test('그래프 주문량 수치 표기와 눈금 범위',()=>{
 const src=require('node:fs').readFileSync(__dirname+'/public/inventory-trend.js','utf8');
 const ctx={window:{}};
 require('node:vm').runInNewContext(src.replace('window.InventoryTrend={render,mount}','window.InventoryTrend={quantityLimit,amount}'),ctx);
 const {quantityLimit,amount}=ctx.window.InventoryTrend;
 for(const [v,n] of [[20.28571429,25],[13.678,15],[5,5],[2.125,2.5],[0.356,0.4]])assert.equal(quantityLimit(v),n);
 assert.equal(amount(20.28571429),'20.29');
});
test('사용 규칙만 등록 · 같은 원물 중복 방지 · 해제와 복원',async()=>{
 db.exec("INSERT INTO purchase_materials VALUES(3101,'신선채소','kg',NULL,NULL),(3102,'제외품','kg',NULL,NULL); INSERT INTO purchase_rules VALUES(3101,'BOX',2,TRUE),(3101,'kg',1,TRUE),(3102,'kg',1,FALSE)");
 const toggle=(id,enable)=>post('masterToggle',{id,enable});
 await assert.rejects(toggle(3102,true),/사용 중인/);
 await toggle(3101,true);
 await assert.rejects(toggle(3101,true),/이미 변경/);
 const active=()=>state().then(d=>d.items.filter(p=>p.id===3101).length);
 assert.equal(await active(),1);
 await toggle(3101,false);assert.equal(await active(),0);
 await toggle(3101,true);assert.equal(await active(),1);
});
test('부족 목록 가나다순 · 단위 없이 소수 두 자리 · 기존 순서 무시',async()=>{
 const d=await state();d.displayOrder=[3101,2002];
 for(const p of d.items)d.orders[p.id]=[0,0,0];
 const c=create(d,true);
 for(const [id,n] of [[3101,1.235],[2002,3]])d.orders[id]=[c.opening(d.items.find(x=>x.id===id))+n,0,0];
 assert.equal(c.shortageText(),'바질 - 3\n신선채소 - 1.24');
 const html=screen(d,'overview');assert.doesNotMatch(html,/품목 순서/);
 assert.match(html,/부족상품 보기/);
});

test('상품 환산관리와 재고 연동 · 기존 재고 보호',async t=>{
 const oldFlag=process.env.SHARED_RULES_ENABLED;
 process.env.SHARED_RULES_ENABLED='1';
 t.after(()=>{if(oldFlag==null)delete process.env.SHARED_RULES_ENABLED;else process.env.SHARED_RULES_ENABLED=oldFlag});
 // The entire suite runs exclusively against the in-memory SQLite database.
 db.exec(`DELETE FROM cf_inventory_head; DELETE FROM cf_inventory_days; DELETE FROM cf_inventory_events; DELETE FROM cf_inventory_outbox;
 DELETE FROM purchase_materials; DELETE FROM purchase_rules; DELETE FROM purchase_slips; DELETE FROM purchase_lines; DELETE FROM purchase_records;
 CREATE TABLE purchase_shared_units(material_id INTEGER PRIMARY KEY,config TEXT NOT NULL);
 INSERT INTO purchase_materials VALUES(1,'방울토마토','kg','BOX',4.5),(2,'고수','단','BOX',10),(3,'통로메인','BOX','BOX',1),
  (4,'양송이','kg','BOX',2),(5,'아보카도','개','BOX',30),(6,'단위대기','kg',NULL,NULL),(7,'허브','100g','kg',10);
 INSERT INTO purchase_rules VALUES(1,'BOX',4.5,TRUE),(2,'BOX',10,TRUE),(3,'BOX',1,TRUE),(4,'BOX',2,TRUE),(5,'BOX',30,TRUE),(6,'KG',1,TRUE),(7,'KG',10,TRUE);
 INSERT INTO purchase_slips VALUES(1,'A','2026-12-29',0,0);
 INSERT INTO purchase_lines VALUES(1,1,'입력완료',1,'BOX','방울토마토',27000),(2,1,'입력완료',1,'BOX','고수',30000),
  (3,1,'입력완료',4,'KG','통로메인',50000),(4,1,'입력완료',1,'BOX','양송이',20000),
  (5,1,'입력완료',1,'BOX','아보카도',30000),(7,1,'입력완료',2,'KG','허브',22000);
 INSERT INTO purchase_records VALUES(1,'2026-12-29',1,1,4.5,27000),(2,'2026-12-29',2,2,5,30000),
  (3,'2026-12-29',3,3,2,50000),(4,'2026-12-29',4,4,2,20000),(5,'2026-12-29',5,5,30,30000),(7,'2026-12-29',7,7,20,22000)`);
 const set=(id,unit,grams,divisor,box,sales={})=>db.prepare('INSERT OR REPLACE INTO purchase_shared_units VALUES(?,?)').run(id,JSON.stringify({unit,grams,divisor,box,sales}));
 const toggle=(id,enable=true)=>post('masterToggle',{id,enable});
 const pos=async id=>{const d=await state(),c=create(d,true);return c.netPosition(d.items.find(x=>x.id===id))};
 const order=lines=>({...reg(0,true,1),lines});
 const change=id=>post('masterApplyUnit',{id});
 const getLink=async id=>(await handle('masterState')).setup.find(x=>x.id===id);
 const row=async name=>(await handle('stock')).rows.find(x=>x.name===name);
 set(1,'팩',500,0.5,9);set(2,'단',350,1,10);set(3,'박스',2000,1,1,{통:200});
 set(5,'개',null,1,30);set(6,'팩',500,null,null);set(7,'kg',1000,10,null);
 await t.test('신규 등록 · 4.5kg 9팩, 고수 실입고 5단, 통로메인 2박스, 100g·개 단위 보존',async()=>{
  assert.equal((await handle('masterState')).materials.find(m=>m.id===6).suggestion.unit,'kg');
  await assert.rejects(toggle(4),/상품 환산관리/);
  await assert.rejects(toggle(6),/상품 환산관리/);
  set(4,'kg',1000,1,2);set(6,'kg',1000,1,null);
  for(const id of [1,2,3,4,5,6,7])await toggle(id);
  await post('masterActivate',{});
  assert.equal((await row('방울토마토')).incoming,9);assert.equal((await pos(1)).average,3000);
  assert.equal((await row('고수')).incoming,5);assert.equal((await pos(2)).lots.find(l=>l.lineId===2||l.qty===5)?.price,6000);
  assert.equal((await row('아보카도')).incoming,30);assert.equal((await row('허브')).incoming,2);
  assert.equal((await row('통로메인')).unit,'BOX');assert.equal((await row('통로메인')).incoming,2);
  const before=(await row('통로메인')).remaining;
  await post('register',order([{name:'방울토마토',unit:'팩',qty:6},{name:'통로메인',unit:'박스',qty:1.55}]));
  assert.equal((await row('방울토마토')).remaining,3);assert.equal((await pos(1)).value,9000);
  assert.equal((await row('통로메인')).remaining,Number((before-1.55).toFixed(8)));
 });
 await t.test('stock의 작업일·버전 누락 및 규칙 변경 중 등록 경합 차단',async()=>{
  const input=await cmd('register',order([{name:'방울토마토',unit:'팩',qty:1}]));
  const original=await row('방울토마토');
  for(const wrong of [{date:null},{date:undefined},{date:''},{date:'2026-12-28'},{version:undefined}]){
   await assert.rejects(handle('register',{...input,...wrong},'stock'),/새로고침/);
  }
  const winner=await cmd('register',order([{name:'방울토마토',unit:'팩',qty:1}]));
  const changes=await Promise.allSettled([handle('register',winner,'stock'),handle('register',input,'stock')]);
  assert.equal(changes.filter(r=>r.status==='fulfilled').length,1);
  assert.match(changes.find(r=>r.status==='rejected').reason.message,/새로고침/);
  assert.equal((await row('방울토마토')).remaining,original.remaining-1);
  await post('undo',{id:changes.find(r=>r.status==='fulfilled').value.batch});
  assert.deepEqual(await row('방울토마토'),original);
 });
 await t.test('과거 화면과 같은 단위라도 바뀐 통당 중량은 재확인',async()=>{
  const before=await cmd('register',order([{name:'통로메인',unit:'박스',qty:1}]));
  set(3,'박스',2000,1,1,{통:210});
  await assert.rejects(handle('register',before),/새로고침/);
  assert.equal((await getLink(3)).unitChange,null);
 });
 await t.test('기존 kg 자동 변경 없음 · 당일 입고·주문 시 전환 보류',async()=>{
  set(4,'팩',500,0.5,4);
  const p=await getLink(4);
  assert.equal(p.unit,'kg');assert.equal(p.unitChange.unit,'팩');assert.equal(p.unitChange.divisor,0.5);
  assert.equal((await row('양송이')).incoming,2);
  assert.match(screen(await state(),'overview'),/재고 상품관리에서 새 기준/);
  await assert.rejects(post('register',order([{name:'양송이',unit:'팩',qty:1}])),/재고 상품관리/);
  await assert.rejects(change(4),/당일/);
  set(1,'팩',250,0.25,18);
  await assert.rejects(post('register',order([{name:'방울토마토',unit:'팩',qty:1}])),/재고 상품관리/);
  await assert.rejects(post('register',{...order([{name:'허브',unit:'kg',qty:1}]),add:false}),/재고 상품관리/);
  set(1,'팩',500,0.5,9);
 });
 await t.test('마감 다음날 적용 · 수량과 단가 변환, 재고 원가 및 과거 마감 기록 유지',async()=>{
  const before=await pos(4);
  db.exec(`INSERT INTO purchase_slips VALUES(2,'B','2026-12-30',0,0);
   INSERT INTO purchase_lines VALUES(8,2,'입력완료',1,'BOX','방울토마토',27000);
   INSERT INTO purchase_records VALUES(8,'2026-12-30',1,8,4.5,27000)`);
  await post('close',{reviewed:true});
  const archive=await handle('archive',{date:'2026-12-29'});
  set(1,'kg',1000,1,4.5);
  await assert.rejects(change(1),/미리 등록한 입고/);
  const preloaded=await row('방울토마토');
  assert.equal(preloaded.unit,'팩');assert.equal(preloaded.incoming,9);assert.equal(preloaded.remaining,12);
  set(1,'팩',500,0.5,9);
  await change(4);
  assert.equal((await row('양송이')).opening,4);assert.equal((await row('양송이')).unit,'팩');
  assert.equal((await pos(4)).value,before.value);assert.equal((await pos(4)).average,5000);
  assert.deepEqual(await handle('archive',{date:'2026-12-29'}),archive);
  await post('register',order([{name:'양송이',unit:'팩',qty:1}]));
  assert.equal((await row('양송이')).remaining,3);
  process.env.SHARED_RULES_ENABLED='0';
  assert.equal((await row('양송이')).unit,'팩');assert.equal((await row('양송이')).remaining,3);
  process.env.SHARED_RULES_ENABLED='1';
 });
 await t.test('미사용 품목에 새 기준만 반영 · 사용 상태 별도 유지',async()=>{
  await toggle(6,false);set(6,'팩',500,0.5,null);
  await assert.rejects(toggle(6),/재고 상품관리/);
  await change(6);
  assert.equal((await getLink(6)).disabled,true);assert.equal(await row('단위대기'),undefined);
  await toggle(6);assert.equal((await row('단위대기')).unit,'팩');
 });
});
test('박스와 낱개 양방향 환산 · 정확한 배수와 재고 원가 유지',async t=>{
 const oldFlag=process.env.SHARED_RULES_ENABLED;
 process.env.SHARED_RULES_ENABLED='1';
 t.after(()=>{if(oldFlag==null)delete process.env.SHARED_RULES_ENABLED;else process.env.SHARED_RULES_ENABLED=oldFlag});
 db.exec(`DELETE FROM cf_inventory_head; DELETE FROM cf_inventory_days; DELETE FROM cf_inventory_events; DELETE FROM cf_inventory_outbox;
 DELETE FROM purchase_materials; DELETE FROM purchase_rules; DELETE FROM purchase_slips; DELETE FROM purchase_lines;
 DELETE FROM purchase_records; DELETE FROM purchase_shared_units;
 INSERT INTO purchase_materials VALUES(1,'상자기록','BOX','BOX',1),(2,'낱개기록','개','BOX',150),(3,'기존환산','개','개',1);
 INSERT INTO purchase_rules VALUES(1,'BOX',1,TRUE),(2,'BOX',150,TRUE),(3,'개',1,TRUE);
 INSERT INTO purchase_slips VALUES(1,'A','2026-12-29',0,0);
 INSERT INTO purchase_lines VALUES(1,1,'입력완료',2,'BOX','상자기록',30000),(2,1,'입력완료',2,'BOX','낱개기록',30000);
 INSERT INTO purchase_records VALUES(1,'2026-12-29',1,1,2,30000),(2,'2026-12-29',2,2,300,30000)`);
 const set=(id,unit,factor,divisor,box)=>db.prepare('INSERT OR REPLACE INTO purchase_shared_units VALUES(?,?)').run(id,
  JSON.stringify({unit,factor,divisor,box,links:[{from:'박스',to:'개',amount:150}]}));
 const toggle=(id,enable=true)=>post('masterToggle',{id,enable});
 const change=id=>post('masterApplyUnit',{id});
 const link=async id=>(await handle('masterState')).setup.find(x=>x.id===id);
 const check=async (id,unit,quantity,average)=>{
  const d=await state(),p=d.items.find(x=>x.id===id),c=create(d,true),pos=c.netPosition(p);
  assert.equal(p.unit,unit);assert.equal(c.remaining(p),quantity);assert.equal(pos.average,average);assert.equal(pos.value,30000);
  assert.equal((await link(id)).unitChange,null);
 };
 await t.test('빈 공용 표에서도 신규 사용과 재사용을 차단하고 기존 연결은 유지',async()=>{
  await assert.rejects(toggle(3),/상품 환산관리/);
  await assert.rejects(post('masterSave',{item:{id:3,name:'기존환산',unit:'BOX',factor:0.125,box:1,opening:0}}),/상품 환산관리/);
  process.env.SHARED_RULES_ENABLED='0';
  await post('masterSave',{item:{id:3,name:'기존환산',unit:'BOX',factor:0.125,box:1,opening:0}});
  process.env.SHARED_RULES_ENABLED='1';
  assert.equal((await link(3)).factor,0.125);
  set(3,'박스',0.125,8,1);
  assert.equal((await link(3)).unitChange,null);
  await post('masterSave',{item:{id:3,name:'기존환산',unit:'BOX',factor:0.00666667,box:1,opening:0}});
  set(3,'박스',1/150,150,1);
  assert.equal((await link(3)).unitChange.divisor,150);
  set(3,'박스',0.125,8,1);
  await change(3);
 });
 await t.test('배수 150 또는 나눗수 150으로 전표를 한 번만 계산',async()=>{
  set(1,'개',150,null,150);set(2,'박스',1/150,150,1);
  await toggle(1);await toggle(2);await post('masterActivate',{});
  await check(1,'개',300,100);await check(2,'BOX',2,15000);
  await toggle(3,false);db.exec('DELETE FROM purchase_shared_units WHERE material_id=3');
  await assert.rejects(toggle(3),/상품 환산관리/);
  set(1,'박스',1,1,1);set(2,'개',1,1,150);
  await assert.rejects(change(1),/당일/);await assert.rejects(change(2),/당일/);
  await assert.rejects(post('register',{...reg(0,true,1),lines:[{name:'상자기록',unit:'개',qty:1}]}),/재고 상품관리/);
 });
 await t.test('마감 후 2박스 ↔ 300개 왕복 전환, 이전 나눗수 제거, 다음 전표와 주문',async()=>{
  await post('close',{reviewed:true});
  const archive=await handle('archive',{date:'2026-12-29'});
  await change(1);await change(2);
  await check(1,'BOX',2,15000);await check(2,'개',300,100);
  set(1,'개',150,null,150);set(2,'박스',1/150,150,1);
  await change(1);await change(2);
  await check(1,'개',300,100);await check(2,'BOX',2,15000);
  const after=await link(1);
  assert.equal(after.divisor,undefined);assert.equal(after.quantityPerStock,undefined);
  assert.deepEqual(await handle('archive',{date:'2026-12-29'}),archive);
  db.exec(`INSERT INTO purchase_slips VALUES(2,'B','2026-12-30',0,0);
   INSERT INTO purchase_lines VALUES(3,2,'입력완료',1,'BOX','상자기록',15000);
   INSERT INTO purchase_records VALUES(3,'2026-12-30',1,3,1,15000)`);
  await post('register',{...reg(0,true,1),lines:[{name:'상자기록',unit:'개',qty:150}]});
  await check(1,'개',300,100);
 });
 await t.test('그래프 주문량만 새 기준으로 환산, 마감 수량·조정 단위·매입단가 보존',async()=>{
  await post('edit',{draft:{1:{remainingRaw:'450'}},confirmed:true});
  await post('close',{reviewed:true});
  const original=await handle('archive',{date:'2026-12-30'});
  const unchanged=await state();
  assert.equal(unchanged.dates[0].daily[1].chartOrder,undefined);
  assert(screen(unchanged,'overview').includes('data-sold>150<'));
  set(1,'박스',1,1,1);await change(1);
  const d=await state(),snapshot=d.dates[0].daily[1],html=screen(d,'detail');
  assert.equal(snapshot.chartOrder,1);assert.equal(snapshot.ordered,150);assert.equal(snapshot.unit,'개');
  assert(html.includes('<td>1</td><td data-sold>1</td><td>15,000</td>'));
  assert.equal(snapshot.adjustment,150);
  assert.deepEqual(await handle('archive',{date:'2026-12-30'}),original);
  const legacy=structuredClone(original);delete legacy.rows.find(x=>x.id===1).receiptMapping;
  db.prepare('UPDATE cf_inventory_days SET body=? WHERE day=?').run(JSON.stringify(legacy),'2026-12-30');
  const old=await state();
  assert.equal(old.dates[0].daily[1].chartOrder,null);
  assert(screen(old,'overview').split('data-day="2026-12-30"')[1].split('</tr>')[0].includes('data-sold>—<'));
  db.prepare('UPDATE cf_inventory_days SET body=? WHERE day=?').run(JSON.stringify(original),'2026-12-30');
 });
 await t.test('한 개를 150입 박스로 바꿨다가 되돌리면 정확히 한 개',async()=>{
  await post('edit',{draft:{1:{remainingRaw:'0.00666667'}},confirmed:true});
  await post('close',{reviewed:true});
  set(1,'개',150,null,150);await change(1);
  const d=await state(),c=create(d,true);
  assert.equal(c.opening(d.items.find(p=>p.id===1)),1);
 });
});

test('같은 날 매입분은 수량 가중평균, 날짜가 다르면 선입선출',async t=>{
 const date='2026-12-29',previous='2026-12-28';
 const example=[[30,1705770],[43,2960980]],average=4666750/73;
 const carry=(id,qty,price,day=previous)=>({id,qty,price,receivedAt:day,seq:id,sourceType:'receipt',carried:true});
 function run({rows=example,orders=[34.4,0,0],opening=[],adjustments=[],factor=1,unit='kg'}={}){
  const p={id:1,name:'예시',unit,linked:true,boxFactor:1};
  const receipts=rows.map(([quantity,amount,extra],i)=>({
    day:date,raw_material_id:1,record_id:i+1,line_id:i+1,slip_id:i+1,slip_number:'S'+i,
    status:'입력완료',quantity,amount,unit:'kg',...extra
  }));
  const data={date,items:[p],orders:{1:orders},openings:{1:opening},adjustments,journal:[],dates:[],
    materials:[],purchaseRecords:receipts,receiptLinks:{1:{raw_material_id:1,stock_unit:unit,record_unit:'kg',factor}}};
  const before=structuredClone(data),calc=create(data,true),pos=calc.netPosition(p);
  assert.deepEqual(data,before);
  return {calc,p,pos};
 }
 await t.test('전표 순서, 차수, 전표 단가와 원 미만 정밀도',()=>{
  for(const rows of [example,[...example].reverse()]){
   const {calc,p,pos}=run({rows,orders:[10,20,4.4]});
   assert.equal(pos.quantity,38.6);
   assert.equal(pos.average,average);
   assert.equal(Math.round(pos.average),63928);
   assert.equal(pos.value,38.6*average);
   assert.equal(calc.latestPurchaseCost(p).recordPrice,average);
   assert.deepEqual(pos.lots.map(r=>r.receiptPrice),rows.map(([q,a])=>a/q));
   assert.equal(calc.rolloverRows()[0].average,average);
  }
 });
 await t.test('전날 재고 일부와 당일 매입분이 함께 남거나 날짜 경계를 넘을 때',()=>{
  const opening=[carry(1,10,45000)];
  const partial=run({opening,orders:[4,0,0]}).pos;
  assert.equal(partial.quantity,79);
  assert.equal(partial.value,6*45000+4666750);
  assert.equal(partial.groups[0].quantity,6);
  assert.equal(partial.groups[1].quantity,73);
  const next=run({opening,orders:[44.4,0,0]}).pos;
  assert.equal(next.quantity,38.6);
  assert.equal(next.average,average);
  assert.equal(next.groups[0].quantity,0);
 });
 await t.test('이전 버전의 같은 날짜 이월 잔량은 총액을 보존하고 입고일별로 계산',()=>{
  const opening=[carry(1,2,3000),carry(2,8,8000),carry(3,1,12000,'2026-12-27')];
  const before=structuredClone(opening);
  const idle=run({opening,rows:[],orders:[0,0,0]}).pos;
  assert.equal(idle.value,82000);
  const after=run({opening,rows:[],orders:[8,0,0]}).pos;
  assert.equal(after.average,7000);
  assert.equal(after.value,21000);
  assert.deepEqual(opening,before);
 });
 await t.test('판매 단위로 환산한 수량에 적용하고 취소·타품목·미처리 전표는 제외',()=>{
  const rows=[[1,5000],[4,40000],[3,9000,{cancelled:true}],[4,4000,{raw_material_id:2}],[4,400,{status:'단위 불일치'}]];
  const {calc,p,pos}=run({rows,orders:[3,0,0],factor:2,unit:'팩'});
  assert.equal(calc.incoming(p),10);
  assert.equal(pos.quantity,7);
  assert.equal(pos.average,4500);
  assert.equal(calc.latestPurchaseCost(p).recordPrice,9000);
  assert.equal(pos.value,31500);
  assert.deepEqual(pos.lots.map(r=>r.receiptUnit),['kg','kg']);
 });
 await t.test('전표 등록 중 수량 수정, 전체 소진, 재고 부족, 원가 미확인',()=>{
  const adjustments=[{id:1,kind:'incoming',delta:-2,sourceLotIds:['receipt-1'],inventoryDate:date}];
  const {pos}=run({adjustments});
  assert.equal(pos.quantity,36.6);
  assert.equal(pos.average,average);
  for(const ordered of [73,74]){
   const empty=run({orders:[ordered,0,0]}).pos;
   assert.equal(empty.quantity,0);
   assert.equal(empty.average,null);
   assert.equal(empty.shortage,ordered-73);
  }
  const opening=[carry(1,2,null)];
  const unknown=run({opening,orders:[1,0,0]}).pos;
  assert.equal(unknown.unknownQty,1);
  assert.equal(unknown.average,null);
  assert.equal(unknown.value,null);
  assert.equal(run({opening,orders:[2,0,0]}).pos.average,average);
 });
});

test('오늘 재고 · 품목과 기간 변경 시 입력표 유지 및 합산 단가 확인',()=>{
 const items=[1,2].map(id=>({id,name:id===1?'고수':'딜',unit:'kg',linked:true,waves:[0,0,0]}));
 const date='2026-12-30';
 const data={items,date,now:date,active:true,orders:{2:[1,2,1]},openings:{2:[{qty:6,price:1000,stockDate:'2026-12-25'}]},
  receiptLinks:{2:{raw_material_id:2,record_unit:'kg',stock_unit:'kg',factor:1}},
  purchaseRecords:[2,3].map((quantity,i)=>({quantity,amount:i?9000:2000,raw_material_id:2,unit:'kg',record_id:i+1,day:date,line_id:i+1,slip_id:i+1,status:'입력완료'})),
  dates:[],materials:[],journal:[],adjustments:[],setup:[],blockers:[],drift:[]};
 const events={},app={},side={},el={addEventListener(){},classList:{toggle(){},remove(){}},setAttribute(){},querySelector(){return null}};
 const document={...el,addEventListener(k,fn){(events[k]??=[]).push(fn)},querySelector(){return el},querySelectorAll(){return []},getElementById(id){return id==='app'?app:id==='stock-side'?side:id==='stock-search'?null:el}};
 const ctx={module:{},window:{...el,matchMedia:()=>({matches:false})},document,sessionStorage:{getItem(){}},location:{hash:'#overview'}};
 require('node:vm').runInNewContext(require('node:fs').readFileSync(__dirname+'/public/app.js','utf8'),ctx);
 ctx.module.exports(data);
 const click=dataset=>events.click.forEach(fn=>fn({target:{closest:()=>({dataset,hasAttribute:()=>false})}}));
 app.innerHTML='preserve';
 click({product:'2'});
 assert(side.innerHTML.includes('<h2>딜</h2>'));
 assert(side.innerHTML.includes('<td>5</td><td data-sold>4</td><td>2,200</td>'));
 assert(side.innerHTML.includes('3일 이상 2kg'));
 assert(side.innerHTML.includes('1,857 원/kg'));
 click({sideDays:'30'});
 assert.equal(side.innerHTML.split('data-day=').length-1,30);
 const type=(field,value)=>events.input.forEach(fn=>fn({target:{closest:()=>null,dataset:{cell:'2',field},value}}));
 type('incoming','8');
 assert.match(side.innerHTML,/저장 전 미리보기/);
 assert.match(side.innerHTML,/남은수량<strong[^>]*>10 kg/);
 assert.match(side.innerHTML,/<td>8<\/td><td data-sold>4/);
 type('opening','2.5');
 assert.match(side.innerHTML,/남은수량<strong[^>]*>6.5 kg/);
 type('incoming','0');
 assert.match(side.innerHTML,/남은수량<strong[^>]*>-1.5 kg/);
 type('incoming','');type('opening','');
 assert.doesNotMatch(side.innerHTML,/저장 전 미리보기/);
 assert.equal(app.innerHTML,'preserve');
});

test('바질 FIFO · 전표 입력 순서와 이미 이월된 실사분 원가',()=>{
 const p={id:1,name:'바질',unit:'kg',linked:true,waves:[0,0,0]};
 const day='2026-12-30',prev='2026-12-29';
 const receipt=(id,day,quantity,amount)=>({day,quantity,amount,unit:'kg',raw_material_id:1,record_id:id,slip_id:id,line_id:id,status:'입력완료'});
 const records=[receipt(1,prev,21,21*31619),receipt(2,day,10,400000),receipt(3,day,20,1000400)];
 const event={id:1,kind:'count',inventoryDate:day,stockDate:day,delta:2,priceSnapshot:{priceDate:prev,stockPrice:31619}};
 const data={items:[p],date:day,orders:{1:[24.2,0,0]},adjustments:[],journal:[],dates:[],materials:[],purchaseRecords:records,
 openings:{1:[{id:'old',sourceType:'receipt',qty:.6,stockDate:prev,price:31619}]},
 receiptLinks:{1:{raw_material_id:1,stock_unit:'kg',record_unit:'kg',factor:1}}};
 function run(extra={}){
  const d={...data,...extra},before=structuredClone(d),calc=create(d,true),pos=calc.netPosition(p);
  assert.deepEqual(d,before);assert.equal(pos.quantity,calc.remaining(p));return pos;
 }
 const regular=run();assert.equal(regular.quantity,6.4);assert.equal(regular.average,46680);
 const down=run({adjustments:[{...event,delta:-4.4}]});
 assert.equal(down.quantity,2);assert.equal(down.average,46680);
 const edited={adjustments:[event,{...event,delta:-6.4}]};
 const manual=run(edited);
 assert.equal(manual.quantity,2);assert.equal(manual.average,46680);assert.equal(manual.estimatedQty,0);
 assert.equal(manual.value,93360);assert.equal(manual.groups.at(-1).average,46680);
 const rolled=create({...data,...edited},true).rolloverRows()[0];
 assert.equal(rolled.average,46680);assert.equal(rolled.position.lots.at(-1).price,46680);
 const legacy={date:'2026-12-31',orders:{},openings:{1:[{sourceType:'adjustment',stockDate:day,qty:2,estimated:true,price:31619,carried:true}]}};
 const pos=run(legacy);assert.equal(pos.average,46680);assert.equal(pos.quantity,2);assert.equal(pos.estimatedQty,0);
 const fallback=run({...legacy,purchaseRecords:[records[0],{...records[1],cancelled:true},receipt(4,legacy.date,3,300000)]});
 assert.equal(fallback.groups[0].average,31619);assert.equal(fallback.average,(2*31619+300000)/5);assert.equal(fallback.estimatedQty,2);
 assert.equal(run({...legacy,drift:[day]}).average,31619);
 assert.equal(run({...legacy,openings:{1:[{...legacy.openings[1][0],sourceType:'seed'}]}}).estimatedQty,2);
 assert.equal(run({...legacy,openings:{1:[{...legacy.openings[1][0],qty:31}]}}).estimatedQty,31);
});

test('재고 보정은 이월 원가, 입고 보정은 당일 단가, 부족 시 이월 0',()=>{
 const date='2026-12-30',p={id:1,name:'바질',unit:'kg',linked:true,boxFactor:1,waves:[0,0,0]};
 const initial={date,now:date,items:[p],orders:{1:[.4,0,0]},adjustments:[],journal:[],dates:[],materials:[],active:true,setup:[],blockers:[],drift:[],
 openings:{1:[{id:'old',sourceType:'receipt',qty:.6,stockDate:'2026-12-29',price:31619}]},
 purchaseRecords:[{day:date,raw_material_id:1,record_id:2,line_id:2,slip_id:2,status:'입력완료',quantity:30,amount:1400400,unit:'kg'}],
 receiptLinks:{1:{raw_material_id:1,stock_unit:'kg',record_unit:'kg',factor:1}}};
 function edit(field,v,d=structuredClone(initial)){
  const c=create(d,true);c.state.setCell(p,field,String(v));
  const x=c.prepareEdits().changes[0];d.adjustments=x.events.reverse();d.orders[1]=x.preview.waves;
  return create(d,true).rolloverRows()[0];
 }
 const a=edit('opening',1);
 assert.equal(a.position.groups[0].quantity,.6);assert.equal(a.position.groups[0].average,31619);
 assert.equal(a.position.groups[1].quantity,30);
 assert.equal(a.position.groups[1].average,46680);
 assert.equal(edit('incoming',31).position.groups[1].average,46680);
 const empty=structuredClone(initial);empty.openings={};
 assert.equal(edit('opening',1,empty).position.groups[0].average,null);
 const short=edit('wave0',33);assert.equal(short.remaining,-2.4);assert.equal(short.carryQuantity,0);
 const two=edit('wave0',28.6);assert.equal(two.carryQuantity,2);
 const tomorrow={...initial,date:'2026-12-31',now:'2026-12-31',orders:{},openings:{1:two.position.lots.filter(l=>l.qty>0)}};
 assert(screen(tomorrow,'overview').includes('<td>12.30</td><td class="">1일</td><td>2</td><td>46,680</td>'));
});
