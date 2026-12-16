import os
os.environ.update(LOCAL_TEST='1',DATABASE_URL=os.getenv('TEST_DATABASE_URL','sqlite:///:memory:'),APP_PASSWORD='test-password-1234')
import json,html,io
from fastapi.testclient import TestClient
from app.main import app,TOKEN
from app.domain import *
from openpyxl import Workbook

def make_html(no='S202701010001',date='2027-01-01',rows=None):
    if rows is None:rows=[{'row_type':'goods','name':'적환(레디쉬)','quantity':2,'unit':'BOX','unit_price':3000,'sum_amount':6000}]
    obj={'slip':{'trade_slip_de_no':no,'date':date},'goods':rows,'amount':{'total':sum(x['sum_amount'] for x in rows)}}
    return ('<input name="statement" value="'+html.escape(json.dumps(obj,ensure_ascii=False),quote=True)+'">').encode()
def seed_existing():
    # Simulate the already migrated production data without exposing an import route.
    with engine.begin() as c:
        i=add_material(c,'래디쉬');alias(c,'래디시',i)
        save_rule(c,'적환(레디쉬)',i,'BOX',2,True)
        c.execute(insert(records),[
            dict(day=date(2026,7,1),material_id=i,original_name='래디시',quantity=15,amount=10000,original_price=Decimal('34516.12903226'),source_key='legacy:1'),
            dict(day=date(2026,7,2),material_id=i,original_name='래디시',quantity=3,amount=3000,original_price=1000,source_key='legacy:2')])
        c.execute(insert(slips).values(number='legacy001',day=date(2026,7,1),legacy=True,legacy_status='처리완료'))
        c.execute(insert(batches).values(source='2026',digest='test',summary='{}'))
        log(c,'이전 원본 단가 정밀도 보존',{'test':True})
    return i
def test_full():
    with TestClient(app) as client:
        assert client.get('/').status_code==401
        assert client.get('/health').json()=={'ok':True}
        client.auth=('admin','test-password-1234')
        for path in ['/','/materials','/rules','/upload','/slips','/pending','/records','/backup']:
            r=client.get(path);assert r.status_code==200,(path,r.text)
        assert client.get('/prices').status_code==404
        assert client.get('/import').status_code==404
        assert client.post('/import',data={'csrf':TOKEN}).status_code==404
        assert '기존 데이터 이전' not in client.get('/').text
        i=seed_existing()
        with engine.connect() as c:
            assert c.execute(select(func.count()).select_from(records)).scalar()==2
            assert c.execute(select(func.count()).select_from(batches)).scalar()==1
            assert c.execute(select(records.c.original_price).order_by(records.c.id)).scalars().first()==Decimal('34516.12903226')
            assert c.execute(select(func.sum(records.c.amount))).scalar()==13000
            assert c.execute(select(audit.c.id).where(audit.c.action=='이전 원본 단가 정밀도 보존')).first() is not None
            i=lookup(c,'래디시');assert i==lookup(c,'래디쉬');assert c.execute(select(func.sum(records.c.quantity))).scalar()==18
        r=client.post('/upload',data={'csrf':TOKEN},files={'html':('a.html',make_html())});assert '전표 상세' in r.text,r.text
        assert '대기' in r.text
        slip_url=str(r.url).split('testserver')[1]
        for _ in range(2):
            r=client.post(slip_url+'/process',data={'csrf':TOKEN,'mode':'pending','confirm':'yes'});assert '전표 상세' in r.text,r.text
        with engine.connect() as c:assert c.execute(select(func.count()).select_from(records)).scalar()==3;assert c.execute(select(func.sum(records.c.quantity))).scalar()==22
        r=client.post('/upload',data={'csrf':TOKEN},files={'html':('a.html',make_html())});assert '중복 저장하지 않았습니다' in r.text
        r=client.post(f'/materials/{i}',data={'csrf':TOKEN,'material_name':'래디쉬수정','base_unit':''});assert r.status_code==200
        assert '래디쉬수정' in client.get('/records').text
        for path in ['/','/materials','/rules','/slips','/pending','/records','/backup','/api/v1/materials','/api/v1/daily-prices?start=2026-01-01&end=2027-12-31','/export.xlsx','/backup.json']:
            r=client.get(path);assert r.status_code==200,(path,r.text[:1000])
        r=client.post(slip_url+'/process',data={'csrf':TOKEN,'mode':'all','confirm':'yes'});assert '전표 상세' in r.text
        r=client.post(slip_url+'/process',data={'csrf':TOKEN,'mode':'cancel','confirm':'yes'});assert '취소됨' in r.text
        with engine.connect() as c:assert c.execute(select(func.count()).select_from(records)).scalar()==2
        r=client.post('/upload',data={'csrf':TOKEN},files={'html':('a.html',make_html('new','2026-07-01'))});assert '과거 매입기록' in r.text
        assert client.post('/materials',data={'csrf':'wrong','material_name':'test'}).status_code==403
        unknown=[{'row_type':'goods','name':'미등록원물','quantity':2,'unit':'KG','unit_price':3000,'sum_amount':6000}]
        r=client.post('/upload',data={'csrf':TOKEN},files={'html':('a.html',make_html('S2','2027-01-02',unknown))});assert '미등록상품' in r.text
        path=str(r.url).split('testserver')[1];client.post(path+'/process',data={'csrf':TOKEN,'mode':'pending','confirm':'yes'})
        assert '미등록원물' in client.get('/pending').text
        client.post('/rules',data={'csrf':TOKEN,'original':'미등록원물','material_id':i,'source_unit':'BOX','multiplier':'1','use':'사용'})
        r=client.post(path+'/process',data={'csrf':TOKEN,'mode':'pending','confirm':'yes'});assert '단위 불일치' in r.text
        client.post('/rules',data={'csrf':TOKEN,'original':'미등록원물','material_id':i,'source_unit':'KG','multiplier':'1','use':'사용','replace':'yes'})
        r=client.post(path+'/process',data={'csrf':TOKEN,'mode':'pending','confirm':'yes'});assert '입력완료' in r.text
        with engine.connect() as c:assert c.execute(select(func.count()).select_from(records)).scalar()==3
        assert client.get('/api/v1/materials').json()[0]['id']==code(i)



def test_display_and_search():
    from app.main import money
    from bs4 import BeautifulSoup
    from openpyxl import load_workbook
    assert money(Decimal('34516.12903226'))=='34,516원'
    assert money(Decimal('1.5'))=='2원'
    assert money(None)=='—'
    with TestClient(app) as client:
        client.auth=('admin','test-password-1234')
        with engine.begin() as c:
            display_id=add_material(c,'표시검증')
            c.execute(insert(records).values(day=date(2026,8,1),material_id=display_id,original_name='표시검증',quantity=Decimal('1.5'),amount=Decimal('1000.5'),original_price=Decimal('34516.12903226'),source_key='display-test:1'))
            for n in ['하나','가나','다라','나무']:
                i=add_material(c,n)
                save_rule(c,n,i,'',1,n!='하나')
        for path in ['/records','/rules','/materials']:
            r=client.get(path);assert r.status_code==200
            assert "script-src 'self'" in r.headers['content-security-policy']
            soup=BeautifulSoup(r.text,'html.parser')
            picker_select=soup.select_one('[data-material-picker] select')
            assert picker_select is not None
            names=[o.get_text().split(' · ')[0] for o in picker_select.select('option') if o.get('value') not in ('','0')]
            assert names==sorted(names),names
        assert client.get('/static/search.js').status_code==200
        r=client.get('/rules');assert 'class="state-use"' in r.text and 'class="state-unused"' in r.text
        assert 'data-row-search' in r.text
        r=client.get('/materials');assert 'data-row-search' in r.text
        r=client.get('/slips');assert '이전 ·' not in r.text
        r=client.get('/records');assert '34,516원' in r.text
        r=client.get('/export.xlsx');w=load_workbook(io.BytesIO(r.content));cells=list(w.active.iter_rows())[1:]
        assert cells and all(c[5].number_format=='#,##0"원"' for c in cells)
        assert any(c[6].value is not None and abs(c[6].value-34516.12903226)<1e-7 for c in cells)
        with engine.connect() as c:
            assert c.execute(select(records.c.amount).where(records.c.source_key=='display-test:1')).scalar_one()==Decimal('1000.5')


def test_dashboard_period_and_product():
    from bs4 import BeautifulSoup
    from datetime import datetime
    from zoneinfo import ZoneInfo
    with TestClient(app) as client:
        client.auth=('admin','test-password-1234')
        with engine.begin() as c:
            b=add_material(c,'대시보드바질','kg');g=add_material(c,'대시보드고수','단')
            c.execute(insert(records),[dict(day=date(2031,1,d),material_id=i,original_name='검증',quantity=q,amount=a,source_key=f'dash-test:{k}') for k,(d,i,q,a) in enumerate([(1,b,2,2000),(1,b,3,6000),(3,b,5,15000),(4,g,9,9000),(5,b,1,99999)])])
        def page(params=None):
            r=client.get('/',params=params);assert r.status_code==200
            return BeautifulSoup(r.text,'html.parser')
        def metric(s,key):return s.select_one(f'[data-summary={key}]').get_text(strip=True)
        s=page({'start':'2031-01-01','end':'2031-01-04','mid':b})
        assert [metric(s,k) for k in ['avg','qty','amount']]==['2,300원','10 kg','23,000원']
        assert len(s.select('#dashboard-daily tbody tr'))==2
        chart=json.loads(s.select_one('#dashboard-chart')['data-chart'])
        assert [r['day'] for r in chart['day']]==['2031-01-01','2031-01-03']
        assert Decimal(chart['week'][0]['avg'])==2300
        assert Decimal(chart['month'][0]['qty'])==10
        assert Decimal(chart['month'][0]['amount'])==23000
        assert not s.select('#rank-a, #rank-q')
        assert client.get('/api/v1/daily-prices',params={'start':'2031-01-01','end':'2031-01-04','mid':b}).json()[0]['name']=='대시보드바질' 
        assert s.select_one('#dashboard-daily tbody tr:last-child').get_text(strip=True)=='2031-01-01대시보드바질5 kg1,600원8,000원'
        assert s.select_one('select[name=mid] option[selected]').get_text()=='대시보드바질'
        assert all('RM' not in o.get_text() for o in s.select('[data-material-picker] option'))
        assert '최근 매입일별 금액' not in s.get_text()
        s=page({'start':'2031-01-01','end':'2031-01-04','mid':0})
        assert [metric(s,k) for k in ['avg','qty','amount']]==['—','—','32,000원']
        assert len(s.select('#dashboard-products tbody tr'))==2
        assert not s.select('#dashboard-daily')
        assert [r.get_text(strip=True) for r in s.select('#rank-a li a')]==['대시보드바질','대시보드고수']
        assert [r.get_text(strip=True) for r in s.select('#rank-q li a')]==['대시보드바질','대시보드고수']
        assert s.select_one('#rank-a li a')['href']==f'/?start=2031-01-01&end=2031-01-04&mid={b}'
        chart=json.loads(s.select_one('#dashboard-chart')['data-chart'])
        assert [Decimal(r['amount']) for r in chart['day']]==[8000,15000,9000]
        assert Decimal(chart['month'][0]['amount'])==32000
        assert all(r['qty'] is None and r['avg'] is None for r in chart['day'])
        assert not s.select('main a[href="/upload"]') and not s.select('aside a[href="/prices"]')
        assert s.select_one('aside a[href="/upload"]')
        assert [r['data-summary'] for r in s.select('[data-summary]')]==['qty','avg','amount']
        s=page({'start':'2031-01-01','end':'2031-01-01','mid':b});assert metric(s,'amount')=='8,000원'
        s=page({'start':'','end':'','mid':b});assert metric(s,'amount')=='122,999원'
        s=page({'start':'2031-01-01','end':'2031-01-04','mid':b,'period':'all'});assert metric(s,'amount')=='122,999원'
        s=page({'start':'2031-02-01','end':'2031-02-02','mid':b});assert metric(s,'amount')=='0원' and '해당 기간 매입기록 없음' in s.get_text()
        s=page({'start':'2031-02-02','end':'2031-02-01','mid':b});assert '조회 시작일이 종료일 이후' in s.get_text()
        s=page();today=str(datetime.now(ZoneInfo('Asia/Seoul')).date());assert s.select_one('#dash-start')['value']==today and s.select_one('#dash-end')['value']==today
        with engine.connect() as c:assert c.execute(select(func.count()).select_from(records).where(records.c.source_key.like('dash-test:%'))).scalar()==5


def test_rank_limit_and_unpaged_chart():
    from bs4 import BeautifulSoup
    from datetime import timedelta
    with TestClient(app) as client:
        client.auth=('admin','test-password-1234')
        start=date(2032,1,1)
        with engine.begin() as c:
            ids=[add_material(c,f'순위검증{i:02d}','kg' if i%2 else '') for i in range(12)]
            c.execute(insert(records),[dict(day=start,material_id=i,original_name='검증',quantity=12-k,amount=100*(k+1),source_key=f'rank:{k}') for k,i in enumerate(ids)])
            c.execute(insert(records),[dict(day=start+timedelta(days=d),material_id=ids[0],original_name='검증',quantity=1,amount=10,source_key=f'chart:{d}') for d in range(1,106)])
        params={'start':str(start),'end':str(start)}
        s=BeautifulSoup(client.get('/',params=params).text,'html.parser')
        assert len(s.select('#rank-a li a'))==len(s.select('#rank-q li a'))==10
        assert s.select_one('#rank-a li a').get_text()=='순위검증11'
        assert s.select_one('#rank-q li a').get_text()=='순위검증00'
        assert s.select('#rank-q .rank-value')[0].get_text(strip=True)=='12 (단위 미확인)'
        params.update(end=str(start+timedelta(days=105)),mid=ids[0],offset=100)
        s=BeautifulSoup(client.get('/',params=params).text,'html.parser')
        assert len(s.select('#dashboard-daily tbody tr'))==6
        chart=json.loads(s.select_one('#dashboard-chart')['data-chart'])
        assert len(chart['day'])==106
        assert sum(Decimal(r['amount']) for r in chart['month'])==1150
        assert s.select_one('[data-summary=qty]').get_text(strip=True)=='117'
        assert s.select_one('[data-summary=amount]').get_text(strip=True)=='1,150원'
        assert client.get('/static/dashboard.js').status_code==200
