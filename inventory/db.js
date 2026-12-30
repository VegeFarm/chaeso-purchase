'use strict';
const env=process.env;
const local=env.LOCAL_TEST==='1'&&!env.DATABASE_URL;
let pool,db;
if(local){
 db=new (require('node:sqlite').DatabaseSync)(env.TEST_DB||':memory:');
}else{
 if(!/^postgres(ql)?:\/\//.test(env.DATABASE_URL||''))throw Error('PostgreSQL DATABASE_URL 필요');
 const pg=require('pg');
 pg.types.setTypeParser(1082,String);
 pool=new pg.Pool({connectionString:env.DATABASE_URL,max:3,connectionTimeoutMillis:10000,statement_timeout:20000});
 pool.on('error',()=>console.error('DB 연결 오류'));
}
let queue=Promise.resolve();
async function transaction(fn){
 if(local){
  const run=queue.then(async()=>{
   db.exec('BEGIN IMMEDIATE');
   try{
    const result=await fn(async(sql,args=[])=>{
     const values=[];
     sql=sql.replace(/\$(\d+)/g,(_,i)=>{values.push(args[i-1]);return '?'});
     return db.prepare(sql).all(...values)
    });
    db.exec('COMMIT');return result
   }catch(e){db.exec('ROLLBACK');throw e}
  });
  queue=run.catch(()=>{});return run
 }
 const c=await pool.connect();
 try{
  await c.query('BEGIN');
  await c.query("SET LOCAL search_path TO public");
  await c.query("SET LOCAL lock_timeout='8s'");
  await c.query('SELECT pg_advisory_xact_lock(873644012)');
  const result=await fn(async(sql,args=[])=>(await c.query(sql,args)).rows);
  await c.query('COMMIT');return result;
 }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e}finally{c.release()}
}
const init=()=>transaction(async q=>{
 for(const def of [
  'head(id INTEGER PRIMARY KEY,body TEXT NOT NULL)',
  'days(day TEXT PRIMARY KEY,closed TEXT NOT NULL,totals TEXT NOT NULL,body TEXT NOT NULL)',
  'events(key_id TEXT PRIMARY KEY,day TEXT NOT NULL,kind TEXT NOT NULL,digest TEXT NOT NULL,body TEXT NOT NULL)',
  'outbox(id TEXT PRIMARY KEY,body TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,problem TEXT NOT NULL DEFAULT \'\')'
 ])await q('CREATE TABLE IF NOT EXISTS cf_inventory_'+def);
 await require('./receipt-sync')(q,local);
 await q('SELECT r.id,m.display_factor,l.status,s.cancelled FROM purchase_records r JOIN purchase_materials m ON r.material_id=m.id LEFT JOIN purchase_lines l ON l.id=r.line_id LEFT JOIN purchase_slips s ON s.id=l.slip_id LIMIT 0');
});
module.exports={transaction,init,local,db}
