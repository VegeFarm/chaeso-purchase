from uuid import uuid4
import re, json, unicodedata
from datetime import date,datetime,timedelta
from decimal import Decimal,InvalidOperation,ROUND_HALF_UP
from sqlalchemy import select,insert,update,delete,func,or_,case,and_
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

def material_units(u=''):
    u=str(u or '').strip()
    if len(u)>50:raise ValueError('단위는 50자 이하로 입력하세요.')
    return u

def cost_price(a,q):
    return a/q if q else None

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

def normalized_unit_sql(col):
    v=func.lower(func.replace(func.trim(col),' ',''))
    return case((v=='박스','box'),(v=='pack','팩'),(v=='개','ea'),else_=v)

# The original statement's quantity is authoritative when its unit is the
# separately configured display unit. Otherwise display an equivalent quantity.
def original_display_match():
    return and_(materials.c.display_unit.is_not(None),materials.c.display_unit!='',lines.c.id.is_not(None),lines.c.unit!='',normalized_unit_sql(lines.c.unit)==normalized_unit_sql(materials.c.display_unit))

def record_source():
    return records.join(materials,records.c.material_id==materials.c.id).outerjoin(lines,records.c.line_id==lines.c.id)

def display_aggregates():
    match=original_display_match()
    return (func.sum(case((match,lines.c.quantity),else_=0)).label('raw_display_q'),func.sum(case((match,0),else_=records.c.quantity)).label('fallback_q'))

def grouped_display_qty(r,factor=None):
    return r['raw_display_q']+display_qty(r['fallback_q'],factor)

def row_display_qty(r):
    if r.get('display_unit') and r.get('source_unit') and unit(r['display_unit'])==unit(r['source_unit']) and r.get('source_quantity') is not None:
        return r['source_quantity']
    return display_qty(r['quantity'],r['display_factor'])

def add_material(c,s,u='',du='',df=''):
    s=name(s);i=lookup(c,s)
    if i:return i
    u=material_units(u)
    du,df=display_units(u,du,df)
    i=c.execute(insert(materials).values(name=s,name_key=key(s),unit=u,display_unit=du,display_factor=df).returning(materials.c.id)).scalar_one()
    c.execute(insert(aliases).values(name_key=key(s),name=s,material_id=i));return i

def alias(c,s,i):
    s=name(s);prev=lookup(c,s)
    if prev and prev!=i:raise ValueError(f'다른 원물에 이미 연결됨: {s}')
    if not prev:c.execute(insert(aliases).values(name_key=key(s),name=s,material_id=i))
def rename(c,i,s,u,du='',df=''):
    u=material_units(u)
    du,df=display_units(u,du,df)
    s=name(s);old=c.execute(select(materials).where(materials.c.id==i)).mappings().one()
    alias(c,s,i);c.execute(update(materials).where(materials.c.id==i).values(name=s,name_key=key(s),unit=u,display_unit=du,display_factor=df));log(c,'원물명/단위 변경',{'id':code(i),'before':dict(old),'after':s,'unit':u,'display_unit':du,'display_factor':df})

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
        q=number(x.get('quantity'));raw_amount=x.get('sum_amount')
        a=Decimal(0) if raw_amount is None or not str(raw_amount).strip() else number(raw_amount)
        price=x.get('unit_price')
        p=number(price) if price is not None and str(price).strip() else None
        # Preserve original rows for backup; negative items are excluded from operations.
        rows.append(dict(original=name(x.get('name')),unit=unit(x.get('unit')),quantity=q,amount=a,original_unit_price=p))
    if not rows:raise ValueError('품목 행이 없습니다.')
    t=(obj.get('amount') or {}).get('total');t=number(t) if t not in (None,'') else None
    return n,d,t,rows,obj

def visible_line():
    return and_(lines.c.quantity>=0,lines.c.amount>0)

def visible_record():
    return and_(records.c.quantity>=0,records.c.amount>0)

def negative_line(r):
    return r['quantity']<0 or r['amount']<0

def excluded_status(r):
    if negative_line(r):return '음수제외'
    if r['amount']==0:return '보상제외'
    return None

def statement_balance(obj):
    value=(obj.get('amount') or {}).get('last')
    if value is None or not str(value).strip():return None
    try:
        amount=number(value)
        if amount==int(amount) and abs(amount)<=9007199254740991:return amount
    except (ValueError,InvalidOperation):
        pass
    return None

def shown_balance(s):
    if s['expense_linked'] or not s['raw_json']:return s['expense_balance']
    try:return statement_balance(json.loads(s['raw_json']))
    except (ValueError,AttributeError,TypeError):return None

def stage(c,data):
    n,d,t,rows,obj=parse_html(data)
    existing=c.execute(select(slips).where(slips.c.number==n)).mappings().first()
    if existing and (existing['legacy'] or not existing['cancelled']):return existing['id'],False
    # Historical daily aggregates lack slip keys; guard against overlapping dates.
    if c.execute(select(records.c.id).where(records.c.day==d,records.c.line_id.is_(None)).limit(1)).first():raise ValueError('해당 날짜에 과거 매입기록이 있습니다. 중복 가능성 때문에 신규 전표 등록을 차단했습니다.')
    values=dict(number=n,day=d,total=t,expense_balance=statement_balance(obj),raw_json=json.dumps(obj,ensure_ascii=False),legacy=False,cancelled=False)
    if existing:
        # Cancelled slips can be uploaded again. Keep the old version in audit,
        # reuse its unique number/id, and stage fresh lines without auto-posting.
        i=existing['id']
        old_lines=c.execute(select(lines).where(lines.c.slip_id==i)).mappings().all()
        old_ids=[r['id'] for r in old_lines]
        if c.execute(select(records.c.id).where(records.c.line_id.in_(old_ids)).limit(1)).first():
            raise ValueError('취소 전표에 남은 매입기록이 있습니다. 중복 방지를 위해 재등록을 중단했습니다.')
        log(c,'취소 전표 재등록 이전',{'slip':dict(existing),'lines':[dict(r) for r in old_lines]})
        c.execute(delete(lines).where(lines.c.slip_id==i))
        c.execute(update(slips).where(slips.c.id==i).values(**values))
    else:
        i=c.execute(insert(slips).values(expense_linked=True,**values).returning(slips.c.id)).scalar_one()
    c.execute(insert(lines),[dict(r,slip_id=i,status=excluded_status(r) or '대기') for r in rows]);log(c,'취소 전표 재등록 대기' if existing else '전표 등록 대기',{'number':n,'rows':len(rows)});return i,True

def resolve(c,r,*,preview=False,post_mismatch=False):
    if excluded_status(r):return {'status':excluded_status(r)}
    rule=c.execute(select(rules).where(rules.c.name_key==key(r['original']))).mappings().first()
    if rule is None:return {'status':'미등록상품'}
    from .shared_units import resolve_purchase
    i=rule['material_id']
    material=c.execute(select(materials).where(materials.c.id==i)).mappings().one()
    result=resolve_purchase(c,r,rule,material)
    if result['status']=='단위 불일치' and rule['active'] and r['quantity']>0 and (preview or post_mismatch):
        # Keep the original supplier unit and the configured rule untouched.
        try:
            q=number(r['quantity']*number(rule['multiplier'],True),True)
        except (ValueError,InvalidOperation):
            return {'status':'환산 확인 필요'}
        result.update(converted_quantity=q,applied_multiplier=rule['multiplier'])
        if preview:
            result.update(suggested_factor=rule['multiplier'],rule_unit=rule['unit'],status='단위 불일치 · 등록 후 확인')
        else:
            result.update(status='입력완료',review_unit=rule['unit'],review_key=uuid4().hex)
    return result

def resolve_rule(r,rule,n):
    i=rule['material_id']
    base={'material_id':i,'applied_name':n}
    if not rule['active']:return dict(base,status='미사용제외')
    if rule['unit'] and r['unit'] and rule['unit']!=r['unit']:return dict(base,status='단위 불일치')
    if r['quantity']==0:return dict(base,status='반품/수량 확인')
    q=number(r['quantity']*rule['multiplier'],True)
    return dict(base,status='입력완료',converted_quantity=q,applied_multiplier=rule['multiplier'])

def reactivation_preview(c,r):
    # Only formerly excluded lines whose original-name rule is currently active.
    if r['status']!='미사용제외' or excluded_status(r) or r['manual_quantity'] is not None:return None
    if c.execute(select(records.c.id).where(records.c.line_id==r['id'])).first():return None
    rule=c.execute(select(rules.c.active).where(rules.c.name_key==key(r['original']))).scalar_one_or_none()
    if not rule:return None
    try:return resolve(c,r)
    except ValueError:return {'status':'환산 확인 필요'}

def apply_line(c,s,r,out):
    values={'material_id':None,'converted_quantity':None,'applied_multiplier':None,'applied_name':None};values.update(out)
    if out.get('review_key'):
        log(c,'단위 불일치 임시 반영',dict(line_id=r['id'],source_unit=r['unit'],rule_unit=out['review_unit'],factor=out['applied_multiplier'],quantity=out['converted_quantity']))
    c.execute(update(lines).where(lines.c.id==r['id']).values(**values))
    if out['status']=='입력완료':c.execute(insert(records).values(day=s['day'],material_id=out['material_id'],original_name=r['original'],quantity=out['converted_quantity'],amount=r['amount'],line_id=r['id']))

def process(c,i,bulk=False):
    s=c.execute(select(slips).where(slips.c.id==i)).mappings().one()
    if s['legacy'] or s['cancelled']:raise ValueError('과거 전표 또는 취소 전표는 처리할 수 없습니다.')
    rs=c.execute(select(lines).where(lines.c.slip_id==i)).mappings().all()
    for r in rs:
        # Preserve posted records and manual corrections during registration.
        if excluded_status(r):
            if r['status']!='입력완료' and r['status']!=excluded_status(r):
                c.execute(update(lines).where(lines.c.id==r['id']).values(status=excluded_status(r)))
            continue
        if r['manual_quantity'] is not None or r['status']=='입력완료':continue
        if r['status']=='미사용제외':
            # Only explicit per-slip registration can reactivate these rows.
            # Ordinary bulk processing must never restore historical exclusions.
            if bulk:continue
            out=reactivation_preview(c,r)
            if not out or out['status']!='입력완료':continue
            apply_line(c,s,r,out)
            log(c,'사용 전환 품목 등록',{'number':s['number'],'line_id':r['id'],'quantity':out['converted_quantity'],'amount':r['amount']})
            continue
        if bulk and r['status']=='대기':continue
        try:out=resolve(c,r,post_mismatch=not bulk)
        except ValueError:
            if not bulk:raise
            out={'status':'환산 확인 필요'}
        apply_line(c,s,r,out)
    log(c,'전표 반영',{'number':s['number']})

def register_reactivated(c,ids):
    # Called inside serialized transaction: verify all selections before writing.
    if not ids:raise ValueError('등록할 품목을 선택하세요.')
    if len(ids)>500:raise ValueError('한 번에 최대 500개 품목을 선택할 수 있습니다.')
    selected=[]
    for lid in sorted(set(ids)):
        r=c.execute(select(lines).where(lines.c.id==lid)).mappings().first()
        if not r:raise ValueError('품목 상태가 변경되었습니다. 목록을 다시 확인하세요.')
        s=c.execute(select(slips).where(slips.c.id==r['slip_id'])).mappings().one()
        out=None if s['legacy'] or s['cancelled'] else reactivation_preview(c,r)
        if not out or out['status']!='입력완료':raise ValueError('선택한 품목 중 등록할 수 없는 품목이 있습니다. 목록과 현재 규칙을 다시 확인하세요.')
        selected.append((s,r,out))
    for s,r,out in selected:
        apply_line(c,s,r,out)
        log(c,'사용 전환 품목 등록',{'number':s['number'],'line_id':r['id'],'quantity':out['converted_quantity'],'amount':r['amount']})
    return len(selected)

def cancel(c,i):
    s=c.execute(select(slips).where(slips.c.id==i)).mappings().one()
    if s['legacy']:raise ValueError('이전한 과거 전표는 개별 매입기록 연결이 없어 취소할 수 없습니다.')
    rs=c.execute(select(lines).where(lines.c.slip_id==i)).mappings().all()
    log(c,'전표 취소',{'number':s['number'],'lines':[dict(r) for r in rs]})
    c.execute(delete(records).where(records.c.line_id.in_([r['id'] for r in rs])))
    c.execute(update(slips).where(slips.c.id==i).values(cancelled=True))



def correct_record_quantity(c,record_id,actual=None):
    r=c.execute(select(records).where(records.c.id==record_id,visible_record())).mappings().first()
    if not r or r['line_id'] is None:raise ValueError('전표와 연결된 신규 매입기록만 수정할 수 있습니다.')
    l=c.execute(select(lines,slips.c.cancelled,slips.c.legacy,slips.c.number.label('slip_number')).join(slips).where(lines.c.id==r['line_id'])).mappings().one()
    if l['cancelled'] or l['legacy'] or l['status']!='입력완료' or l['converted_quantity'] is None:raise ValueError('정상 반영된 전표만 수정할 수 있습니다.')
    q=number(actual,True) if actual is not None else l['converted_quantity']
    override=q if actual is not None and q!=l['converted_quantity'] else None
    c.execute(update(lines).where(lines.c.id==l['id']).values(manual_quantity=override))
    c.execute(update(records).where(records.c.id==record_id).values(quantity=q))
    log(c,'매입수량 직접 수정' if override is not None else '매입수량 원래값 복원',{'record_id':record_id,'line_id':l['id'],'slip':l['slip_number'],'before':r['quantity'],'after':q,'baseline':l['converted_quantity'],'original_quantity':l['quantity'],'original_unit':l['unit'],'amount':r['amount']})
