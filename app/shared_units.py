"""Product conversion is independent of a supplier's purchase multiplier."""
import hashlib
import json
import os
import re
from decimal import Decimal, InvalidOperation
from pathlib import Path
from sqlalchemy import select, insert, update, text, inspect
from .db import shared_units, materials, rules
from .domain import key, unit, log

ENABLED = os.getenv('SHARED_RULES_ENABLED','1') != '0'
COUNTS = ('팩','개','박스','통','단','봉')
D = Decimal
ONE = D(1)

def digest(data):
    return hashlib.sha256(json.dumps(data, ensure_ascii=False, sort_keys=True,
                                     separators=(',',':'),default=str).encode()).hexdigest()

def positive(v):
    try:
        n=D(str(v))
        if not n.is_finite() or not 0<n<=100000000 or n != n.quantize(D('.000001')):
            raise ValueError
        return n
    except (InvalidOperation,ValueError):
        raise ValueError('중량은 0보다 큰 숫자로 소수 여섯째 자리까지 입력하세요.') from None

def weight(u):
    """Numeric mass in grams, e.g. 100g or 1.5kg. Never infer a weight for EA."""
    m=re.fullmatch(r'(\d+(?:\.\d+)?)?(KG|G)',unit(u))
    if not m:return None
    return positive(m[1] or 1)*(1000 if m[2]=='KG' else 1)

def base_grams(record,cfg):
    v=weight(record)
    if v:return v
    if not cfg:return None
    if unit(record)==unit(cfg['unit']) and cfg['grams']:
        return D(str(cfg['grams']))
    for u,g in cfg['sales'].items():
        if unit(u)==unit(record):return D(str(g))
    return None

def clean_config(m,data):
    if not isinstance(data,dict) or data.get('unit') not in (*COUNTS,'kg'):
        raise ValueError('재고 기준 단위를 확인하세요.')
    name=data['unit']
    g=D(1000) if name=='kg' else positive(data['grams']) if data.get('grams') is not None else None
    sales=data.get('sales',{})
    if not isinstance(sales,dict) or any(u not in COUNTS or u==name for u in sales):
        raise ValueError('추가 환산에는 기준과 다른 판매 단위를 하나씩 입력하세요.')
    if sales and not g:raise ValueError('추가 환산을 사용할 때 기준 중량이 필요합니다.')
    cfg=dict(unit=name,grams=float(g) if g else None,sales={k:float(positive(v)) for k,v in sorted(sales.items())})
    record=unit(m['unit'])
    if not record:raise ValueError('먼저 원물관리에서 기록단위를 지정하세요.')
    rg=base_grams(record,cfg)
    if record==unit(name):div=ONE
    elif rg and g:div=g/rg
    else:
        raise ValueError('기록단위와 재고 기준을 연결할 수 없습니다. 기록단위의 중량을 추가 환산에 입력하거나 같은 단위를 선택하세요.')
    if not D('0.00000001')<=div<=10000000 or div!=div.quantize(D('.00000001')):
        raise ValueError('기록단위 환산값을 소수 8자리까지 정확히 계산할 수 없습니다. 재고 기준을 확인하세요.')
    box=None
    if name=='박스':box=ONE
    elif record=='BOX':box=ONE/div
    elif unit(m['display_unit'])=='BOX' and m['display_factor']:box=m['display_factor']/div
    elif '박스' in sales and g:box=D(str(sales['박스']))/g
    # This field drives the large-adjustment warning only, never a receipt.
    cfg.update(divisor=float(div),box=float(box.quantize(D('0.00000001'))) if box and D('.00000001')<=box<=10000000 else None)
    return cfg

def configs(c):
    return {str(i):json.loads(raw) for i,raw in c.execute(select(shared_units))}

def write_config(c,m,cfg):
    mid=m['id']
    old=c.execute(select(shared_units.c.config).where(shared_units.c.material_id==mid)).scalar_one_or_none()
    if old and json.loads(old)==cfg:return
    stmt=update(shared_units).where(shared_units.c.material_id==mid) if old else insert(shared_units).values(material_id=mid)
    c.execute(stmt.values(config=json.dumps(cfg,ensure_ascii=False,sort_keys=True,allow_nan=False)))
    log(c,'상품 환산관리 · 재고 기준',dict(material_id=mid,before=json.loads(old) if old else None,after=cfg))

def save(c,mid,raw,before):
    if not raw:return
    if not ENABLED:raise ValueError('공유 규칙이 꺼져 있습니다.')
    if len(raw)>4096 or len(before)>4096:raise ValueError('입력한 규칙을 확인하세요.')
    current=configs(c).get(str(mid))
    if json.loads(before or 'null')!=current:
        raise ValueError('다른 화면에서 기준을 변경했습니다. 새로고침 후 다시 확인하세요.')
    m=c.execute(select(materials).where(materials.c.id==mid)).mappings().one()
    write_config(c,m,clean_config(m,json.loads(raw)))
    stock_payload(c) # reject ambiguous stock aliases before committing

def refresh_box(c,mid):
    cfg=configs(c).get(str(mid))
    if cfg:
        m=c.execute(select(materials).where(materials.c.id==mid)).mappings().one()
        write_config(c,m,clean_config(m,cfg))

def resolve_purchase(c,r,rule,material,*,known=None):
    """Apply explicit source matches first. A different weight unit can be
    converted only with a registered basis. No implicit EA or BOX mapping."""
    from .domain import resolve_rule
    name=material['name']
    fallback=lambda:resolve_rule(r,rule,name)
    if not ENABLED or not rule['active']:return fallback()
    src=unit(r['unit'])
    if src and src==unit(rule['unit']):return fallback()
    mid=rule['material_id']
    if known is None:
        raw=c.execute(select(shared_units.c.config).where(shared_units.c.material_id==mid)).scalar_one_or_none()
        cfg=json.loads(raw) if raw else None
    else:cfg=known.get(str(mid))
    if not cfg:return fallback()
    def hold():
        return dict(material_id=mid,applied_name=name,status='단위 불일치')
    if not src:return hold()
    # A supplier rule with no source restriction is not evidence that an
    # unexpected EA literally means a single item. Require a human decision.
    if src=='EA':return hold()
    if not rule['unit'] and src==unit(material['unit']):return fallback()
    source_g=weight(src)
    if not source_g:
        if not rule['unit'] and src==unit(cfg['unit']) and src==unit(material['unit']):return fallback()
        return hold()
    record_g=base_grams(material['unit'],cfg)
    if not record_g:return hold()
    factor=source_g/record_g
    try:
        converted=(D(str(r['quantity']))*source_g/record_g).quantize(D('.00000001'))
        factor=factor.quantize(D('.00000001'))
        if not (0<converted<D('1e19') and 0<factor<D('1e19')):return hold()
    except InvalidOperation:return hold()
    return dict(material_id=mid,applied_name=name,status='입력완료',
                converted_quantity=converted,applied_multiplier=factor)

def aliases_in_use(c):
    if not inspect(c).has_table('cf_inventory_head'):return {}
    body=c.execute(text('SELECT body FROM cf_inventory_head WHERE id=1')).scalar_one_or_none()
    return {x['id']:x.get('alias') or x['name'] for x in json.loads(body).get('setup',[]) if x.get('id')} if body else {}

def stock_payload(c):
    managed=[]
    if ENABLED:
        saved=c.execute(select(materials.c.id, materials.c.name, shared_units.c.config)
                        .join(shared_units).order_by(materials.c.id)).all()
        if saved:
            linked=aliases_in_use(c)
            seen=set()
            for mid,n,raw in saved:
                cfg=json.loads(raw)
                label=linked.get(mid,n).strip()
                taken=any(i!=mid and key(alias)==key(label) for i,alias in linked.items())
                if taken or key(label) in seen or len(label)>100 or any(ch in label for ch in ',\r\n'):
                    raise ValueError('stock 연결 이름이 겹치거나 올바르지 않습니다. '+label)
                seen.add(key(label))
                managed.append(dict(name=label,unit=cfg['unit'],grams=cfg['grams'],sales=cfg['sales']))
    return {'enabled':bool(managed),'rules':managed,'version':digest(managed)}

def defaults():
    # Snapshot supplied with the order app. A duplicate identical row is harmless.
    items={}
    for raw in Path(__file__).with_name('unit_defaults.txt').read_text(encoding='utf-8-sig').splitlines():
        raw=raw.strip()
        sale=raw.startswith('# sale_unit:')
        if sale:raw=raw.split(':',1)[1].strip()
        elif not raw or raw.startswith('#'):continue
        u,n,v=map(str.strip,raw.split(','))
        g=weight(v) or positive(v)*(1000 if u=='박스' and not sale else 1)
        d=items.setdefault(n,{'unit':'kg','grams':1000,'sales':{}})
        if sale:d['sales'][u]=float(g)
        else:d.update(unit=u,grams=float(g))
    for d in items.values():
        if d['sales'].get(d['unit'])==d['grams']:del d['sales'][d['unit']]
    return items

def candidates(c):
    current=configs(c)
    active={}
    for mid,u,factor in c.execute(select(rules.c.material_id,rules.c.unit,rules.c.multiplier)
                                  .where(rules.c.active==True)):
        active.setdefault(mid,set())
        if unit(u)=='BOX':active[mid].add(factor)
    byname={m['name']:m for m in c.execute(select(materials)).mappings()}
    aliases=aliases_in_use(c)
    rows=[]
    for n,d in sorted(defaults().items()):
        m=byname.get(n)
        mid=m['id'] if m else None
        reason=''
        if not m:reason='같은 이름의 원물 없음'
        elif str(mid) in current:reason='기존 공유 설정 유지'
        elif mid not in active:reason='사용 중인 매입규칙 없음'
        elif aliases.get(mid,n)!=n or any(i!=mid and key(alias)==key(n) for i,alias in aliases.items()):
            reason='stock 이름 확인 필요'
        else:
            try:d=clean_config(m,d)
            except ValueError as exc:reason=str(exc)
        preview=[]
        if not reason:
            for factor in sorted(active[mid]):
                preview.append((factor,factor/D(str(d['divisor']))))
        rows.append(dict(name=n,mid=mid,reason=reason,cfg=d,record=m['unit'] if m else '',preview=preview))
    return rows
