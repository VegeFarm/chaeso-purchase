import os,hmac,hashlib,secrets,json,io,logging
from contextlib import asynccontextmanager
from bisect import bisect_left, bisect_right
from datetime import datetime,date,timedelta
from zoneinfo import ZoneInfo
from fastapi import FastAPI,Request,Depends,HTTPException,Form,UploadFile,File
from fastapi.security import HTTPBasic,HTTPBasicCredentials
from fastapi.responses import HTMLResponse,RedirectResponse,StreamingResponse,JSONResponse,Response
from starlette.concurrency import run_in_threadpool
from uuid import uuid4
from . import inventory_bridge as inv
from . import inventory_live
import asyncio
from . import shared_units as common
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
    init()
    inv.start()
    task = None
    if inv.ENABLED and not os.getenv('DATABASE_URL','').startswith('sqlite:'):
        task = asyncio.create_task(inventory_live.listen())
    try:yield
    finally:
        if task:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        inv.stop()
app=FastAPI(title='채소팜 매입·재고관리' if inv.ENABLED else '채소팜 매입관리',lifespan=lifespan,docs_url=None,redoc_url=None,openapi_url=None)
app.mount('/static', StaticFiles(directory=os.path.join(os.path.dirname(__file__),'static')), name='static')
t=Jinja2Templates(directory=os.path.join(os.path.dirname(__file__),'templates'))
t.env.globals.update(rm=code,csrf=TOKEN,normalize_unit=unit,inventory_enabled=inv.ENABLED,shared_enabled=common.ENABLED)
def fmt(x):
    if x is None:return '—'
    if isinstance(x,(int,float,Decimal)):
        return f'{x:,.8f}'.rstrip('0').rstrip('.')
    return str(x)
t.env.filters['num']=fmt
def quantity_label(q,u=''):
    if q is None:return '—'
    u=u or ''
    # A numeric unit such as 100g denotes a count of portions, not a suffix.
    return fmt(q)+((' × ' if u[0].isdigit() else ' ')+u if u else '')
t.env.filters['quantity_label']=quantity_label
def display_box(u):
    return 'BOX' if unit(u)=='BOX' else (u or '')
def compact_quantity_label(q,u=''):
    if q is None:return '—'
    u=display_box(u)
    if not u:return fmt(q)
    return fmt(q)+(' × ' if u[0].isdigit() else ' ' if u.startswith('(') else '')+u
t.env.filters['compact_quantity_label']=compact_quantity_label
t.env.filters['display_box']=display_box
def money(x):
    if x is None:return '—'
    return f'{Decimal(str(x)).quantize(Decimal("1"),rounding=ROUND_HALF_UP):,}원'
t.env.filters['money']=money
t.env.filters['balance']=shown_balance
def price_label(value,unit=''):
    return money(value)+(('/'+unit) if value is not None and unit else '')
t.env.filters['price_label']=price_label
t.env.globals.update(cost_price=cost_price,display_qty=display_qty,row_display_qty=row_display_qty)

def korean_key(x):
    # Modern Hangul syllables sort in 가나다 order, independent of DB locale.
    return unicodedata.normalize('NFKC',str(x)).casefold()

@app.middleware('http')
async def headers(req,call_next):
    r=await call_next(req)
    r.headers['Cache-Control']='no-store'
    r.headers['X-Content-Type-Options']='nosniff'
    r.headers['Referrer-Policy']='no-referrer'
    frame=req.url.path.startswith('/inventory/frame/')
    r.headers['X-Frame-Options']='SAMEORIGIN' if frame else 'DENY'
    if frame:
        r.headers['Content-Security-Policy']="default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'self'; base-uri 'none'; object-src 'none'"
    else:
        r.headers['Content-Security-Policy']="default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"+("; frame-src 'self'" if inv.ENABLED else '')
    return r
@app.get('/health')
def health():
    try:
        with engine.connect() as c:c.execute(select(lock.c.id)).scalar_one()
        if not inv.healthy():return JSONResponse({'ok':False,'inventory':'unavailable'},503)
        return {'ok':True}
    except Exception:return JSONResponse({'ok':False},503)

@app.get('/inventory/{view}',dependencies=[Depends(auth)])
def inventory_view(req:Request,view:str):
    if inv.ENABLED and view=='products':return inventory_products(req)
    if not inv.ENABLED or view not in ('today','flow'):raise HTTPException(404)
    if view=='flow':return go('/inventory/today')
    return page(req,'inventory_today',inventory_hash='overview')

@app.get('/inventory/frame/{asset:path}',dependencies=[Depends(auth)])
def inventory_frame(asset:str):
    if not inv.ENABLED:raise HTTPException(404)
    if asset not in ('','app.js','inventory-trend.js','inventory-trend.css','count-editor.js','count-editor.css'):raise HTTPException(404)
    try:
        r=inv.request('/'+asset)
    except inv.InventoryUnavailable as exc:
        return HTMLResponse(str(exc),status_code=503)
    return Response(r.content,status_code=r.status_code,headers={'Content-Type':r.headers.get('Content-Type','application/octet-stream')})

def stock_key_ok(req):
    secret=os.getenv('STOCK_API_TOKEN','')
    return len(secret)>=32 and hmac.compare_digest(req.headers.get('Authorization','').encode(),('Bearer '+secret).encode())

@app.get('/api/unit-rules')
def unit_rules(req:Request):
    if not stock_key_ok(req):return JSONResponse({'error':'stock 인증 필요'},401)
    try:
        with engine.connect() as c:
            snapshot=common.stock_payload(c)
        # Older clients ignore unknown keys. Never let them treat a count
        # conversion as an unrelated weight-only or unconverted rule.
        if req.headers.get('X-Unit-Rules') != '2' and any(row.get('links') for row in snapshot['rules']):
            return JSONResponse({'error':'stock 앱 업데이트 후 규칙을 새로고침하세요.'},409)
        return snapshot
    except ValueError as exc:return JSONResponse({'error':str(exc)},409)

def stale_rules(body):
    try:
        payload=json.loads(body)
        if not isinstance(payload,dict):return True
        with engine.connect() as c:
            version=payload.get('rulesVersion')
            current=common.stock_payload(c)
            if current['enabled'] and version==current['version']:return False
            if not current['enabled'] and not version:return False
            # Existing receipts are idempotent even when the rule has since changed.
            # The inventory worker checks the digest of the full original request.
            if payload.get('requestId') and inspect(c).has_table('cf_inventory_events'):
                if c.execute(text('SELECT 1 FROM cf_inventory_events WHERE key_id=:k'),
                             {'k':str(payload['requestId'])}).first():return False
            return True
    except (TypeError,ValueError):return True

async def inventory_forward(req:Request,operation:str,stock=False):
    if not inv.ENABLED:raise HTTPException(404)
    if req.method=='POST':
        chunks=[];size=0
        async for chunk in req.stream():
            size+=len(chunk)
            if size>400000:raise HTTPException(413,'요청 크기 초과')
            chunks.append(chunk)
        body=b''.join(chunks)
    else:body=None
    hdr={}
    for key in ('Content-Type','X-Farm'):
        if key in req.headers:hdr[key]=req.headers[key]
    if stock:
        bearer=req.headers.get('Authorization','')
        if not bearer.startswith('Bearer '):return JSONResponse({'error':'stock 인증 필요'},401)
        hdr['Authorization']=bearer
        if operation=='register':
            if not stock_key_ok(req):return JSONResponse({'error':'stock 인증 필요'},401)
            if await run_in_threadpool(stale_rules,body):
                return JSONResponse({'error':'상품 환산규칙이 바뀌었습니다. stock 최신 버전에서 제품별 합계를 다시 열어 확인하세요.'},409)
    params={'date':req.query_params['date']} if operation=='archive' and 'date' in req.query_params else None
    try:
        r=await run_in_threadpool(lambda:inv.request('/api/'+operation,req.method,body=body,headers=hdr,params=params))
    except inv.InventoryUnavailable as exc:
        return JSONResponse({'error':str(exc)},503)
    return Response(r.content,status_code=r.status_code,headers={'Content-Type':r.headers.get('Content-Type','application/json')})

@app.get('/inventory/api/live',dependencies=[Depends(auth)])
async def stock_events():
    if not inv.ENABLED:raise HTTPException(404)
    return StreamingResponse(inventory_live.stream(),media_type='text/event-stream',
                             headers={'X-Accel-Buffering':'no'})

@app.api_route('/inventory/api/{operation}',methods=['GET','POST'],dependencies=[Depends(auth)])
async def inventory_api(req:Request,operation:str):
    if operation not in ('state','archive','edit','reset','close','undo','retry','ack'):raise HTTPException(404)
    return await inventory_forward(req,operation)

@app.get('/api/stock')
async def inventory_stock(req:Request):
    return await inventory_forward(req,'stock',True)

@app.post('/api/register')
async def inventory_register(req:Request):
    return await inventory_forward(req,'register',True)
def page(req,view,**kw):
    count=kw.get('pending_count',kw.get('pending'))
    if count is None and view!='error':
        with engine.connect() as c:
            count=c.execute(select(func.count()).select_from(lines.join(slips)).where(
                slips.c.cancelled==False, visible_line(),
                lines.c.status.not_in(['대기','입력완료','미사용제외','음수제외']))).scalar()
    reviews=0
    if view!='error':
        with engine.connect() as c:
            reviews=c.execute(select(func.count()).select_from(lines.join(slips)).where(*review_conditions())).scalar_one()
    kw['review_count']=reviews
    kw['nav_count']=(count or 0)+reviews
    return t.TemplateResponse(request=req,name='index.html',context={'view':view,**kw})
def err(req,e):
    if isinstance(e,SQLAlchemyError):logging.error('DB 작업 실패: %s',type(e).__name__);msg='DB 작업 실패. 변경은 취소되었습니다. 중복 또는 연결 상태를 확인하세요.'
    elif isinstance(e,(ValueError,StatementFetchError)):msg=str(e)
    else:logging.error('작업 실패: %s',type(e).__name__);msg='처리 실패. 입력 파일/값을 확인하세요. 변경은 취소되었습니다.'
    return page(req,'error',message=msg)
def go(url):return RedirectResponse(url,303)
def get_materials(c):return sorted(c.execute(select(materials)).mappings().all(),key=lambda r:(korean_key(r['name']),r['id']))
def get_lines(c,i):return c.execute(select(lines,materials.c.name.label('current_name')).outerjoin(materials,lines.c.material_id==materials.c.id).where(lines.c.slip_id==i,visible_line()).order_by(lines.c.id)).mappings().all()
def chart_groups(rows, single, price_unit=''):
    # Group actual purchase days, not fabricated zero-price observations.
    result={}
    for grain in ('day','week','month'):
        groups={}
        for r in rows:
            d=r['day']
            key=d if grain=='day' else d-timedelta(days=d.weekday()) if grain=='week' else d.replace(day=1)
            q,a,dq=groups.get(key,(Decimal(0),Decimal(0),Decimal(0)))
            groups[key]=(q+r['q'] if single else Decimal(0),a+r['a'],dq+r['display_q'] if single else Decimal(0))
        result[grain]=[{'day':str(d),'qty':str(dq) if single else None,'amount':str(a),'avg':str(cost_price(a,q)) if single and q else None,'qty_label':fmt(dq) if single else None,'amount_label':money(a),'avg_label':price_label(cost_price(a,q),price_unit) if single and q else '—'} for d,(q,a,dq) in sorted(groups.items())]
    return result

def purchase_analysis(history, visible_days, anchor):
    """Weighted calendar-window prices, without looking past each reference day."""
    dates=[r['day'] for r in history]
    sums_q=[Decimal(0)]; sums_a=[Decimal(0)]
    prices=[]; valid_dates=[]; valid_prices=[]
    for r in history:
        sums_q.append(sums_q[-1]+r['q']); sums_a.append(sums_a[-1]+r['a'])
        price=cost_price(r['a'],r['q']); prices.append(price)
        if price is not None:
            valid_dates.append(r['day']); valid_prices.append(price)
    def window(d,n):
        lo=bisect_left(dates,d-timedelta(days=n-1)); hi=bisect_right(dates,d)
        return cost_price(sums_a[hi]-sums_a[lo],sums_q[hi]-sums_q[lo])
    def change(current,previous):
        return (current-previous)*100/previous if current is not None and previous not in (None,0) else None
    def prior(d):
        idx=bisect_left(valid_dates,d)-1
        return (valid_dates[idx],valid_prices[idx]) if idx>=0 else (None,None)
    result={}
    for d in visible_days:
        idx=bisect_left(dates,d)
        current=prices[idx] if idx<len(dates) and dates[idx]==d else None
        prev_day,prev_price=prior(d)
        result[d]=dict(previous_day=prev_day,previous_price=prev_price,change=change(current,prev_price),avg7=window(d,7),avg30=window(d,30))
    idx=bisect_right(valid_dates,anchor)-1
    latest_day=valid_dates[idx] if idx>=0 else None
    latest_price=valid_prices[idx] if idx>=0 else None
    previous_day,previous_price=prior(latest_day) if latest_day else (None,None)
    lo=bisect_left(valid_dates,anchor-timedelta(days=29)); hi=bisect_right(valid_dates,anchor)
    recent=valid_prices[lo:hi]; avg30=window(anchor,30)
    summary=dict(anchor=anchor,latest_day=latest_day,latest_price=latest_price,previous_day=previous_day,previous_price=previous_price,change=change(latest_price,previous_price),avg7=window(anchor,7),avg30=avg30,vs30=change(latest_price,avg30),low30=min(recent) if recent else None,high30=max(recent) if recent else None)
    return result,summary

def percent_label(value):
    if value is None:return '—'
    rounded=value.quantize(Decimal('0.1'),rounding=ROUND_HALF_UP)
    return ('+' if rounded>0 else '')+f'{rounded if rounded else Decimal("0.0"):.1f}%'
t.env.filters['percent_label']=percent_label

def change_class(value):
    if value is None:return 'muted'
    rounded=value.quantize(Decimal('0.1'),rounding=ROUND_HALF_UP)
    return 'price-up' if rounded>0 else 'price-down' if rounded<0 else ''
t.env.filters['change_class']=change_class

@app.get('/classic',dependencies=[Depends(auth)])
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
            selected=next((m for m in ms if m['id']==mid),None)
            price_unit=selected['unit'] if selected else ''
            display_unit=(selected['display_unit'] or selected['unit']) if selected else ''
            df=selected['display_factor'] if selected else None
            total=c.execute(select(func.sum(records.c.amount)).where(records.c.day==today,visible_record())).scalar() or 0
            month=c.execute(select(func.sum(records.c.amount)).where(records.c.day>=today.replace(day=1),records.c.day<=today,visible_record())).scalar() or 0
            count=len(ms);pending=c.execute(select(func.count()).select_from(lines.join(slips)).where(slips.c.cancelled==False,visible_line(),lines.c.status.not_in(['대기','입력완료','미사용제외','음수제외']))).scalar()
            summaries=c.execute(select(records.c.material_id,materials.c.name,materials.c.unit,materials.c.display_unit,materials.c.display_factor,func.sum(records.c.quantity).label('q'),func.sum(records.c.amount).label('a'),*display_aggregates()).select_from(record_source()).where(*cond).group_by(records.c.material_id,materials.c.name,materials.c.unit,materials.c.display_unit,materials.c.display_factor)).mappings().all()
            summaries=sorted((dict(r,display_q=grouped_display_qty(r,r['display_factor'])) for r in summaries),key=lambda r:korean_key(r['name']))
            amount=sum((r['a'] for r in summaries),Decimal(0))
            qty=summaries[0]['q'] if mid and summaries else None
            avg=cost_price(amount,qty)
            g=select(records.c.day,func.sum(records.c.amount).label('a')).select_from(records)
            if mid:g=g.add_columns(func.sum(records.c.quantity).label('q'),*display_aggregates()).select_from(record_source())
            daily=c.execute(g.where(*cond).group_by(records.c.day).order_by(records.c.day)).mappings().all()
            analysis=None
            if mid:
                daily=[dict(r,display_q=grouped_display_qty(r,df)) for r in daily]
                anchor=day(end) if end else max(today,daily[-1]['day']) if daily else today
                history=c.execute(select(records.c.day,func.sum(records.c.quantity).label('q'),func.sum(records.c.amount).label('a')).where(*conditions('',str(anchor),mid)).group_by(records.c.day).order_by(records.c.day)).mappings().all()
                detail,analysis=purchase_analysis(history,[r['day'] for r in daily],anchor)
                daily=[dict(r,**detail[r['day']]) for r in daily]
            n=len(daily) if mid else 0
            rs=list(reversed(daily))[offset:offset+100] if mid else []
            chart=chart_groups(daily,bool(mid),price_unit)
            amount_top=sorted(summaries,key=lambda r:(-r['a'],korean_key(r['name']),r['material_id']))[:10]
            qty_top=sorted(summaries,key=lambda r:(-r['display_q'],korean_key(r['name']),r['material_id']))[:10]
        return page(req,'home',preset=period or ('today' if start==end==str(today) else ''),today=today,total=total,month=month,count=count,pending=pending,ms=ms,start=start,end=end,mid=mid,offset=offset,n=n,rs=rs,summaries=summaries,amount=amount,qty=(summaries[0]['display_q'] if summaries else Decimal(0)) if mid else None,avg=avg,selected=selected,price_unit=price_unit,display_unit=display_unit,chart=chart,amount_top=amount_top,qty_top=qty_top,analysis=analysis)
    except Exception as e:return err(req,e)
@app.get('/materials',dependencies=[Depends(auth)])
def materials_page(req:Request,edit:int=0,inventory_edit:int=0,seed_name:str=''):
    with engine.connect() as c:
        ms=get_materials(c)
        locked=set(c.execute(select(records.c.material_id).union(select(rules.c.material_id))).scalars())
    return page(req,'materials',ms=ms,locked=locked,edit=edit,focus=next((m for m in ms if m['id']==edit),None))

def inventory_products(req:Request,notice=''):
    try:
        state=inv.master_state()
        with engine.connect() as c:
            managed = common.configs(c) if common.ENABLED else {}
            managed_ids = {int(i) for i in managed} if common.ENABLED else None
            query=select(rules,materials.c.unit.label('base')).join(materials).where(rules.c.active==True)
            rows=sorted(c.execute(query).mappings().all(),key=lambda r:(korean_key(r['original']),r['id']))
        selected={x['id']:x['name'] for x in state['setup'] if x.get('id') and not x.get('disabled')}
        available={r['material_id'] for r in rows}
        missing=sorted(name for mid,name in selected.items() if mid not in available)
        return page(req,'inventory_products',rs=rows,selected_ids=selected,managed_ids=managed_ids,managed=managed,changes=[x for x in state['setup'] if x.get('unitChange')],inventory=state,missing_rules=missing,notice=notice)
    except inv.InventoryUnavailable as exc:
        return page(req,'error',message=str(exc))

@app.post('/inventory/products',dependencies=[Depends(auth),Depends(csrf)])
def inventory_product_switch(req:Request,version:str=Form(...),work_date:str=Form(...),
                             material_id:int=Form(0),action:str=Form(...)):
    if not inv.ENABLED:raise HTTPException(404)
    if action not in ('enable','disable','start','applyUnit'):raise HTTPException(400)
    try:
        inv.master_write({'start':'masterActivate','applyUnit':'masterApplyUnit'}.get(action,'masterToggle'),
            {'version':version,'date':work_date,'requestId':str(uuid4()),'id':material_id,'enable':action=='enable'})
        return go('/inventory/today' if action=='start' else '/inventory/products')
    except (ValueError,inv.InventoryUnavailable) as exc:
        return inventory_products(req,notice=str(exc))

@app.post('/materials',dependencies=[Depends(auth),Depends(csrf)])
def material_add(req:Request,material_name:str=Form(...),base_unit:str=Form(''),display_unit:str=Form(''),display_factor:str=Form('')):
    try:
        with engine.begin() as c:
            serialize(c)
            if lookup(c,material_name):raise ValueError('이미 등록된 원물 또는 과거 이름입니다.')
            i=add_material(c,material_name,base_unit,display_unit,display_factor);log(c,'원물 생성',{'code':code(i),'name':material_name})
        return go('/materials')
    except Exception as e:return err(req,e)
@app.post('/materials/{i}',dependencies=[Depends(auth),Depends(csrf)])
def material_edit(req:Request,i:int,material_name:str=Form(...),base_unit:str=Form(''),display_unit:str=Form(''),display_factor:str=Form('')):
    try:
        with engine.begin() as c:
            serialize(c)
            old=c.execute(select(materials.c.unit).where(materials.c.id==i)).scalar_one()
            display_units(base_unit,display_unit,display_factor)
            if inv.ENABLED and old!=base_unit.strip():
                stored=c.execute(text('SELECT body FROM cf_inventory_head WHERE id=1')).scalar_one_or_none()
                if stored:
                    head=json.loads(stored)
                    if head.get('active') and any(x.get('id')==i for x in head.get('setup',[])):
                        raise ValueError('운영 중 재고 연결 원물의 기록단위는 이력 보호를 위해 변경할 수 없습니다.')
            if old and old!=base_unit.strip() and (c.execute(select(records.c.id).where(records.c.material_id==i).limit(1)).first() or c.execute(select(rules.c.id).where(rules.c.material_id==i).limit(1)).first()):
                raise ValueError('매입기록이나 환산규칙이 있는 원물은 기록단위를 바꿀 수 없습니다.')
            rename(c,i,material_name,base_unit,display_unit,display_factor)
            if common.ENABLED:common.refresh_box(c,i)
        return go('/materials')
    except Exception as e:return err(req,e)
@app.get('/rules',dependencies=[Depends(auth)])
def rule_page(req:Request,original:str='',source_unit:str='',mid:int=0,repair:int=0):
    with engine.connect() as c:
        ms=get_materials(c);rs=sorted(c.execute(select(rules,materials.c.name.label('material_name'),materials.c.unit.label('base')).outerjoin(materials)).mappings().all(),key=lambda r:(korean_key(r['original']),r['id']))
        extra={}
        if common.ENABLED:
            cfg=common.configs(c)
            extra={'shared_config':cfg,
                   'show_transfer':any(not row['reason'] for row in common.candidates(c))}
    focus=next((r for r in rs if r['id']==repair or (not repair and original and key(original)==key(r['original']))),None)
    return page(req,'rules',focus=focus,ms=ms,rs=rs,original=original,source_unit=source_unit,mid=mid,repair=repair,**extra)
@app.post('/rules',dependencies=[Depends(auth),Depends(csrf)])
def rule_save(req:Request,original:str=Form(...),material_id:int=Form(...),source_unit:str=Form(''),multiplier:str=Form(...),use:str=Form(...),replace:str=Form(''),shared_json:str=Form(''),shared_before:str=Form(''),box_mode:str=Form('')):
    try:
        with engine.begin() as c:
            serialize(c)
            common.save(c,material_id,shared_json,shared_before)
            enabled=active(use)
            if enabled:
                multiplier=common.purchase_multiplier(c,material_id,source_unit,multiplier,box_mode)
            save_rule(c,original,material_id,source_unit,multiplier,enabled,replace=='yes')
        return go('/rules')
    except Exception as e:return err(req,e)
@app.get('/rules/transfer',dependencies=[Depends(auth)])
def transfer_page(req:Request,done:int=0):
    if not common.ENABLED:raise HTTPException(404)
    with engine.connect() as c:
        rows=common.candidates(c)
        count=len(common.configs(c))
    return page(req,'transfer',candidates=rows,fingerprint=common.digest(rows),done=done,
                ready=sum(not r['reason'] for r in rows),managed=count)

@app.post('/rules/transfer',dependencies=[Depends(auth),Depends(csrf)])
def transfer(req:Request,fingerprint:str=Form(...),chosen:list[int]=Form([])):
    if not common.ENABLED:raise HTTPException(404)
    try:
        with engine.begin() as c:
            serialize(c)
            rows=common.candidates(c)
            if common.digest(rows)!=fingerprint:
                raise ValueError('설정이 변경되었습니다. 기존 규칙 가져오기를 다시 열어 주세요.')
            ids=set(chosen)
            if not ids or not ids.issubset({r['mid'] for r in rows if not r['reason']}):
                raise ValueError('가져올 수 있는 상품을 선택하세요.')
            for r in rows:
                if r['mid'] in ids:common.write_config(c,{'id':r['mid']},r['cfg'])
            common.stock_payload(c)
        return go('/rules/transfer?done='+str(len(ids)))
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
        stats={r[0]:r[1] for r in c.execute(select(lines.c.slip_id,func.count()).where(lines.c.slip_id.in_([x['id'] for x in ss]),visible_line(),lines.c.status.not_in(['대기','입력완료','미사용제외','음수제외'])).group_by(lines.c.slip_id))}
        drafts=set(c.execute(select(lines.c.slip_id).where(lines.c.slip_id.in_([x['id'] for x in ss]),lines.c.status=='대기')).scalars())
        # Match the expense ledger. Use a signed line sum only for missing transfer totals.
        ids=[x['id'] for x in ss if x['total'] is None]
        fallback=dict(c.execute(select(lines.c.slip_id,func.sum(lines.c.amount))
            .where(lines.c.slip_id.in_(ids)).group_by(lines.c.slip_id)
            .having(or_(func.min(lines.c.quantity)<0,func.min(lines.c.amount)<0))).all()) if ids else {}
        ss=[dict(x,shown_total=fallback.get(x['id'],x['total'])) for x in ss]
    return page(req,'slips',drafts=drafts,ss=ss,stats=stats,offset=offset)
@app.get('/slips/{i}',dependencies=[Depends(auth)])
def slip_detail(req:Request,i:int,duplicate:int=0):
    with engine.connect() as c:
        s=c.execute(select(slips).where(slips.c.id==i)).mappings().first()
        if not s:raise HTTPException(404)
        ls=get_lines(c,i);preview={}
        bonus_count=c.execute(select(func.count()).select_from(lines).where(lines.c.slip_id==i,lines.c.quantity>=0,lines.c.amount==0)).scalar_one()
        excluded_count,excluded_amount=c.execute(select(func.count(),func.sum(lines.c.amount))
            .where(lines.c.slip_id==i,or_(lines.c.quantity<0,lines.c.amount<0))).one()
        for r in ls:
            if not s['cancelled'] and not s['legacy'] and r['status']!='입력완료':
                if r['status']=='미사용제외':
                    out=reactivation_preview(c,r)
                    if out:preview[r['id']]=dict(out,reactivated=True)
                else:
                    try:preview[r['id']]=resolve(c,r,preview=True)
                    except ValueError:preview[r['id']]={'status':'환산 확인 필요'}
        total=sum((r['amount'] for r in ls),Decimal(0));applied=Decimal(0) if s['cancelled'] else sum((r['amount'] for r in ls if r['status']=='입력완료'),Decimal(0))
        total+=excluded_amount or Decimal(0)
        ms=get_materials(c) if preview else []
    return page(req,'slip',slip_reviews=sum(bool(x['review_key']) for x in ls) if not s.cancelled else 0,ms=ms,s=s,ls=ls,preview=preview,duplicate=duplicate,total=total,applied=applied,shown_total=total if excluded_count and s['total'] is None else s['total'],check_total=True,excluded_count=excluded_count,excluded_amount=excluded_amount,bonus_count=bonus_count)
@app.post('/slips/{i}/process',dependencies=[Depends(auth),Depends(csrf)])
def slip_process(req:Request,i:int,mode:str=Form('pending'),confirm:str=Form('')):
    try:
        if confirm!='yes':raise ValueError('확인 체크가 필요합니다.')
        with engine.begin() as c:
            serialize(c)
            if mode=='cancel':cancel(c,i)
            elif mode=='pending':process(c,i)
            elif mode=='all':raise ValueError('전체 재처리 기능은 삭제되었습니다. 매입기록에서 수량을 수정하세요.')
            else:raise ValueError('처리 방식 오류')
        return go(f'/slips/{i}')
    except Exception as e:return err(req,e)
def rule_connection_status(c):
    # Match by immutable material_id, never by names. Read-only inspection.
    ms=get_materials(c)
    material_ids={m['id'] for m in ms}
    all_rules=c.execute(select(rules).order_by(rules.c.id)).mappings().all()
    by_material={}
    orphan=[]
    for r in all_rules:
        if r['material_id'] not in material_ids:
            orphan.append(r)
        else:
            by_material.setdefault(r['material_id'],[]).append(r)
    missing=[m for m in ms if m['id'] not in by_material]
    inactive=[dict(m,rule_count=len(by_material[m['id']]),first_rule_id=by_material[m['id']][0]['id']) for m in ms if m['id'] in by_material and not any(r['active'] for r in by_material[m['id']])]
    return missing,sorted(orphan,key=lambda r:(korean_key(r['original']),r['id'])),inactive

def review_conditions():
    return (slips.c.cancelled==False,slips.c.legacy==False,visible_line(),
            lines.c.status=='입력완료',lines.c.review_key.is_not(None))

def closed_dates(c):
    if not inspect(c).has_table('cf_inventory_days'):return set()
    return {str(d) for d in c.execute(text('SELECT day FROM cf_inventory_days')).scalars()}

def review_rows(c,ids=None):
    q=select(lines.c.id,lines.c.original,lines.c.quantity,lines.c.unit,lines.c.applied_multiplier,
             lines.c.review_unit,lines.c.review_key,slips.c.id.label('sid'),slips.c.day,slips.c.number,
             records.c.id.label('rid'),records.c.quantity.label('posted'),records.c.amount,
             materials.c.unit.label('base'),materials.c.name).select_from(
             lines.join(slips).join(records,records.c.line_id==lines.c.id).join(materials,materials.c.id==records.c.material_id)
             ).where(*review_conditions()).order_by(slips.c.day.desc(),lines.c.id.desc())
    q=q.where(lines.c.id.in_(ids)) if ids is not None else q.limit(200)
    rows=[]
    for r in c.execute(q).mappings():
        signature=hashlib.sha256(f'{r.review_key}|{r.rid}|{r.posted}|{r.base}'.encode()).hexdigest()
        rows.append(dict(r,stamp=f'{r.id}-{signature}'))
    return rows

@app.post('/pending/unit-review',dependencies=[Depends(auth),Depends(csrf)])
def unit_review(req:Request,stamp:list[str]=Form(default=[]),action:str=Form(''),quantity:str=Form(''),closed_ack:str=Form(''),all_ack:str=Form('')):
    try:
        if action not in ('accept','correct','all') or not 1<=len(stamp)<=200 or (action!='all' and len(stamp)!=1):
            raise ValueError('확인할 품목을 다시 선택하세요.')
        if action=='all' and all_ack!='yes':raise ValueError('전체 확인 체크가 필요합니다.')
        ids=[int(x.split('-',1)[0]) for x in stamp]
        with engine.begin() as c:
            serialize(c)
            if action=='correct' and c.dialect.name=='postgresql':
                c.execute(text('SELECT pg_advisory_xact_lock(873644012)'))
            rows=review_rows(c,ids)
            if len(rows)!=len(ids) or set(stamp)!={r['stamp'] for r in rows}:
                raise ValueError('이미 확인했거나 수량이 바뀌었습니다. 확인 필요 목록을 새로고침하세요.')
            for r in rows:
                if action=='correct':
                    if str(r['day']) in closed_dates(c) and closed_ack!='yes':
                        raise ValueError('마감된 날짜입니다. 마감 기록과 이월 재고를 별도로 대조한다는 확인이 필요합니다.')
                    correct_record_quantity(c,r['rid'],number(quantity,True))
                c.execute(update(lines).where(lines.c.id==r['id']).values(review_key=None))
                log(c,'단위 확인 완료',dict(line_id=r['id'],record_id=r['rid'],action=action,previous=r['posted'],actual=quantity if action=='correct' else r['posted']))
        return go('/pending#unit-review')
    except Exception as e:return err(req,e)

@app.get('/pending',dependencies=[Depends(auth)])
def pending(req:Request,selected:int|None=None,applied:int|None=None,excluded:int=0,remaining:int=0,reactivated:int|None=None,react_offset:int=0):
    with engine.connect() as c:
        cond=(slips.c.cancelled==False,visible_line(),lines.c.status.not_in(['대기','입력완료','미사용제외','음수제외']))
        rs=c.execute(select(lines,slips.c.number,slips.c.day,slips.c.legacy).join(slips).where(*cond).order_by(slips.c.day.desc(),lines.c.id.desc()).limit(500)).mappings().all()
        pending_count=c.execute(select(func.count()).select_from(lines.join(slips)).where(*cond)).scalar_one()
        missing,orphan,inactive=rule_connection_status(c)
        # Only merge a missing-material notice when its exact normalized name/alias
        # identifies a visible pending line. Keep all real transaction lines separate.
        missing_by_id={m['id']:m for m in missing}
        alias_ids=dict(c.execute(select(aliases.c.name_key,aliases.c.material_id)).all())
        known=common.configs(c) if common.ENABLED else {}
        rule_map={rule.name_key:rule for rule in c.execute(
            select(rules,materials.c.name.label('material_name'),materials.c.unit.label('base')).outerjoin(materials)
        ).mappings()}
        covered=set()
        pending_rows=[]
        for r in rs:
            k=key(r['original'])
            rule=rule_map.get(k)
            mid=alias_ids.get(k) if rule is None else None
            material=missing_by_id.get(mid)
            if material:covered.add(mid)
            if rule is None:
                status='원물 확인 필요' if mid is None else '환산규칙 누락'
            elif rule.material_name is None:
                status='연결 원물 없음'
            else:
                try:
                    status=common.resolve_purchase(c,r,rule,{'name':rule.material_name,'unit':rule.base},known=known)['status']
                except ValueError:
                    status='환산 확인 필요'
                if status=='입력완료':
                    status='등록 가능'
                elif status=='미사용제외':
                    status='미사용 제외 예정'
            if r.legacy:
                status='이전 전표'
            elif r.manual_quantity is not None:
                status='수동 수정 확인'
            elif r.status=='대기' and status in ('등록 가능','미사용 제외 예정'):
                status='전표 상세에서 등록'
            pending_rows.append(dict(r,missing_material=material,mid=mid,rule=rule,
                needs_material=rule is None and mid is None,preview_status=status))
        rs=pending_rows
        missing=[m for m in missing if m['id'] not in covered]
        # Use the same Unicode name normalization as the existing resolver.
        active_keys=set(c.execute(select(rules.c.name_key).where(rules.c.active==True)).scalars())
        posted=select(records.c.id).where(records.c.line_id==lines.c.id).exists()
        candidates=c.execute(select(lines,slips.c.number,slips.c.day).join(slips).where(slips.c.cancelled==False,slips.c.legacy==False,visible_line(),lines.c.status=='미사용제외',lines.c.manual_quantity.is_(None),~posted).order_by(slips.c.day.desc(),lines.c.id.desc())).mappings()
        matches=[r for r in candidates if key(r['original']) in active_keys]
        react_count=len(matches)
        react_offset=min(max(0,react_offset),max(0,((react_count-1)//500)*500))
        reactivated_rows=[]
        for r in matches[react_offset:react_offset+500]:
            out=reactivation_preview(c,r)
            if out:reactivated_rows.append(dict(r,preview=out))
        ms=get_materials(c) if rs else []
        reviews=review_rows(c)
        closed=closed_dates(c) if reviews else set()
    return page(req,'pending',reviews=reviews,closed=closed,ms=ms,selected=selected,rs=rs,applied=applied,excluded=excluded,remaining=remaining,pending_count=pending_count,missing=missing,orphan=orphan,inactive=inactive,reactivated_rows=reactivated_rows,react_count=react_count,react_offset=react_offset,reactivated=reactivated)
@app.post('/pending/selected',dependencies=[Depends(auth),Depends(csrf)])
def pending_selected(req:Request,line_ids:list[int]=Form(default=[]),confirm:str=Form('')):
    try:
        ids=sorted(set(line_ids))
        if confirm!='yes' or not 1<=len(ids)<=500:
            raise ValueError('등록할 품목을 선택하고 확인하세요.')
        with engine.begin() as c:
            serialize(c)
            rows=c.execute(select(lines).join(slips).where(
                lines.c.id.in_(ids),slips.c.cancelled==False,slips.c.legacy==False,
                visible_line(),lines.c.manual_quantity.is_(None),
                lines.c.status.not_in(['대기','입력완료','미사용제외','음수제외']))).mappings().all()
            if len(rows)!=len(ids):
                raise ValueError('품목 상태가 변경되었습니다. 목록을 다시 확인하세요.')
            for row in rows:
                result=resolve(c,row)
                if result['status']!='입력완료':
                    raise ValueError('선택한 품목의 환산규칙을 확인하세요.')
                slip=c.execute(select(slips).where(slips.c.id==row['slip_id'])).mappings().one()
                apply_line(c,slip,row,result)
            log(c,'미등록 품목 선택 등록',{'line_ids':ids})
        return go(f'/pending?selected={len(ids)}#pending-lines')
    except Exception as e:return err(req,e)

@app.post('/pending/reactivate',dependencies=[Depends(auth),Depends(csrf)])
def pending_reactivate(req:Request,line_ids:list[int]=Form(default=[]),confirm:str=Form('')):
    try:
        if confirm!='yes':raise ValueError('선택 품목 등록 확인 체크가 필요합니다.')
        with engine.begin() as c:
            serialize(c)
            n=register_reactivated(c,line_ids)
        return go(f'/pending?reactivated={n}#reactivated-lines')
    except Exception as e:return err(req,e)
@app.post('/pending/process',dependencies=[Depends(auth),Depends(csrf)])
def pending_process(req:Request,confirm:str=Form('')):
    try:
        if confirm!='yes':raise ValueError('일괄 반영 확인 체크가 필요합니다.')
        with engine.begin() as c:
            serialize(c)
            eligible=lines.join(slips)
            cond=(slips.c.cancelled==False,slips.c.legacy==False,visible_line(),lines.c.status.not_in(['대기','입력완료','미사용제외','음수제외']))
            ids=[r[0] for r in c.execute(select(lines.c.id).select_from(eligible).where(*cond))]
            slip_ids=c.execute(select(lines.c.slip_id).select_from(eligible).where(*cond).distinct()).scalars().all()
            for i in slip_ids:process(c,i,bulk=True)
            # Count the result for the exact lines eligible before this run.
            stats={}
            for pos in range(0,len(ids),500):
                for status,n in c.execute(select(lines.c.status,func.count()).where(lines.c.id.in_(ids[pos:pos+500])).group_by(lines.c.status)):
                    stats[status]=stats.get(status,0)+n
            a=stats.get('입력완료',0);x=stats.get('미사용제외',0);r=len(ids)-a-x
            log(c,'미처리 품목 일괄 반영',{'applied':a,'excluded':x,'remaining':r})
        return go(f'/pending?applied={a}&excluded={x}&remaining={r}')
    except Exception as e:return err(req,e)
def conditions(start,end,mid):
    cond=[visible_record()]
    if start:cond.append(records.c.day>=day(start))
    if end:cond.append(records.c.day<=day(end))
    if start and end and day(start)>day(end):raise ValueError('조회 시작일이 종료일 이후입니다.')
    if mid:cond.append(records.c.material_id==mid)
    return cond
@app.get('/records',dependencies=[Depends(auth)])
def record_page(req:Request,start:str='',end:str='',mid:int=0,offset:int=0,corrected:int=0):
    try:
        cond=conditions(start,end,mid);offset=max(0,offset)
        with engine.connect() as c:
            ms=get_materials(c);rs=c.execute(select(records,materials.c.name,materials.c.unit,materials.c.display_unit,materials.c.display_factor,lines.c.quantity.label('source_quantity'),lines.c.unit.label('source_unit'),lines.c.manual_quantity,lines.c.converted_quantity.label('baseline_quantity')).select_from(record_source()).where(*cond).order_by(records.c.day.desc(),records.c.id.desc()).offset(offset).limit(100)).mappings().all();n=c.execute(select(func.count()).select_from(records).where(*cond)).scalar()
        return page(req,'records',presets=presets_for(datetime.now(ZoneInfo('Asia/Seoul')).date(),'records'),rs=rs,ms=ms,n=n,start=start,end=end,mid=mid,offset=offset,corrected=corrected)
    except Exception as e:return err(req,e)
@app.post('/records/{record_id}/quantity',dependencies=[Depends(auth),Depends(csrf)])
def record_quantity(req:Request,record_id:int,actual_quantity:str=Form(''),mode:str=Form('save'),start:str=Form(''),end:str=Form(''),mid:int=Form(0),offset:int=Form(0)):
    from urllib.parse import urlencode
    try:
        if mode not in ('save','restore'):raise ValueError('처리 방식 오류')
        conditions(start,end,mid)
        with engine.begin() as c:
            serialize(c);correct_record_quantity(c,record_id,actual_quantity if mode=='save' else None)
        return go('/records?'+urlencode({'start':start,'end':end,'mid':mid,'offset':max(0,offset),'corrected':1}))
    except Exception as e:return err(req,e)

@app.get('/export.xlsx',dependencies=[Depends(auth)])
def export(start:str='',end:str='',mid:int=0,analysis:int=0):
    try:cond=conditions(start,end,mid)
    except ValueError as e:raise HTTPException(400,str(e))
    w=Workbook(write_only=True)
    if analysis:
        if not start or not end:raise HTTPException(400,'조회 기간을 입력하세요.')
        with engine.connect() as c:
            ms=get_materials(c)
            data=collect(c,ms,day(start),day(end),mid)
            if mid and not data:raise HTTPException(400,'원물을 확인하세요.')
            report(w,[r for r in data if r['daily']],start,end,data[0]['name'] if mid else '전체')
        s=w['매입 상세내역']
    else:s=w.create_sheet('매입기록')
    s.append(['매입일','원물번호','상품명','기존품명','기록수량','매입총액','단가(기존값)','계산단가','기록단위','매입량 표시단위','표시단위당 수량','표시 매입량'])
    def won_cell(v):
        cell=WriteOnlyCell(s,value=v);cell.number_format='#,##0"원"';return cell
    def safe(v):return "'"+v if isinstance(v,str) and v.startswith(('=','+','-','@')) else v
    with engine.connect() as c:
        for r in c.execute(select(records,materials.c.name,materials.c.unit,materials.c.display_unit,materials.c.display_factor,lines.c.quantity.label('source_quantity'),lines.c.unit.label('source_unit'),lines.c.manual_quantity,lines.c.converted_quantity.label('baseline_quantity')).select_from(record_source()).where(*cond).order_by(records.c.day,records.c.id)).mappings():
            s.append([str(r['day']),code(r['material_id']),safe(r['name']),safe(r['original_name']),r['quantity'],won_cell(r['amount']),won_cell(r['original_price']),won_cell(cost_price(r['amount'],r['quantity'])),safe(r['unit']),safe(r['display_unit'] or r['unit']),r['display_factor'] or 1,row_display_qty(r)])
    b=io.BytesIO();w.save(b);b.seek(0);return StreamingResponse(b,media_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',headers={'Content-Disposition':'attachment; filename="purchase-records.xlsx"' if not analysis else f'attachment; filename="purchase-analysis-{mid}-{start}-{end}.xlsx"'})
@app.get('/backup',dependencies=[Depends(auth)])
def backup(req:Request):return page(req,'backup')
@app.get('/backup.json',dependencies=[Depends(auth)])
def backup_download():
    # Serialize against writes for a consistent snapshot; no credentials are included.
    with engine.begin() as c:
        serialize(c);data={tab.name:[dict(r) for r in c.execute(select(tab)).mappings()] for tab in [materials,aliases,rules,slips,lines,records,batches,audit,shared_units]}
    b=io.BytesIO(json.dumps({'version':1,'data':data},ensure_ascii=False,default=str).encode());return StreamingResponse(b,media_type='application/json',headers={'Content-Disposition':'attachment; filename="chaesofarm-purchase-backup.json"'})
@app.get('/api/v1/materials',dependencies=[Depends(auth)])
def api_materials():
    with engine.connect() as c:return [{'id':code(r['id']),'name':r['name'],'unit':r['unit'],'cost_unit':r['unit'],'cost_factor':'1','record_unit':r['unit'],'display_unit':r['display_unit'] or r['unit'],'display_factor':str(r['display_factor'] or 1)} for r in get_materials(c)]
@app.get('/api/v1/daily-prices',dependencies=[Depends(auth)])
def api_prices(start:str,end:str,mid:int=0,offset:int=0,limit:int=1000):
    try:cond=conditions(start,end,mid)
    except ValueError as e:raise HTTPException(400,str(e))
    with engine.connect() as c:
        g=select(records.c.day,records.c.material_id,materials.c.name,materials.c.unit,materials.c.display_unit,materials.c.display_factor,func.sum(records.c.quantity).label('q'),func.sum(records.c.amount).label('a'),*display_aggregates()).select_from(record_source()).where(*cond).group_by(records.c.day,records.c.material_id,materials.c.name,materials.c.unit,materials.c.display_unit,materials.c.display_factor).order_by(records.c.day,records.c.material_id).offset(max(0,offset)).limit(min(5000,max(1,limit)))
        return [{'day':str(r.day),'id':code(r.material_id),'name':r.name,'quantity':str(r.q),'amount':str(r.a),'unit_price':str(r.a/r.q) if r.q else None,'unit':r.unit,'cost_unit':r.unit,'cost_factor':'1','cost_quantity':str(r.q),'cost_unit_price':str(cost_price(r.a,r.q)) if r.q else None,'record_unit':r.unit,'display_unit':r.display_unit or r.unit,'display_factor':str(r.display_factor or 1),'display_quantity':str(grouped_display_qty(r._mapping,r.display_factor))} for r in c.execute(g)]

from .analysis import collect, report

def presets_for(today,kind,previous_purchase=None):
    prev=today-timedelta(days=1)
    if kind=='prices':
        return [(f'최근 {n}일',today-timedelta(days=n-1),today) for n in (7,30,90)]
    return [('오늘',today,today),('직전 매입일',previous_purchase,previous_purchase) if kind=='overview' else ('어제',prev,prev),('최근 7일',today-timedelta(days=6),today),('이번 달',today.replace(day=1),today)]

@app.get('/',dependencies=[Depends(auth)])
@app.get('/prices',dependencies=[Depends(auth)])
def overview(req:Request,start:str|None=None,end:str|None=None,mid:int=0,period:str='',offset:int=0,size:int=10):
    today=datetime.now(ZoneInfo('Asia/Seoul')).date()
    single=bool(mid or req.url.path=='/prices')
    kind='prices' if single else 'overview'
    try:
        if period=='all' or (start==end==''):
            return home(req,start,end,mid,offset,period)
        days={'today':1,'7d':7,'30d':30}.get(period,30 if single else 1)
        hi=day(end) if end else today
        lo=day(start) if start else hi-timedelta(days=days-1)
        if period=='month':lo=today.replace(day=1)
        if lo>hi:raise ValueError('조회 시작일이 종료일 이후입니다.')
        with engine.connect() as c:
            ms=get_materials(c)
            if single and not mid and ms:mid=ms[0]['id']
            if mid and not any(m['id']==mid for m in ms):raise ValueError('등록된 원물을 선택하세요.')
            previous_purchase=None if single else c.execute(
                select(func.max(records.c.day)).where(visible_record(),records.c.day<today)
            ).scalar()
            rows=collect(c,ms,lo,hi,mid)
            pending,unposted=c.execute(select(func.count(),func.sum(lines.c.amount)).select_from(lines.join(slips)).where(
                slips.c.cancelled==False,visible_line(),lines.c.status.not_in(['대기','입력완료','미사용제외','음수제외']))).one()
        item=rows[0] if single and rows else None
        daily=item['daily'] if item else []
        size=size if size in (10,20,50,100) else 10
        offset=min(max(0,offset//size*size),max(0,(len(daily)-1)//size*size))
        plot=[dict(d=str(r['day']),a=float(r['a']),q=float(r['q']),v=float(r['v'])) for r in daily if r['q']]
        movers=sorted([r for r in rows if r['delta']],key=lambda r:-abs(r['delta']))
        return page(req,kind,ms=ms,start=lo,end=hi,mid=mid,span=(hi-lo).days+1,
                    presets=presets_for(today,kind,previous_purchase),item=item,plot=plot,offset=offset,size=size,n=len(daily),
                    daily=daily[::-1][offset:offset+size],pending=pending,unposted=unposted or 0,
                    total=sum(r['a'] for r in rows),count=len(rows),movers=movers,
                    amount_top=sorted(rows,key=lambda r:-r['a'])[:10],qty_top=sorted(rows,key=lambda r:-r['v'])[:10],
                    detail_start=lo if lo!=hi else date.fromordinal(max(1,hi.toordinal()-29)))
    except Exception as e:return err(req,e)

@app.post('/slips/{i}/line/{line_id}',dependencies=[Depends(auth),Depends(csrf)])
def post_line(req:Request,i:int,line_id:int,material_id:int=Form(...),multiplier:str=Form(...),
              scope:str=Form(...),confirm:str=Form(''),origin_page:str=Form('')):
    try:
        if confirm!='yes' or scope not in ('once','future'):raise ValueError('적용 범위와 품목을 확인하세요.')
        with engine.begin() as c:
            serialize(c)
            s=c.execute(select(slips).where(slips.c.id==i)).mappings().one()
            r=c.execute(select(lines).where(lines.c.id==line_id,lines.c.slip_id==i,visible_line())).mappings().one()
            if s['legacy'] or s['cancelled'] or r['status'] in ('입력완료','미사용제외') or r['manual_quantity'] is not None or c.execute(select(records.c.id).where(records.c.line_id==line_id)).first():
                raise ValueError('반영할 수 없는 품목입니다. 전표 상태를 확인하세요.')
            name=c.execute(select(materials.c.name).where(materials.c.id==material_id)).scalar_one()
            m=number(multiplier,True)
            out=resolve_rule(r,dict(material_id=material_id,unit=r['unit'],multiplier=m,active=True),name)
            if out['status']!='입력완료':raise ValueError(out['status'])
            if scope=='future':save_rule(c,r['original'],material_id,r['unit'],m,True,True)
            apply_line(c,s,r,out)
            log(c,'명세서 품목 반영',dict(line_id=line_id,scope=scope,**out))
        return go('/pending#pending-lines' if origin_page=='pending' else f'/slips/{i}')
    except Exception as e:return err(req,e)

from . import bulk_quantity as bq

@app.get('/records/bulk',dependencies=[Depends(auth)])
def bulk_page(req:Request,mid:int=0,start:str='',end:str='',done:int=0,restored:int=0,period:str='range'):
    today=datetime.now(ZoneInfo('Asia/Seoul')).date()
    period='all' if period=='all' else 'range'
    if period=='all':start=end=''
    else:start,end=start or str(today-timedelta(days=29)),end or str(today)
    with engine.connect() as c:
        return page(req,'bulk_quantity',ms=get_materials(c),p=dict(mid=mid,period=period,start=start,end=end,old='',new='',source_unit=''),
                    preview=None,history=bq.recent_batches(c),done=done,restored=restored)

@app.post('/records/bulk/preview',dependencies=[Depends(auth),Depends(csrf)])
def bulk_preview(req:Request,mid:int=Form(...),start:str=Form(''),end:str=Form(''),
                 old:str=Form(...),new:str=Form(...),source_unit:str=Form(''),period:str=Form('range')):
    try:
        p=bq.parameters(mid,start,end,old,new,source_unit,period)
        with engine.connect() as c:
            result=bq.preview(c,p)
            return page(req,'bulk_quantity',ms=get_materials(c),p=p,preview=result,
                        stamp=bq.signature(SECRET,p,result),history=bq.recent_batches(c))
    except Exception as e:return err(req,e)

@app.post('/records/bulk/apply',dependencies=[Depends(auth),Depends(csrf)])
def bulk_apply(req:Request,mid:int=Form(...),start:str=Form(''),end:str=Form(''),
               old:str=Form(...),new:str=Form(...),source_unit:str=Form(''),period:str=Form('range'),
               stamp:str=Form(...),record_ids:list[int]=Form(default=[]),selection:str=Form(''),confirm:str=Form('')):
    try:
        if confirm!='yes':raise ValueError('일괄 수정 결과를 확인하세요.')
        p=bq.parameters(mid,start,end,old,new,source_unit,period)
        all_rows=selection=='all'
        if selection and not all_rows:
            if not all(part.isascii() and part.isdigit() for part in selection.split(',')):
                raise ValueError('선택한 기록을 확인하세요.')
            record_ids=[int(part) for part in selection.split(',')]
        with engine.begin() as c:
            serialize(c);batch_id=bq.apply(c,p,record_ids,stamp,SECRET,all_rows=all_rows)
        from urllib.parse import urlencode
        return go('/records/bulk?'+urlencode(dict(mid=mid,start=p['start'],end=p['end'],period=p['period'],done=batch_id)))
    except Exception as e:return err(req,e)

@app.post('/records/bulk/{batch_id}/restore',dependencies=[Depends(auth),Depends(csrf)])
def bulk_restore(req:Request,batch_id:int,confirm:str=Form('')):
    try:
        if confirm!='yes':raise ValueError('일괄 복원 확인 체크가 필요합니다.')
        with engine.begin() as c:
            serialize(c);n=bq.restore(c,batch_id)
        return go('/records/bulk?restored='+str(n))
    except Exception as e:return err(req,e)
