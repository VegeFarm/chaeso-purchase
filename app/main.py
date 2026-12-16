import os,hmac,hashlib,secrets,json,io,logging
from contextlib import asynccontextmanager
from datetime import datetime,date,timedelta
from zoneinfo import ZoneInfo
from fastapi import FastAPI,Request,Depends,HTTPException,Form,UploadFile,File
from fastapi.security import HTTPBasic,HTTPBasicCredentials
from fastapi.responses import HTMLResponse,RedirectResponse,StreamingResponse,JSONResponse
from fastapi.templating import Jinja2Templates
from fastapi.staticfiles import StaticFiles
from openpyxl.cell import WriteOnlyCell
from decimal import Decimal, ROUND_HALF_UP
import unicodedata
from sqlalchemy.exc import SQLAlchemyError
from openpyxl import Workbook
from .domain import *
from .fetcher import fetch_statement_html_from_url,StatementFetchError

USER=os.getenv('APP_USERNAME','admin'); PASSWORD=os.getenv('APP_PASSWORD','')
if len(PASSWORD)<12:raise RuntimeError('APP_PASSWORD 12자 이상 설정 필요')
SECRET=os.getenv('APP_SECRET') or PASSWORD
TOKEN=hmac.new(SECRET.encode(),b'purchase-csrf-v1',hashlib.sha256).hexdigest()
security=HTTPBasic()
def auth(creds:HTTPBasicCredentials=Depends(security)):
    if not (secrets.compare_digest(creds.username.encode(),USER.encode()) and secrets.compare_digest(creds.password.encode(),PASSWORD.encode())):raise HTTPException(401,'로그인 정보를 확인하세요.',headers={'WWW-Authenticate':'Basic'})
def csrf(csrf:str=Form(...)):
    if not hmac.compare_digest(csrf,TOKEN):raise HTTPException(403,'요청 검증 실패')
@asynccontextmanager
async def lifespan(app):
    init();yield
app=FastAPI(title='채소팜 매입관리',lifespan=lifespan,docs_url=None,redoc_url=None,openapi_url=None)
app.mount('/static', StaticFiles(directory=os.path.join(os.path.dirname(__file__),'static')), name='static')
t=Jinja2Templates(directory=os.path.join(os.path.dirname(__file__),'templates'))
t.env.globals.update(rm=code,csrf=TOKEN)
def fmt(x):
    if x is None:return '—'
    if isinstance(x,(int,float,Decimal)):
        return f'{x:,.8f}'.rstrip('0').rstrip('.')
    return str(x)
t.env.filters['num']=fmt
def money(x):
    if x is None:return '—'
    return f'{Decimal(str(x)).quantize(Decimal("1"),rounding=ROUND_HALF_UP):,}원'
t.env.filters['money']=money

def korean_key(x):
    # Modern Hangul syllables sort in 가나다 order, independent of DB locale.
    return unicodedata.normalize('NFKC',str(x)).casefold()

@app.middleware('http')
async def headers(req,call_next):
    r=await call_next(req);r.headers['Cache-Control']='no-store';r.headers['X-Content-Type-Options']='nosniff';r.headers['X-Frame-Options']='DENY';r.headers['Referrer-Policy']='no-referrer';r.headers['Content-Security-Policy']="default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";return r
@app.get('/health')
def health():
    try:
        with engine.connect() as c:c.execute(select(lock.c.id)).scalar_one()
        return {'ok':True}
    except Exception:return JSONResponse({'ok':False},503)
def page(req,view,**kw):return t.TemplateResponse(request=req,name='index.html',context={'view':view,**kw})
def err(req,e):
    if isinstance(e,SQLAlchemyError):logging.error('DB 작업 실패: %s',type(e).__name__);msg='DB 작업 실패. 변경은 취소되었습니다. 중복 또는 연결 상태를 확인하세요.'
    elif isinstance(e,(ValueError,StatementFetchError)):msg=str(e)
    else:logging.error('작업 실패: %s',type(e).__name__);msg='처리 실패. 입력 파일/값을 확인하세요. 변경은 취소되었습니다.'
    return page(req,'error',message=msg)
def go(url):return RedirectResponse(url,303)
def get_materials(c):return sorted(c.execute(select(materials)).mappings().all(),key=lambda r:(korean_key(r['name']),r['id']))
def get_lines(c,i):return c.execute(select(lines,materials.c.name.label('current_name')).outerjoin(materials,lines.c.material_id==materials.c.id).where(lines.c.slip_id==i).order_by(lines.c.id)).mappings().all()
@app.get('/',dependencies=[Depends(auth)])
def home(req:Request,start:str|None=None,end:str|None=None,mid:int=0,offset:int=0,period:str=""):
    today=datetime.now(ZoneInfo('Asia/Seoul')).date()
    # No query: today. Explicit empty dates: unbounded period.
    preset_dates={"today":today,"7d":today-timedelta(days=6),"30d":today-timedelta(days=29),"month":today.replace(day=1)}
    if period=="all":start=end=""
    elif period in preset_dates:start=str(preset_dates[period]);end=str(today)
    elif start is None and end is None:start=end=str(today)
    start=start or '';end=end or '';offset=max(0,offset)
    try:
        cond=conditions(start,end,mid)
        with engine.connect() as c:
            ms=get_materials(c)
            if mid and not any(m['id']==mid for m in ms):raise ValueError('등록된 원물을 선택하세요.')
            total=c.execute(select(func.sum(records.c.amount)).where(records.c.day==today)).scalar() or 0
            month=c.execute(select(func.sum(records.c.amount)).where(records.c.day>=today.replace(day=1),records.c.day<=today)).scalar() or 0
            count=len(ms);pending=c.execute(select(func.count()).select_from(lines.join(slips)).where(slips.c.cancelled==False,lines.c.status.not_in(['입력완료','미사용제외']))).scalar()
            summaries=c.execute(select(records.c.material_id,materials.c.name,materials.c.unit,func.sum(records.c.quantity).label('q'),func.sum(records.c.amount).label('a')).join(materials).where(*cond).group_by(records.c.material_id,materials.c.name,materials.c.unit)).mappings().all()
            summaries=sorted(summaries,key=lambda r:korean_key(r['name']))
            amount=sum((r['a'] for r in summaries),Decimal(0))
            qty=summaries[0]['q'] if mid and summaries else None
            avg=amount/qty if qty else None
            rs=[];n=0
            if mid:
                g=select(records.c.day,func.sum(records.c.quantity).label('q'),func.sum(records.c.amount).label('a')).where(*cond).group_by(records.c.day)
                n=c.execute(select(func.count()).select_from(g.subquery())).scalar()
                rs=c.execute(g.order_by(records.c.day.desc()).offset(offset).limit(100)).mappings().all()
        return page(req,'home',today=today,total=total,month=month,count=count,pending=pending,ms=ms,start=start,end=end,mid=mid,offset=offset,n=n,rs=rs,summaries=summaries,amount=amount,qty=qty,avg=avg,selected=next((m for m in ms if m['id']==mid),None))
    except Exception as e:return err(req,e)
@app.get('/materials',dependencies=[Depends(auth)])
def material_page(req:Request):
    with engine.connect() as c:
        ms=get_materials(c);als=sorted(c.execute(select(aliases)).mappings().all(),key=lambda r:korean_key(r['name']))
    return page(req,'materials',ms=ms,als=als)
@app.post('/materials',dependencies=[Depends(auth),Depends(csrf)])
def material_add(req:Request,material_name:str=Form(...),base_unit:str=Form('')):
    try:
        with engine.begin() as c:
            serialize(c)
            if lookup(c,material_name):raise ValueError('이미 등록된 원물 또는 과거 이름입니다.')
            i=add_material(c,material_name,base_unit.strip());log(c,'원물 생성',{'code':code(i),'name':material_name})
        return go('/materials')
    except Exception as e:return err(req,e)
@app.post('/materials/{i}',dependencies=[Depends(auth),Depends(csrf)])
def material_edit(req:Request,i:int,material_name:str=Form(...),base_unit:str=Form('')):
    try:
        with engine.begin() as c:serialize(c);rename(c,i,material_name,base_unit.strip())
        return go('/materials')
    except Exception as e:return err(req,e)
@app.post('/aliases',dependencies=[Depends(auth),Depends(csrf)])
def alias_add(req:Request,old_name:str=Form(...),material_id:int=Form(...)):
    try:
        with engine.begin() as c:serialize(c);alias(c,old_name,material_id);log(c,'과거명 연결',{'name':old_name,'id':code(material_id)})
        return go('/materials')
    except Exception as e:return err(req,e)
@app.get('/rules',dependencies=[Depends(auth)])
def rule_page(req:Request,original:str='',source_unit:str=''):
    with engine.connect() as c:
        ms=get_materials(c);rs=sorted(c.execute(select(rules,materials.c.name.label('material_name')).join(materials)).mappings().all(),key=lambda r:(korean_key(r['original']),r['id']))
    return page(req,'rules',ms=ms,rs=rs,original=original,source_unit=source_unit)
@app.post('/rules',dependencies=[Depends(auth),Depends(csrf)])
def rule_save(req:Request,original:str=Form(...),material_id:int=Form(...),source_unit:str=Form(''),multiplier:str=Form(...),use:str=Form(...),replace:str=Form('')):
    try:
        with engine.begin() as c:serialize(c);save_rule(c,original,material_id,source_unit,multiplier,active(use),replace=='yes')
        return go('/rules')
    except Exception as e:return err(req,e)
@app.get('/upload',dependencies=[Depends(auth)])
def upload_page(req:Request):return page(req,'upload')
@app.post('/upload',dependencies=[Depends(auth),Depends(csrf)])
def upload(req:Request,url:str=Form(''),html:UploadFile|None=File(None)):
    try:
        if bool(url.strip())==bool(html and html.filename):raise ValueError('링크 또는 HTML 파일 중 하나만 입력하세요.')
        data=fetch_statement_html_from_url(url) if url.strip() else html.file.read(15*1024*1024+1)
        if len(data)>15*1024*1024:raise ValueError('HTML 15MB 이하')
        with engine.begin() as c:serialize(c);i,new=stage(c,data)
        return go(f'/slips/{i}'+('' if new else '?duplicate=1'))
    except Exception as e:return err(req,e)
@app.get('/slips',dependencies=[Depends(auth)])
def slip_page(req:Request,offset:int=0):
    offset=max(0,offset)
    with engine.connect() as c:
        ss=c.execute(select(slips).order_by(slips.c.day.desc(),slips.c.id.desc()).offset(offset).limit(100)).mappings().all()
        stats={r[0]:r[1] for r in c.execute(select(lines.c.slip_id,func.count()).where(lines.c.slip_id.in_([x['id'] for x in ss]),lines.c.status.not_in(['입력완료','미사용제외'])).group_by(lines.c.slip_id))}
    return page(req,'slips',ss=ss,stats=stats,offset=offset)
@app.get('/slips/{i}',dependencies=[Depends(auth)])
def slip_detail(req:Request,i:int,duplicate:int=0):
    with engine.connect() as c:
        s=c.execute(select(slips).where(slips.c.id==i)).mappings().first()
        if not s:raise HTTPException(404)
        ls=get_lines(c,i);preview={}
        for r in ls:
            if r['status'] not in ('입력완료','미사용제외'):
                try:preview[r['id']]=resolve(c,r)
                except ValueError:preview[r['id']]={'status':'환산 확인 필요'}
        total=sum((r['amount'] for r in ls),Decimal(0));applied=sum((r['amount'] for r in ls if r['status']=='입력완료'),Decimal(0))
    return page(req,'slip',s=s,ls=ls,preview=preview,duplicate=duplicate,total=total,applied=applied)
@app.post('/slips/{i}/process',dependencies=[Depends(auth),Depends(csrf)])
def slip_process(req:Request,i:int,mode:str=Form('pending'),confirm:str=Form('')):
    try:
        if confirm!='yes':raise ValueError('확인 체크가 필요합니다.')
        with engine.begin() as c:
            serialize(c)
            if mode=='cancel':cancel(c,i)
            elif mode in ('pending','all'):process(c,i,mode=='all')
            else:raise ValueError('처리 방식 오류')
        return go(f'/slips/{i}')
    except Exception as e:return err(req,e)
@app.get('/pending',dependencies=[Depends(auth)])
def pending(req:Request):
    with engine.connect() as c:
        rs=c.execute(select(lines,slips.c.number,slips.c.day).join(slips).where(slips.c.cancelled==False,lines.c.status.not_in(['입력완료','미사용제외'])).order_by(slips.c.day.desc()).limit(500)).mappings().all()
    return page(req,'pending',rs=rs)
def conditions(start,end,mid):
    cond=[]
    if start:cond.append(records.c.day>=day(start))
    if end:cond.append(records.c.day<=day(end))
    if start and end and day(start)>day(end):raise ValueError('조회 시작일이 종료일 이후입니다.')
    if mid:cond.append(records.c.material_id==mid)
    return cond
@app.get('/records',dependencies=[Depends(auth)])
def record_page(req:Request,start:str='',end:str='',mid:int=0,offset:int=0):
    try:
        cond=conditions(start,end,mid);offset=max(0,offset)
        with engine.connect() as c:
            ms=get_materials(c);rs=c.execute(select(records,materials.c.name,materials.c.unit).join(materials).where(*cond).order_by(records.c.day.desc(),records.c.id.desc()).offset(offset).limit(100)).mappings().all();n=c.execute(select(func.count()).select_from(records).where(*cond)).scalar()
        return page(req,'records',rs=rs,ms=ms,n=n,start=start,end=end,mid=mid,offset=offset)
    except Exception as e:return err(req,e)
@app.get('/prices',dependencies=[Depends(auth)])
def prices(req:Request,start:str='',end:str='',mid:int=0,offset:int=0):
    try:
        cond=conditions(start,end,mid);offset=max(0,offset)
        with engine.connect() as c:
            ms=get_materials(c);g=select(records.c.day,records.c.material_id,materials.c.name,materials.c.unit,func.sum(records.c.quantity).label('q'),func.sum(records.c.amount).label('a')).join(materials).where(*cond).group_by(records.c.day,records.c.material_id,materials.c.name,materials.c.unit)
            rs=c.execute(g.order_by(records.c.day.desc(),materials.c.name).offset(offset).limit(100)).mappings().all();n=c.execute(select(func.count()).select_from(g.subquery())).scalar()
            summaries=c.execute(select(records.c.material_id,materials.c.name,materials.c.unit,func.sum(records.c.quantity).label('q'),func.sum(records.c.amount).label('a')).join(materials).where(*cond).group_by(records.c.material_id,materials.c.name,materials.c.unit)).mappings().all()
            summaries=sorted(summaries,key=lambda r:korean_key(r['name']))
        return page(req,'prices',rs=rs,ms=ms,summaries=summaries,n=n,start=start,end=end,mid=mid,offset=offset)
    except Exception as e:return err(req,e)
@app.get('/export.xlsx',dependencies=[Depends(auth)])
def export(start:str='',end:str='',mid:int=0):
    try:cond=conditions(start,end,mid)
    except ValueError as e:raise HTTPException(400,str(e))
    w=Workbook(write_only=True);s=w.create_sheet('매입기록');s.append(['매입일','원물번호','상품명','기존품명','매입량','매입총액','단가(기존값)','계산단가','기준단위(참고)'])
    def won_cell(v):
        cell=WriteOnlyCell(s,value=v);cell.number_format='#,##0"원"';return cell
    def safe(v):return "'"+v if isinstance(v,str) and v.startswith(('=','+','-','@')) else v
    with engine.connect() as c:
        for r in c.execute(select(records,materials.c.name,materials.c.unit).join(materials).where(*cond).order_by(records.c.day,records.c.id)).mappings():
            s.append([str(r['day']),code(r['material_id']),safe(r['name']),safe(r['original_name']),r['quantity'],won_cell(r['amount']),won_cell(r['original_price']),won_cell(r['amount']/r['quantity'] if r['quantity'] else None),safe(r['unit'])])
    b=io.BytesIO();w.save(b);b.seek(0);return StreamingResponse(b,media_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',headers={'Content-Disposition':'attachment; filename="purchase-records.xlsx"'})
@app.get('/backup',dependencies=[Depends(auth)])
def backup(req:Request):return page(req,'backup')
@app.get('/backup.json',dependencies=[Depends(auth)])
def backup_download():
    # Serialize against writes for a consistent snapshot; no credentials are included.
    with engine.begin() as c:
        serialize(c);data={tab.name:[dict(r) for r in c.execute(select(tab)).mappings()] for tab in [materials,aliases,rules,slips,lines,records,batches,audit]}
    b=io.BytesIO(json.dumps({'version':1,'data':data},ensure_ascii=False,default=str).encode());return StreamingResponse(b,media_type='application/json',headers={'Content-Disposition':'attachment; filename="chaesofarm-purchase-backup.json"'})
@app.get('/api/v1/materials',dependencies=[Depends(auth)])
def api_materials():
    with engine.connect() as c:return [{'id':code(r['id']),'name':r['name'],'unit':r['unit']} for r in get_materials(c)]
@app.get('/api/v1/daily-prices',dependencies=[Depends(auth)])
def api_prices(start:str,end:str,mid:int=0,offset:int=0,limit:int=1000):
    try:cond=conditions(start,end,mid)
    except ValueError as e:raise HTTPException(400,str(e))
    with engine.connect() as c:
        g=select(records.c.day,records.c.material_id,materials.c.name,materials.c.unit,func.sum(records.c.quantity).label('q'),func.sum(records.c.amount).label('a')).join(materials).where(*cond).group_by(records.c.day,records.c.material_id,materials.c.name,materials.c.unit).order_by(records.c.day,records.c.material_id).offset(max(0,offset)).limit(min(5000,max(1,limit)))
        return [{'day':str(r.day),'id':code(r.material_id),'name':r.name,'quantity':str(r.q),'amount':str(r.a),'unit_price':str(r.a/r.q) if r.q else None,'unit':r.unit} for r in c.execute(g)]
