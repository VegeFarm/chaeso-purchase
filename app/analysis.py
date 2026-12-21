"""Period and daily totals shared by dashboard and spreadsheets."""
from collections import defaultdict
from datetime import timedelta, date
from decimal import Decimal
from sqlalchemy import select, func
from .domain import records, record_source, display_aggregates, grouped_display_qty, visible_record, cost_price

def ratio(a,b):
    return (a/b-1)*100 if a is not None and b else None

def aggregate(rows):
    a=sum((r['a'] for r in rows),Decimal(0))
    q=sum((r['q'] for r in rows),Decimal(0))
    return dict(a=a,q=q,v=sum(r['v'] for r in rows),p=cost_price(a,q),count=len(rows))

def collect(c,ms,start,end,mid):
    span=(end-start).days+1
    cutoff=start-timedelta(days=min(span,start.toordinal()-1))
    if mid:cutoff=min(cutoff,date.fromordinal(max(1,end.toordinal()-29)))
    mats={m['id']:m for m in ms if not mid or m['id']==mid}
    key,d=records.c.material_id,records.c.day
    base=select(key,d,func.sum(records.c.quantity).label('q'),func.sum(records.c.amount).label('a'),
                *display_aggregates()).select_from(record_source()).where(visible_record(),d<=end).group_by(key,d)
    if mid:base=base.where(key==mid)
    # Two earlier purchase dates cover long gaps without loading years of records.
    recent=base.where(d>=cutoff)
    prior=base.where(d<cutoff).add_columns(func.row_number().over(partition_by=key,order_by=d.desc()).label('rn')).subquery()
    earlier=select(*list(prior.c)[:-1]).where(prior.c.rn<=2)
    grouped=defaultdict(list)
    for r in c.execute(recent.union_all(earlier)).mappings():
        i=r['material_id']
        r=dict(r)
        for k in ("raw_display_q","fallback_q","q","a"):
            if not isinstance(r[k],Decimal):r[k]=Decimal(str(r[k]))
        if i in mats:
            grouped[i].append(dict(r,v=grouped_display_qty(r,mats[i]['display_factor']),p=cost_price(r['a'],r['q'])))
    result=[]
    for i,m in mats.items():
        history=sorted(grouped[i],key=lambda r:r['day'])
        rows=[r for r in history if r['day']>=start]
        if not rows and not mid:continue
        for j,r in enumerate(history):
            r['delta']=ratio(r['p'],history[j-1]['p'] if j else None)
        prev=[r for r in history if r['day']<start]
        before=prev[-1:] if span==1 else [r for r in prev if (start-r['day']).days<=span]
        total=aggregate(rows)
        last=history[-1] if history else {}
        previous=history[-2] if len(history)>1 else {}
        prices=[r['p'] for r in rows if r['p'] is not None]
        windows={n:aggregate([r for r in history if (end-r['day']).days<n]) for n in (7,30)}
        result.append(dict(total,id=i,name=m['name'],u=m['unit'] or '',du=m['display_unit'] or m['unit'] or '',
                          daily=rows,last=last,previous=previous,windows=windows,low=min(prices,default=None),
                          high=max(prices,default=None),diff=ratio(last.get('p'),total['p']),
                          delta=ratio(total['p'],aggregate(before)['p'])))
    return result

def report(w,rows,start,end,selection):
    from openpyxl.cell import WriteOnlyCell
    from openpyxl.utils import get_column_letter
    def sheet(name,head,data,won=(),pct=()):
        s=w.create_sheet(name)
        s.freeze_panes='A2'
        for j in range(len(head)):s.column_dimensions[get_column_letter(j+1)].width=23
        s.append(head)
        for row in data:
            cells=[]
            for j,v in enumerate(row):
                cell=WriteOnlyCell(s,value=v)
                if isinstance(v,str):cell.data_type='s'
                elif j in won:cell.number_format='#,##0"원"'
                elif j in pct:cell.number_format='0.0%'
                cells.append(cell)
            s.append(cells)
    total=sum(r['a'] for r in rows)
    dates=defaultdict(list)
    for r in rows:
        for d in r['daily']:dates[d['day']].append(d['a'])
    sheet('매입 요약',['항목','값'],[
        ['조회 시작일',str(start)],['조회 종료일',str(end)],['조회 원물',selection],
        ['총매입금액',total],['매입 원물 수',len(rows)],['실제 매입일',len(dates)],
        ['매입일 평균금액',total/len(dates) if dates else None]])
    sheet('상품별 매입 집계',['원물명','매입량','단위','평균단가','총매입금액','매입비중','단가 기준'],
          ([r['name'],r['v'],r['du'],r['p'],r['a'],r['a']/total if total else None,r['u']] for r in rows),(3,4),(5,))
    sheet('일별 매입 집계',['매입일','매입 원물 수','총매입금액'],
          ([str(k),len(v),sum(v)] for k,v in sorted(dates.items())),(2,))
    w.create_sheet('매입 상세내역')
    sheet('상품별 단가 변동',['상품명','기준단위','최근 매입일','최근 단가','직전 단가','7일 평균','30일 평균','직전 대비'],
          ([r['name'],r['u'],str(r['last']['day']),r['last']['p'],r['previous'].get('p'),
            r['windows'][7]['p'],r['windows'][30]['p'],r['last']['delta']/100 if r['last']['delta'] is not None else None]
           for r in rows),(3,4,5,6),(7,))
