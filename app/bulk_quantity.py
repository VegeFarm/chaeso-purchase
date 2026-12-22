"""Preview and correct selected posted purchase quantities; preserve slip and rule data."""
import hashlib,hmac,json
from collections import Counter
from .domain import (day, number, unit, key, visible_record, visible_line, materials, records,
                     slips, lines, audit, select, insert, update, log, Decimal)

ACTION='매입수량 일괄 환산 수정'
RESTORE='매입수량 일괄 환산 복원'

def parameters(mid,start,end,old,new,source_unit,period='range'):
    if mid<=0:raise ValueError('상품을 선택하세요.')
    if period not in ('range','all'):raise ValueError('조회 기간을 확인하세요.')
    if period=='all':
        start=end=''
    else:
        if not start or not end:raise ValueError('조회 시작일·종료일을 선택하세요.')
        a,b=day(start),day(end)
        if a>b:raise ValueError('조회 시작일이 종료일 이후입니다.')
        start,end=str(a),str(b)
    x,y=number(old,True),number(new,True)
    if x==y:raise ValueError('기존 환산수량과 변경 환산수량이 같습니다.')
    return dict(mid=mid,period=period,start=start,end=end,old=str(x),new=str(y),source_unit=unit(source_unit))

def source_rows():
    return select(records.c.id,records.c.day,records.c.material_id,records.c.line_id,
        records.c.original_name,records.c.quantity.label('before'),records.c.amount,
        lines.c.original.label('original'),lines.c.unit.label('source_unit'),
        lines.c.quantity.label('source_quantity'),lines.c.amount.label('source_amount'),
        lines.c.converted_quantity.label('baseline'),lines.c.applied_multiplier.label('multiplier'),
        lines.c.manual_quantity,lines.c.material_id.label('line_material'),lines.c.status,
        slips.c.number.label('slip'),slips.c.day.label('slip_day'),slips.c.cancelled,slips.c.legacy
    ).select_from(records.outerjoin(lines,records.c.line_id==lines.c.id).outerjoin(slips,lines.c.slip_id==slips.c.id))

def eligible(r):
    return (r['line_id'] is not None and r['status']=='입력완료' and not r['cancelled'] and not r['legacy']
            and r['baseline'] is not None and r['source_quantity'] is not None and r['source_quantity']>0
            and r['source_amount']==r['amount'] and r['day']==r['slip_day'] and r['amount']>=0
            and r['material_id']==r['line_material'] and key(r['original_name'])==key(r['original']))

def preview(c,p):
    mat=c.execute(select(materials).where(materials.c.id==p['mid'])).mappings().first()
    if not mat:raise ValueError('등록된 상품을 선택하세요.')
    rows=[];excluded=Counter()
    old,new=Decimal(p['old']),Decimal(p['new'])
    query=source_rows().where(visible_record(),records.c.material_id==p['mid'])
    if p.get('period','range')=='range':
        query=query.where(records.c.day>=day(p['start']),records.c.day<=day(p['end']))
    query=query.order_by(records.c.day,records.c.id)
    for r in c.execute(query).mappings():
        if not eligible(r):reason='원본 전표 미연결 또는 상태 확인 필요'
        elif r['manual_quantity'] is not None:reason='기존 직접 수정'
        elif p['source_unit'] and unit(r['source_unit'])!=p['source_unit']:reason='원본단위 다름'
        elif r['multiplier']!=old:reason='기존 환산수량 다름'
        elif r['before']!=r['baseline'] or r['baseline']!=r['source_quantity']*old:reason='원래 기록수량 확인 필요'
        else:
            try:after=number(r['source_quantity']*new,True)
            except ValueError:reason='변경 수량 범위 확인 필요'
            else:
                rows.append(dict(r,after=after))
                continue
        excluded[reason]+=1
    return dict(material=dict(mat),rows=rows,excluded=dict(excluded),
        total_before=sum(r['before'] for r in rows),total_after=sum(r['after'] for r in rows),
        total_amount=sum(r['amount'] for r in rows))

def signature(secret,p,result):
    # Bind the actual preview values, dates, material unit and source records to this request.
    payload=json.dumps([p,result['material']['unit'],result['rows']],ensure_ascii=False,default=str,sort_keys=True,separators=(',',':'))
    return hmac.new(secret.encode(),('bulk-quantity-v1:'+payload).encode(),hashlib.sha256).hexdigest()

def apply(c,p,record_ids,stamp,secret,all_rows=False):
    result=preview(c,p)
    if not hmac.compare_digest(signature(secret,p,result),stamp):raise ValueError('미리보기 이후 기록이 변경되었습니다. 다시 미리보기 해주세요.')
    selected={r['id'] for r in result['rows']} if all_rows else set(record_ids)
    rows=[r for r in result['rows'] if r['id'] in selected]
    if not selected or len(selected)!=len(rows):raise ValueError('미리보기에서 수정할 기록을 선택하세요.')
    detail=dict(parameters=p,material_name=result['material']['name'],unit=result['material']['unit'],rows=rows)
    # Store the batch in the existing audit table; manual_quantity allows individual restoration too.
    for r in rows:
        c.execute(update(lines).where(lines.c.id==r['line_id']).values(manual_quantity=r['after'] if r['after']!=r['baseline'] else None))
        c.execute(update(records).where(records.c.id==r['id']).values(quantity=r['after']))
    return c.execute(insert(audit).values(action=ACTION,detail=json.dumps(detail,ensure_ascii=False,default=str)).returning(audit.c.id)).scalar_one()

def batch_info(c,batch_id):
    r=c.execute(select(audit).where(audit.c.id==batch_id,audit.c.action==ACTION)).mappings().first()
    if not r:raise ValueError('일괄 수정 기록을 찾을 수 없습니다.')
    detail=json.loads(r['detail'])
    return dict(id=r['id'],created_at=r['created_at'],**detail)

def recent_batches(c):
    restored={json.loads(d)['batch_id'] for d in c.execute(select(audit.c.detail).where(audit.c.action==RESTORE)).scalars()}
    batches=[]
    for r in c.execute(select(audit).where(audit.c.action==ACTION).order_by(audit.c.id.desc()).limit(10)).mappings():
        d=json.loads(r['detail'])
        batches.append(dict(id=r['id'],created_at=r['created_at'],material_name=d['material_name'],
            parameters=d['parameters'],count=len(d['rows']),restored=r['id'] in restored))
    return batches

def restore(c,batch_id):
    batch=batch_info(c,batch_id)
    if any(json.loads(d)['batch_id']==batch_id for d in c.execute(select(audit.c.detail).where(audit.c.action==RESTORE)).scalars()):
        raise ValueError('이미 일괄 복원된 기록입니다.')
    rows=batch['rows']
    ids=[r['id'] for r in rows]
    found={}
    for i in range(0,len(ids),500):
        found.update({r['id']:r for r in c.execute(source_rows().where(records.c.id.in_(ids[i:i+500]))).mappings()})
    # Do not undo a later manual correction, a cancelled/reposted slip, or an already restored row.
    for old in rows:
        r=found.get(old['id'])
        if (not r or not eligible(r) or r['line_id']!=old['line_id'] or
            r['material_id']!=old['material_id'] or str(r['day'])!=old['day'] or
            r['manual_quantity']!=Decimal(old['after']) or r['before']!=Decimal(old['after']) or
            r['baseline']!=Decimal(old['before']) or r['source_quantity']!=Decimal(old['source_quantity']) or
            r['multiplier']!=Decimal(old['multiplier']) or r['amount']!=Decimal(old['amount'])):
            raise ValueError('일괄 수정 이후 변경·취소·복원된 기록이 있습니다. 남은 기록은 매입기록에서 개별 복원하세요.')
    for old in rows:
        c.execute(update(lines).where(lines.c.id==old['line_id']).values(manual_quantity=None))
        c.execute(update(records).where(records.c.id==old['id']).values(quantity=Decimal(old['before'])))
    log(c,RESTORE,{'batch_id':batch_id,'record_ids':ids})
    return len(rows)
