'use strict';
const http=require('node:http'),fs=require('node:fs'),crypto=require('node:crypto');
const {init,local}=require('./db'),{handle,flushSheet,autoClose}=require('./service');
const env=process.env;
const match=(a,b)=>crypto.timingSafeEqual(...[a,b].map(x=>crypto.createHash('sha256').update(x).digest()));
function reply(res,status,body,type='application/json; charset=utf-8'){
 res.writeHead(status,{'Cache-Control':'no-store','Content-Type':type,'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'"});
 res.end(typeof body==='string'?body:JSON.stringify(body))
}
const files={'/':'index.html','/app.js':'app.js','/inventory-trend.js':'inventory-trend.js','/inventory-trend.css':'inventory-trend.css',
 '/count-editor.js':'count-editor.js','/count-editor.css':'count-editor.css'};
async function serve(req,res){
 try{
  const url=new URL(req.url,'http://localhost'),path=url.pathname;
  if(path==='/health')return reply(res,200,{ok:true});
  const auth=req.headers.authorization||'';
  // Browser routes are intentionally open; stock integration still requires its token.
  const stock=Boolean(env.STOCK_API_TOKEN?.length>=32&&match(auth,'Bearer '+env.STOCK_API_TOKEN));
  if(!stock&&/^Bearer(?:\s|$)/i.test(auth))return reply(res,401,{error:'stock 인증 실패'});
  if(!stock&&Object.hasOwn(files,path)&&req.method==='GET'){
   const f=files[path];return reply(res,200,fs.readFileSync(__dirname+'/public/'+f,'utf8'),(f.endsWith('js')?'text/javascript':f.endsWith('css')?'text/css':'text/html')+'; charset=utf-8')
  }
  const kind=path.slice(5);
  if(!path.startsWith('/api/')||!(stock?['stock','register']:['archive','state','masterState','masterToggle','masterApplyUnit','masterActivate','edit','reset','close','undo','setup','retry','ack']).includes(kind))return reply(res,403,{error:'접근 불가'});
  let input={date:url.searchParams.get('date')};
  if(['archive','stock','state','masterState'].includes(kind)){
   if(req.method!=='GET')return reply(res,405,{error:'조회 전용'});
  }else{
   if(req.method!=='POST'||req.headers['x-farm']!=='1'||!req.headers['content-type']?.startsWith('application/json'))return reply(res,403,{error:'요청 확인'});
   let body='';req.setEncoding('utf8');
   for await(const chunk of req){body+=chunk;if(body.length>400000)return reply(res,413,{error:'요청 크기 초과'})}
   input=JSON.parse(body);
  }
  return reply(res,200,await handle(kind,input,stock?'stock':'farm'));
 }catch(e){
  if(!e.status)console.error('inventory',e.code||e.name);
  return reply(res,e.status||500,{error:e.status?e.message:'처리 오류 · 새로고침 후 변경 이력을 확인하세요.'})
 }
}
async function start(){
 if(!(env.STOCK_API_TOKEN?.length>=32))throw Error('32자 이상의 stock 토큰 설정 필요');
 await init();
 if(!local&&env.INVENTORY_AUTO_CLOSE!=='0'){
  // Run on restart and at each minute boundary. Retry blocked days safely.
  let lastError='';
  async function tick(){
   try{await autoClose();lastError=''}
   catch(e){
    const message=e.status===409?e.message:(e.code||e.name);
    if(message!==lastError)console.warn('재고 자동 마감 보류',message);
    lastError=message;
   }finally{setTimeout(tick,60000-Date.now()%60000+150).unref()}
  }
  void tick();
 }
 const server=http.createServer(serve);
 server.listen(Number(env.PORT||3000),env.INVENTORY_BIND_HOST||(local?'127.0.0.1':'0.0.0.0'));
 if(!local&&env.INVENTORY_SHEET_ENABLED!=='0'){let busy=false;setInterval(async()=>{if(busy)return;busy=true;try{await flushSheet()}catch{console.error('시트 대기열 점검 필요')}finally{busy=false}},5000)}
}
if(require.main===module)start().catch(e=>{console.error('재고 서버 시작 실패',e.code||e.name);process.exit(1)});
module.exports=serve
