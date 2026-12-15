import re, json, unicodedata, hashlib, io, zipfile
from datetime import date,datetime,timedelta
from decimal import Decimal,InvalidOperation,ROUND_HALF_UP
from sqlalchemy import select,insert,update,delete,func,or_
from bs4 import BeautifulSoup
from openpyxl import load_workbook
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

def historical_price(x):
    # Excel formula results may contain more decimal places than NUMERIC(28,8).
    # Only historical unit prices are rounded; quantities and amounts remain strict.
    try:
        v=Decimal(str(x).replace(',','').replace('₩','').strip())
        if not v.is_finite() or abs(v)>=Decimal('1e19'):
            raise ValueError(f'숫자 범위/양수 확인: {x}')
        return number(v.quantize(Decimal('0.00000001'),rounding=ROUND_HALF_UP))
    except (InvalidOperation,ValueError):
        raise ValueError(f'기존 단가 숫자 확인: {x}')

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

def add_material(c,s,u=''):
    s=name(s);i=lookup(c,s)
    if i:return i
    i=c.execute(insert(materials).values(name=s,name_key=key(s),unit=u).returning(materials.c.id)).scalar_one()
    c.execute(insert(aliases).values(name_key=key(s),name=s,material_id=i));return i

def alias(c,s,i):
    s=name(s);prev=lookup(c,s)
    if prev and prev!=i:raise ValueError(f'다른 원물에 이미 연결됨: {s}')
    if not prev:c.execute(insert(aliases).values(name_key=key(s),name=s,material_id=i))
def rename(c,i,s,u):
    s=name(s);old=c.execute(select(materials).where(materials.c.id==i)).mappings().one()
    alias(c,s,i);c.execute(update(materials).where(materials.c.id==i).values(name=s,name_key=key(s),unit=u));log(c,'원물명/단위 변경',{'id':code(i),'before':dict(old),'after':s,'unit':u})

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

def process(c,i,reprocess=False):
    s=c.execute(select(slips).where(slips.c.id==i)).mappings().one()
    if s['legacy'] or s['cancelled']:raise ValueError('과거 전표 또는 취소 전표는 처리할 수 없습니다.')
    rs=c.execute(select(lines).where(lines.c.slip_id==i)).mappings().all()
    if reprocess:
        log(c,'전표 재처리 이전',{'slip':s['number'],'lines':[dict(r) for r in rs]})
        c.execute(delete(records).where(records.c.line_id.in_([r['id'] for r in rs])))
    for r in rs:
        if not reprocess and r['status'] in ('입력완료','미사용제외'):continue
        out=resolve(c,r);values={'material_id':None,'converted_quantity':None,'applied_multiplier':None,'applied_name':None};values.update(out)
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

def mapping_text(text):
    result={}
    for line in text.splitlines():
        if not line.strip():continue
        if '=' not in line:raise ValueError('이름 연결은 기존명=기준명 형식')
        a,b=map(name,line.split('=',1));k=key(a)
        if k in result and result[k]!=b:raise ValueError(f'이름 연결 중복: {a}')
        result[k]=b
    if any(key(v) in result and key(result[key(v)])!=key(v) for v in result.values()):raise ValueError('연쇄 이름 연결 금지: 최종 이름으로 직접 연결하세요.')
    return result

def workbook(data):
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        if sum(x.file_size for x in z.infolist())>80*1024*1024:raise ValueError('압축 해제 크기 80MB 초과')
    w=load_workbook(io.BytesIO(data),read_only=True,data_only=True)
    result={}
    for s in ('매입기록','품목환산표','전표관리','상품명변경','미등록상품','전표상세관리','설정'):
        if s not in w.sheetnames:continue
        sheet=w[s]; rows=[]
        for idx,r in enumerate(sheet.iter_rows(values_only=True)):
            if idx>100000:raise ValueError('시트당 10만 행 초과')
            if idx==0 or any(x not in (None,'') for x in r):rows.append([str(x) if isinstance(x,(date,datetime)) else x for x in r])
        result[s]=rows
    w.close();return result

def dict_rows(book,s,required):
    rows=book.get(s,[])
    if not rows:return []
    hdr=[str(x or '').strip() for x in rows[0]]
    if not set(required)<=set(hdr):raise ValueError(f'{s} 헤더 확인 필요: {required}')
    return [dict(zip(hdr,r)) for r in rows[1:]]

def import_book(c,book,source,maptext,import_rules=True):
    source=name(source)
    if len(source)>100:raise ValueError('출처 100자 이하')
    mapping=mapping_text(maptext)
    digest=hashlib.sha256(json.dumps([book,mapping,import_rules],ensure_ascii=False,sort_keys=True,default=str).encode()).hexdigest()
    prior=c.execute(select(batches).where(batches.c.source==source)).mappings().first()
    if prior:
        if prior['digest']==digest:return dict(json.loads(prior['summary']),already=True)
        raise ValueError('같은 출처의 내용이 변경되었습니다. 중복 방지를 위해 차단합니다.')
    links={}
    def material(s):
        s=name(s);dest=mapping.get(key(s),s)
        i=add_material(c,dest);alias(c,s,i)
        current=c.execute(select(materials.c.name).where(materials.c.id==i)).scalar_one()
        links[s]=current
        return i
    rr=dict_rows(book,'매입기록',['매입일','상품명','매입량','매입총액','단가'])
    if not rr:raise ValueError('매입기록이 비어 있습니다.')
    rule_rows=dict_rows(book,'품목환산표',['원본품명','변환품명','단위','1개당 환산수량','사용여부'])
    history=dict_rows(book,'전표관리',['전표번호','매입일','처리상태'])
    dates={day(r['매입일']) for r in rr};dates.update(day(r['매입일']) for r in history)
    if c.execute(select(records.c.id).where(records.c.day.in_(dates)).limit(1)).first() or c.execute(select(slips.c.id).where(slips.c.day.in_(dates)).limit(1)).first():raise ValueError('기존 DB와 매입일이 겹칩니다. 중복 방지를 위해 이전을 중단합니다.')
    qsum=Decimal(0);asum=Decimal(0);ids=set();seen=set();data=[];rounded_prices=[]
    if import_rules:
        for r in rule_rows:
            k=key(r['원본품명'])
            if k in seen:raise ValueError(f'원본품명 중복: {r["원본품명"]}')
            seen.add(k);i=material(r['변환품명']);save_rule(c,r['원본품명'],i,r['단위'],r['1개당 환산수량'],active(r['사용여부']))
    for j,r in enumerate(rr,1):
        i=material(r['상품명']);ids.add(i);q=number(r['매입량']);a=number(r['매입총액']);p=historical_price(r['단가']) if r.get('단가') not in (None,'') else None
        if p is not None and p!=Decimal(str(r['단가']).replace(',','').replace('₩','').strip()):
            rounded_prices.append({'source_key':f'{source}:{j}','원본단가':str(r['단가']),'저장단가':str(p)})
        qsum+=q;asum+=a;data.append(dict(day=day(r['매입일']),material_id=i,original_name=name(r['상품명']),quantity=q,amount=a,original_price=p,source_key=f'{source}:{j}'))
    for start in range(0,len(data),500):c.execute(insert(records),data[start:start+500])
    for r in history:
        n=name(r['전표번호']); t=r.get('총금액');c.execute(insert(slips).values(number=n,day=day(r['매입일']),total=number(t) if t not in (None,'') else None,legacy=True,legacy_status=str(r['처리상태']),cancelled=False))
    check=c.execute(select(func.count(),func.sum(records.c.quantity),func.sum(records.c.amount)).where(records.c.day.in_(dates))).one()
    if tuple(check)!=(len(data),qsum,asum):raise ValueError('이전 후 검증 불일치')
    expected={}
    for r in data:
        k=(r['day'],r['material_id']);q,a=expected.get(k,(Decimal(0),Decimal(0)));expected[k]=(q+r['quantity'],a+r['amount'])
    actual={(r[0],r[1]):(r[2],r[3]) for r in c.execute(select(records.c.day,records.c.material_id,func.sum(records.c.quantity),func.sum(records.c.amount)).where(records.c.day.in_(dates)).group_by(records.c.day,records.c.material_id))}
    if actual!=expected:raise ValueError('날짜별/원물별 수량 또는 금액 검증 불일치')
    summary={'매입기록':len(data),'원물 수':len(ids),'전표':len(history),'환산규칙':len(rule_rows) if import_rules else 0,'매입량 합계(혼합단위 검증용)':str(qsum),'매입금액 합계':str(asum),'시작일':str(min(dates)),'종료일':str(max(dates)),'날짜별·원물별 검증':'일치','소수점 8자리 반올림 단가 건수':len(rounded_prices),'품명 연결표':dict(sorted(links.items())),'참고용 원본 시트':{s:len(v)-1 for s,v in book.items() if s not in ('매입기록','품목환산표','전표관리')}}
    c.execute(insert(batches).values(source=source,digest=digest,summary=json.dumps(summary,ensure_ascii=False)));log(c,'과거자료 이전',summary)
    if rounded_prices:log(c,'이전 원본 단가 정밀도 보존',{'source':source,'rows':rounded_prices})
    # Preserve ancillary sheets as immutable audit snapshot, without pretending their rows are linked to aggregated historical purchases.
    for s,v in book.items():
        if s not in ('매입기록','품목환산표'):log(c,'이전 원본 '+s,{'source':source,'rows':v})
    return summary
