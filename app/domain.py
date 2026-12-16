import re, json, unicodedata
from datetime import date,datetime,timedelta
from decimal import Decimal,InvalidOperation,ROUND_HALF_UP
from sqlalchemy import select,insert,update,delete,func,or_
from bs4 import BeautifulSoup
from .db import *

def key(x):return ''.join(unicodedata.normalize('NFKC',str(x or '')).split()).casefold()
def name(x):
    s=str(x or '').strip()
    if not s or len(s)>200:raise ValueError('품명은 1~200자여야 합니다.')
    return s

def number(x, positive=False):
    try:v=Decimal(str(x).replace(',','').replace('₩','').strip())
    except (InvalidOperation,ValueError):raise ValueError(f'숫자 확인 필요: {x}')
    if not v.is_finite() or abs(v)>=Decimal('1e19') or v!=v.quantize(Decimal('0.00000001')) or (positive and v<=0):raise ValueError(f'숫자 범위/양수 확인: {x}')
    return v

def day(x):
    if isinstance(x,datetime):return x.date()
    if isinstance(x,date):return x
    s=str(x or '').strip()
    match=re.match(r'^(\d{4})[-./]?(\d{2})[-./]?(\d{2})(?:$|\s|T)',s)
    if not match:raise ValueError(f'매입일 확인: {s}')
    return date(*map(int,match.groups()))
def unit(x):
    s=key(x).upper()
    return {'박스':'BOX','PACK':'팩','개':'EA'}.get(s,s)
def active(x):
    s=key(x)
    if s in ('사용','y','yes','true','1',''):return True
    if s in ('미사용','n','no','false','0','제외'):return False
    raise ValueError(f'사용여부 확인: {x}')
def code(i):return f'RM{i:06d}'
def log(c,action,detail):c.execute(insert(audit).values(action=action,detail=json.dumps(detail,ensure_ascii=False,default=str)))
def lookup(c,s):
    row=c.execute(select(aliases.c.material_id).where(aliases.c.name_key==key(s))).scalar_one_or_none()
    return row

def material_units(u='',cu='',factor=''):
    u=str(u or '').strip();cu=str(cu or '').strip()
    if len(u)>50 or len(cu)>50:raise ValueError('단위는 50자 이하로 입력하세요.')
    if not cu or unit(cu)==unit(u):
        if str(factor or '').strip() and number(factor,True)!=1:
            raise ValueError('같은 단위 또는 단가계산 단위 미입력 시 환산수량은 공란 또는 1이어야 합니다.')
        return u,None,None
    if not u:raise ValueError('단가계산 단위를 별도로 지정하려면 기록단위를 입력하세요.')
    if not str(factor or '').strip():raise ValueError('기록단위와 단가계산 단위가 다르면 환산수량을 입력하세요.')
    return u,cu,number(factor,True)

def cost_qty(q,factor=None):
    return q*(factor if factor is not None else Decimal(1)) if q is not None else None

def cost_price(a,q,factor=None):
    cq=cost_qty(q,factor)
    return a/cq if cq else None

def display_units(u,du='',factor=''):
    du=str(du or '').strip()
    if len(du)>50:raise ValueError('표시단위는 50자 이하로 입력하세요.')
    if not du or unit(du)==unit(u):
        if str(factor or '').strip() and number(factor,True)!=1:
            raise ValueError('동일 표시단위 또는 미입력 시 표시단위당 수량은 공란 또는 1이어야 합니다.')
        return None,None
    if not u:raise ValueError('표시단위를 별도로 지정하려면 기록단위를 입력하세요.')
    if not str(factor or '').strip():raise ValueError('표시단위당 수량을 입력하세요.')
    return du,number(factor,True)

def display_qty(q,factor=None):
    return q/(factor if factor is not None else Decimal(1)) if q is not None else None

def add_material(c,s,u='',cu='',factor='',du='',df=''):
    s=name(s);i=lookup(c,s)
    if i:return i
    u,cu,factor=material_units(u,cu,factor)
    du,df=display_units(u,du,df)
    i=c.execute(insert(materials).values(name=s,name_key=key(s),unit=u,cost_unit=cu,cost_factor=factor,display_unit=du,display_factor=df).returning(materials.c.id)).scalar_one()
    c.execute(insert(aliases).values(name_key=key(s),name=s,material_id=i));return i

def alias(c,s,i):
    s=name(s);prev=lookup(c,s)
    if prev and prev!=i:raise ValueError(f'다른 원물에 이미 연결됨: {s}')
    if not prev:c.execute(insert(aliases).values(name_key=key(s),name=s,material_id=i))
def rename(c,i,s,u,cu='',factor='',du='',df=''):
    u,cu,factor=material_units(u,cu,factor)
    du,df=display_units(u,du,df)
    s=name(s);old=c.execute(select(materials).where(materials.c.id==i)).mappings().one()
    alias(c,s,i);c.execute(update(materials).where(materials.c.id==i).values(name=s,name_key=key(s),unit=u,cost_unit=cu,cost_factor=factor,display_unit=du,display_factor=df));log(c,'원물명/단위 변경',{'id':code(i),'before':dict(old),'after':s,'unit':u,'cost_unit':cu,'cost_factor':factor,'display_unit':du,'display_factor':df})

def save_rule(c,original,i,u,mult,on,replace=False):
    original=name(original);mult=number(mult,True);u=unit(u)
    if not c.execute(select(materials.c.id).where(materials.c.id==i)).first():raise ValueError('등록된 원물 선택 필요')
    values=dict(original=original,name_key=key(original),material_id=i,unit=u,multiplier=mult,active=on)
    old=c.execute(select(rules).where(rules.c.name_key==key(original))).mappings().first()
    if old:
        if replace:c.execute(update(rules).where(rules.c.id==old['id']).values(**values));log(c,'환산규칙 변경',{'before':dict(old),'after':values})
        elif any(old[k]!=v for k,v in values.items() if k!='original'):raise ValueError(f'기존 환산규칙과 충돌: {original}')
    else:c.execute(insert(rules).values(**values));log(c,'환산규칙 등록',values)

def parse_html(data):
    soup=BeautifulSoup(data,'html.parser');tag=soup.find('input',{'name':'statement'})
    if not tag or not tag.get('value'):raise ValueError('name=statement JSON이 없습니다. 렌더링 완료 HTML을 사용하세요.')
    obj=json.loads(tag['value']);slip=obj.get('slip') or {};n=name(slip.get('trade_slip_de_no') or slip.get('trade_slip_no'));d=day(slip.get('date'));rows=[]
    for x in obj.get('goods',[]):
        if x.get('row_type')!='goods':continue
        q=number(x.get('quantity'));a=number(x.get('sum_amount'));p=number(x.get('unit_price')) if x.get('unit_price') not in (None,'') else None
        # Never silently drop returns or invalid rows. Returns need explicit treatment.
        rows.append(dict(original=name(x.get('name')),unit=unit(x.get('unit')),quantity=q,amount=a,original_unit_price=p))
    if not rows:raise ValueError('품목 행이 없습니다.')
    t=(obj.get('amount') or {}).get('total');t=number(t) if t not in (None,'') else None
    return n,d,t,rows,obj

def stage(c,data):
    n,d,t,rows,obj=parse_html(data)
    existing=c.execute(select(slips.c.id).where(slips.c.number==n)).scalar_one_or_none()
    if existing:return existing,False
    # Historical daily aggregates lack slip keys; guard against overlapping dates.
    if c.execute(select(records.c.id).where(records.c.day==d,records.c.line_id.is_(None)).limit(1)).first():raise ValueError('해당 날짜에 과거 매입기록이 있습니다. 중복 가능성 때문에 신규 전표 등록을 차단했습니다.')
    i=c.execute(insert(slips).values(number=n,day=d,total=t,raw_json=json.dumps(obj,ensure_ascii=False),legacy=False,cancelled=False).returning(slips.c.id)).scalar_one()
    c.execute(insert(lines),[dict(r,slip_id=i,status='대기') for r in rows]);log(c,'전표 등록 대기',{'number':n,'rows':len(rows)});return i,True

def resolve(c,r):
    rule=c.execute(select(rules).where(rules.c.name_key==key(r['original']))).mappings().first()
    if rule is None:return {'status':'미등록상품'}
    i=rule['material_id'];n=c.execute(select(materials.c.name).where(materials.c.id==i)).scalar_one();base={'material_id':i,'applied_name':n}
    if not rule['active']:return dict(base,status='미사용제외')
    if rule['unit'] and r['unit'] and rule['unit']!=r['unit']:return dict(base,status='단위 불일치')
    if r['quantity']<=0 or r['amount']<0:return dict(base,status='반품/수량 확인')
    q=number(r['quantity']*rule['multiplier'],True)
    return dict(base,status='입력완료',converted_quantity=q,applied_multiplier=rule['multiplier'])

def process(c,i,reprocess=False,bulk=False):
    s=c.execute(select(slips).where(slips.c.id==i)).mappings().one()
    if s['legacy'] or s['cancelled']:raise ValueError('과거 전표 또는 취소 전표는 처리할 수 없습니다.')
    rs=c.execute(select(lines).where(lines.c.slip_id==i)).mappings().all()
    if reprocess:
        log(c,'전표 재처리 이전',{'slip':s['number'],'lines':[dict(r) for r in rs]})
        c.execute(delete(records).where(records.c.line_id.in_([r['id'] for r in rs])))
    for r in rs:
        if not reprocess and r['status'] in ('입력완료','미사용제외'):continue
        if bulk and r['status']=='대기':continue
        try:out=resolve(c,r)
        except ValueError:
            if not bulk:raise
            out={'status':'환산 확인 필요'}
        values={'material_id':None,'converted_quantity':None,'applied_multiplier':None,'applied_name':None};values.update(out)
        c.execute(update(lines).where(lines.c.id==r['id']).values(**values))
        if out['status']=='입력완료':c.execute(insert(records).values(day=s['day'],material_id=out['material_id'],original_name=r['original'],quantity=out['converted_quantity'],amount=r['amount'],line_id=r['id']))
    log(c,'전표 재처리' if reprocess else '전표 반영',{'number':s['number']})

def cancel(c,i):
    s=c.execute(select(slips).where(slips.c.id==i)).mappings().one()
    if s['legacy']:raise ValueError('이전한 과거 전표는 개별 매입기록 연결이 없어 취소할 수 없습니다.')
    rs=c.execute(select(lines).where(lines.c.slip_id==i)).mappings().all()
    log(c,'전표 취소',{'number':s['number'],'lines':[dict(r) for r in rs]})
    c.execute(delete(records).where(records.c.line_id.in_([r['id'] for r in rs])))
    c.execute(update(slips).where(slips.c.id==i).values(cancelled=True))

