'use strict';
// SELECT only. No schema bootstrap or sheet writes.
const {Client}=require('pg');
async function check(){
 const env=process.env;
 if(!/^postgres(ql)?:\/\//.test(env.DATABASE_URL||''))throw Error('DATABASE_URL');
 const c=new Client({connectionString:env.DATABASE_URL,connectionTimeoutMillis:10000});
 await c.connect();
 try{
  await c.query('BEGIN READ ONLY');
  await c.query('SET LOCAL search_path TO public');
  await c.query(`SELECT r.day,r.amount,r.quantity,r.line_id,r.material_id,
  m.id,m.name,m.unit,m.display_unit,m.display_factor,l.id,l.status,l.original,l.quantity,l.unit,l.amount,
  s.number,s.cancelled,s.legacy,s.day FROM purchase_records r JOIN purchase_materials m ON m.id=r.material_id
  LEFT JOIN purchase_lines l ON l.id=r.line_id LEFT JOIN purchase_slips s ON s.id=l.slip_id LIMIT 0`);
  if(!(await c.query('SELECT id FROM purchase_write_lock WHERE id=1')).rowCount)throw Error('purchase_write_lock');
  const r=await c.query("SELECT count(*) AS materials,has_schema_privilege(current_user,'public','CREATE') AS can_create FROM purchase_materials");
  console.log('매입 구조 정상 · 원물 수',r.rows[0].materials,'· public 생성 권한',r.rows[0].can_create);
  for(const k of ['STOCK_API_TOKEN','GOOGLE_SYNC_WEBAPP_URL','GOOGLE_SYNC_TOKEN'])console.log(k,env[k]?'설정됨':'미설정');
  await c.query('ROLLBACK')
 }finally{await c.end()}
}
check().catch(e=>{console.error('연결 점검 실패',e.code||e.name);process.exitCode=1});
