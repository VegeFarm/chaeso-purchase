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
test('수기 입고 교체와 실시간 재고 반영',async t=>{
 db.exec(`CREATE TABLE purchase_materials(id INTEGER PRIMARY KEY,name TEXT,unit TEXT,display_unit TEXT,display_factor REAL);
 CREATE TABLE purchase_rules(material_id INTEGER,unit TEXT,multiplier REAL,active INTEGER);
 CREATE TABLE purchase_slips(id INTEGER PRIMARY KEY,number TEXT,day TEXT,cancelled INTEGER,legacy INTEGER);
 CREATE TABLE purchase_lines(id INTEGER PRIMARY KEY,slip_id INTEGER,status TEXT,quantity REAL,unit TEXT,original TEXT,amount REAL);
 CREATE TABLE purchase_records(id INTEGER PRIMARY KEY,day TEXT,material_id INTEGER,line_id INTEGER,quantity REAL,amount REAL);
 INSERT INTO purchase_slips VALUES(1,'A','2026-12-29',0,0);
 INSERT INTO purchase_lines VALUES(1,1,'입력완료',8,'kg','고수',56000);
 DELETE FROM purchase_records;`);

 await init();
 const rows=seed.map((s,i)=>{
  db.prepare('INSERT INTO purchase_materials VALUES(?,?,?,?,?)').run(i+1,s.name,i?'kg':'100g','kg',i?1:10);
  return {id:i+1,name:s.name,unit:'kg',alias:s.name,box:1,factor:i?1:0.1}
 });
 await init();
  await post('setup',{rows});await post('setup',{rows:(await state()).setup,activate:true});
 const stock=async()=> (await handle('stock')).rows;
 await post('edit',{draft:{1:{opening:'5',incoming:'60',wave0:'13'},2:{incoming:'19'}},confirmed:true});
 const before=await state();
 await t.test('등록 전 수기 입고와 차수 보존, 다른 작업일은 영향 없음',async()=>{
  db.exec("INSERT INTO purchase_records VALUES(9,'2026-12-28',1,9,200,9000)");
  assert.equal((await stock())[1].incoming,19);
 });
 await t.test('전표 등록 시 미입고 품목은 0, 5+60-13=52',async()=>{
  db.exec("INSERT INTO purchase_records VALUES(1,'2026-12-29',1,1,600,500000)");
  const [a,b]=await stock();
  assert.deepEqual([a.opening,a.incoming,a.ordered,a.remaining,b.incoming],[5,60,13,52,0]);
  assert.equal((await stock())[0].incoming,60);
 });
 const receipt=await state();
 await post('register',{w:1,add:false,source:'a'.repeat(64),lines:[{name:'고수',unit:'kg',qty:10}]});
 const order=await state();
 await t.test('전표 이후 수기 재수정, 추가 전표, 정정, 취소',async()=>{
  await post('edit',{draft:{1:{incoming:'63'}}});
  assert.equal((await stock())[0].incoming,63);
  db.exec("INSERT INTO purchase_lines VALUES(2,1,'입력완료',1,'kg','고수',12000);INSERT INTO purchase_records VALUES(2,'2026-12-29',1,2,10,12000)");
  assert.equal((await stock())[0].incoming,61);
  db.exec('UPDATE purchase_records SET quantity=20 WHERE id=2');
  assert.equal((await stock())[0].incoming,62);
  db.exec('DELETE FROM purchase_records WHERE id=2');
  assert.equal((await stock())[0].incoming,60);
 });
 await t.test('입고 전체 교체, 수기 재수정과 동일 전표 재반영',async()=>{
  await post('edit',{draft:{1:{opening:'20',incoming:'60',wave0:'30',wave1:'20',wave2:'10'},2:{incoming:'19'}},confirmed:true});
  db.exec('UPDATE purchase_records SET quantity=1000 WHERE id=1');
  const check=async(opening,incoming,remaining,other)=>{
   const [x,y]=await stock();
   assert.deepEqual([x.opening,x.incoming,x.waves,x.remaining,y.incoming],[opening,incoming,[30,20,10],remaining,other]);
  };
  await check(20,100,60,0);
  await post('edit',{draft:{1:{incoming:'80'}},confirmed:true});
  await check(20,80,40,0);
  await post('edit',{draft:{1:{opening:'30'},2:{incoming:'3'}},confirmed:true});
  await check(30,80,50,3);
  await assert.rejects(post('reset',{restoreReceipts:true}),/확인/);
  await check(30,80,50,3);
  const request=await cmd('reset',{restoreReceipts:true,confirmed:true});
  await handle('reset',request);
  assert((await handle('reset',request)).duplicate);
  await check(30,100,70,0);
  await post('edit',{draft:{1:{incoming:'60'}},confirmed:true});
  db.exec('UPDATE purchase_slips SET cancelled=1 WHERE id=1');
  await check(30,0,-30,0);
  db.exec('UPDATE purchase_slips SET cancelled=0 WHERE id=1');
  await check(30,100,70,0);
  await post('edit',{draft:{1:{incoming:'60'}},confirmed:true});
  db.exec("UPDATE purchase_lines SET status='대기' WHERE id=1;UPDATE purchase_lines SET status='입력완료' WHERE id=1");
  await check(30,100,70,0);
 });
 await t.test('연결 복구, 수기 입력 유지, 충돌 방지, 마감 확인',async()=>{
  const fs=require('node:fs'),vm=require('node:vm');
  let source,next=before,reads=0;
  const els={},events={};
  const el={addEventListener(){},dataset:{},classList:{toggle(){},remove(){}},setAttribute(){},querySelector(){return null},showModal(){},close(){}};
  const document={...el,addEventListener(k,fn){(events[k]??=[]).push(fn)},querySelector(k){return k==='.brand'?el:null},querySelectorAll(){return []},getElementById(id){return id==='stock-search'?null:(els[id]??={...el,dataset:{}})}};
  const ctx={module:{},window:{...el,scrollTo(){}},document,sessionStorage:{getItem(){}},location:{pathname:'/inventory/frame/',hash:'#overview'},AbortSignal,
   clearTimeout,setTimeout:(fn,ms)=>setTimeout(fn,ms).unref(),EventSource:class{constructor(){source=this}close(){}},
   fetch:async()=>{reads++;return {ok:true,json:async()=>structuredClone(next)}}};
  vm.runInNewContext(fs.readFileSync(__dirname+'/public/app.js','utf8'),ctx);
  ctx.module.exports(structuredClone(before));
  const push=async data=>{source.onmessage({data});await new Promise(r=>setTimeout(r,200))};
  await push('sync');await push('alive');assert.equal(reads,1);
  next=receipt;await push('sync');
  assert.equal(els['live-status'].textContent,'실시간 연결');
  const emit=(type,target)=>events[type].forEach(fn=>fn({target,type}));
  const input={dataset:{cell:'1',field:'incoming'},value:'70',closest(){return null}};
  emit('input',input);
  next=order;await push('sync');
  assert.match(els.app.innerHTML,/stock-incoming-1"[^>]+value="70"/);
  assert.match(els.app.innerHTML,/stock-remaining-1"[^>]+value="52"/);
  next=structuredClone(order);next.version='conflict';next.receiptRev='changed';next.purchaseRecords.find(r=>r.record_id===1).quantity=450;
  await push('sync');assert.equal(els['live-status'].textContent,'수정 충돌 확인');
  const click=action=>emit('click',{closest:k=>k==='button'?{dataset:{action},hasAttribute(){return false}}:null});
  click('live-review');click('live-server');
  assert.match(els.app.innerHTML,/stock-incoming-1"[^>]+value="45"/);
  next={...next,date:'2026-12-30',version:'closed'};await push('sync');
  assert.equal(els['live-status'].textContent,'마감이월 확인');
 });
});
