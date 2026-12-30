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
        assert client.get('/prices').status_code==200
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
        r=client.post(slip_url+'/process',data={'csrf':TOKEN,'mode':'all','confirm':'yes'});assert '전체 재처리 기능은 삭제되었습니다' in r.text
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
            if path=='/materials':
                names=[r.select('td')[0].get_text() for r in soup.select('[data-table-search] tbody tr')]
            else:
                picker_select=soup.select_one('[data-material-picker] select')
                assert picker_select is not None
                names=[o.get_text().split(' · ')[0] for o in picker_select.select('option') if o.get('value') not in ('','0')]
            assert names==sorted(names),names
        assert client.get('/static/search.js').status_code==200
        r=client.get('/rules');assert 'class="state-use"' in r.text and 'class="state-unused"' in r.text
        assert 'data-row-search' in r.text
        r=client.get('/materials');assert 'data-row-search' in r.text
        r=client.get('/slips');assert '이전 ·' not in r.text
        r=client.get('/records');assert '34,516원' not in r.text  # original unit price remains in DB and Excel, not the basic table
        assert '기존 단가' not in BeautifulSoup(r.text,'html.parser').select_one('table').get_text()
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
            r=client.get('/classic',params=params);assert r.status_code==200
            return BeautifulSoup(r.text,'html.parser')
        def metric(s,key):return s.select_one(f'[data-summary={key}]').get_text(strip=True)
        s=page({'start':'2031-01-01','end':'2031-01-04','mid':b})
        assert [metric(s,k) for k in ['avg','qty','amount']]==['2,300원/kg','10 kg','23,000원']
        assert len(s.select('#dashboard-daily tbody tr'))==2
        chart=json.loads(s.select_one('#dashboard-chart')['data-chart'])
        assert [r['day'] for r in chart['day']]==['2031-01-01','2031-01-03']
        assert Decimal(chart['week'][0]['avg'])==2300
        assert Decimal(chart['month'][0]['qty'])==10
        assert Decimal(chart['month'][0]['amount'])==23000
        assert not s.select('#rank-a, #rank-q')
        assert client.get('/api/v1/daily-prices',params={'start':'2031-01-01','end':'2031-01-04','mid':b}).json()[0]['name']=='대시보드바질' 
        assert [x.get_text(strip=True) for x in s.select('#dashboard-daily tbody tr:last-child td')]==['2031-01-01','5 kg','1,600원/kg','—','1,600원/kg','1,600원/kg','8,000원']
        assert not s.select('#dashboard-products')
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
        assert not s.select('main a[href="/upload"]') and s.select('aside a[href="/prices"]')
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
        s=BeautifulSoup(client.get('/classic',params=params).text,'html.parser')
        assert len(s.select('#rank-a li a'))==len(s.select('#rank-q li a'))==10
        assert s.select_one('#rank-a li a').get_text()=='순위검증11'
        assert s.select_one('#rank-q li a').get_text()=='순위검증00'
        assert s.select('#rank-q .rank-value')[0].get_text(strip=True)=='12 (단위 미확인)'
        params.update(end=str(start+timedelta(days=105)),mid=ids[0],offset=100)
        s=BeautifulSoup(client.get('/classic',params=params).text,'html.parser')
        assert len(s.select('#dashboard-daily tbody tr'))==6
        chart=json.loads(s.select_one('#dashboard-chart')['data-chart'])
        assert len(chart['day'])==106
        assert sum(Decimal(r['amount']) for r in chart['month'])==1150
        assert s.select_one('[data-summary=qty]').get_text(strip=True)=='117'
        assert s.select_one('[data-summary=amount]').get_text(strip=True)=='1,150원'
        assert client.get('/static/dashboard.js').status_code==200


def test_removed_cost_conversion_uses_record_unit_everywhere():
    from bs4 import BeautifulSoup
    from openpyxl import load_workbook
    with TestClient(app) as client:
        client.auth=('admin','test-password-1234')
        with engine.begin() as c:
            i=add_material(c,'단가검증라디치오','통',du='BOX',df='12')
            # Simulate obsolete configuration from a prior deployment.
            c.execute(update(materials).where(materials.c.id==i).values(cost_unit='개',cost_factor=2))
            save_rule(c,'단가검증라디치오 원본',i,'BOX',12,True)
            c.execute(insert(records),[dict(day=date(2034,1,d),material_id=i,original_name='과거',quantity=q,amount=a,source_key=f'unit-test:{d}') for d,q,a in [(1,60,150000),(2,36,108000),(3,48,96000)]])
        params={'start':'2034-01-01','end':'2034-01-03','mid':i}
        page=BeautifulSoup(client.get('/materials').text,'html.parser')
        assert not page.select('[name=cost_unit], [name=cost_factor]')
        assert '단가계산 단위' not in page.text and '단가 환산수량' not in page.text
        s=BeautifulSoup(client.get('/classic',params=params).text,'html.parser')
        assert [s.select_one(f'[data-summary={k}]').get_text(strip=True) for k in ['qty','avg','amount']]==['12 BOX','2,458원/통','354,000원']
        chart=json.loads(s.select_one('#dashboard-chart')['data-chart'])
        for grain in ('day','week','month'):
            assert all(x['avg_label'].endswith('/통') for x in chart[grain])
        assert Decimal(chart['day'][0]['avg'])==2500 and Decimal(chart['month'][0]['qty'])==12
        assert Decimal(chart['month'][0]['avg']).quantize(Decimal('.01'))==Decimal('2458.33')
        s=BeautifulSoup(client.get('/classic',params={**params,'mid':0}).text,'html.parser')
        assert '12 BOX' in s.select_one('#rank-q').get_text() and '2,458원/통' in s.select_one('#dashboard-products').get_text()
        assert '2,500원/통' in client.get('/records',params=params).text
        api=client.get('/api/v1/daily-prices',params=params).json()[0]
        assert Decimal(api['quantity'])==60 and Decimal(api['unit_price'])==2500
        assert Decimal(api['cost_quantity'])==60 and Decimal(api['cost_unit_price'])==2500 and api['cost_unit']=='통' and api['cost_factor']=='1'
        api_material=next(r for r in client.get('/api/v1/materials').json() if r['id']==code(i))
        assert api_material['cost_unit']=='통' and api_material['cost_factor']=='1'
        w=load_workbook(io.BytesIO(client.get('/export.xlsx',params=params).content));header,row,*_=list(w.active.values)
        assert '단가계산 단위' not in header and '단가 환산수량' not in header
        assert row[4:6]==(60,150000) and row[7:]==(2500,'통','BOX',12,5)
        # Old form fields cannot change the new calculation; obsolete values remain in the backup only.
        edit={'csrf':TOKEN,'material_name':'단가검증라디치오','base_unit':'통','display_unit':'BOX','display_factor':'12','cost_unit':'g','cost_factor':'100'}
        assert client.post(f'/materials/{i}',data=edit).url.path=='/materials'
        with engine.connect() as c:
            assert c.execute(select(materials.c.cost_unit,materials.c.cost_factor).where(materials.c.id==i)).one()==('개',2)
            assert c.execute(select(func.sum(records.c.quantity),func.sum(records.c.amount)).where(records.c.material_id==i)).one()==(144,354000)
        data=[{'row_type':'goods','name':'단가검증라디치오 원본','quantity':2,'unit':'BOX','unit_price':24000,'sum_amount':48000}]
        r=client.post('/upload',data={'csrf':TOKEN},files={'html':('a.html',make_html('UNIT-NEW','2034-01-04',data))})
        client.post(r.url.path+'/process',data={'csrf':TOKEN,'confirm':'yes'})
        api=client.get('/api/v1/daily-prices',params={**params,'end':'2034-01-04'}).json()[-1]
        assert Decimal(api['quantity'])==24 and Decimal(api['display_quantity'])==2 and Decimal(api['cost_unit_price'])==2000
        assert client.post('/materials',data={'csrf':TOKEN,'material_name':'단위없는원물'}).url.path=='/materials'
        assert material_units('')==''


def test_bulk_pending_and_chronological_order():
    from bs4 import BeautifulSoup
    with TestClient(app) as client:
        client.auth=('admin','test-password-1234')
        with engine.begin() as c:
            i=add_material(c,'일괄검증','단')
            save_rule(c,'일괄 기존',i,'BOX',10,True)
        def row(n):return {'row_type':'goods','name':n,'quantity':2,'unit':'BOX','unit_price':1000,'sum_amount':2000}
        def upload(no,d,rows,process_now=True):
            r=client.post('/upload',data={'csrf':TOKEN},files={'html':('a.html',make_html(no,d,rows))});path=r.url.path
            assert path.startswith('/slips/'),r.text[:500]
            if process_now:client.post(path+'/process',data={'csrf':TOKEN,'confirm':'yes'})
            return path
        a=upload('BULK-12','2035-01-12',[row('일괄 기존'),row('일괄 신규'),row('일괄 미사용'),row('일괄 불일치')])
        b=upload('BULK-10','2035-01-10',[row('일괄 신규')])
        cpath=upload('BULK-11','2035-01-11',[row('일괄 기존')])
        draft=upload('BULK-DRAFT','2035-01-09',[row('일괄 신규')],False)
        cancelled=upload('BULK-CANCEL','2035-01-08',[row('일괄 신규')]);client.post(cancelled+'/process',data={'csrf':TOKEN,'confirm':'yes','mode':'cancel'})
        with engine.begin() as c:
            save_rule(c,'일괄 신규',i,'BOX',10,True)
            save_rule(c,'일괄 미사용',i,'BOX',1,False)
            save_rule(c,'일괄 불일치',i,'KG',1,True)
        r=client.post('/pending/process',data={'csrf':TOKEN,'confirm':'yes'});assert '매입 반영 2건 · 미사용 제외 1건 · 계속 확인 필요 1건' in r.text
        soup=BeautifulSoup(r.text,'html.parser');pending_rows=[tr.get_text(strip=True) for tr in soup.select('table tr')]
        assert not any('BULK-10' in t for t in pending_rows)
        assert any('BULK-12' in t and '단위 불일치' in t for t in pending_rows)
        assert not any('BULK-DRAFT' in t for t in pending_rows)
        r=client.post('/pending/process',data={'csrf':TOKEN,'confirm':'yes'});assert '매입 반영 0건' in r.text
        with engine.connect() as c:
            assert c.execute(select(func.count()).select_from(records).where(records.c.material_id==i)).scalar()==4
            assert c.execute(select(func.sum(records.c.quantity)).where(records.c.material_id==i)).scalar()==80
        s=BeautifulSoup(client.get('/slips').text,'html.parser')
        names=[x.get_text() for x in s.select('table a') if x.get_text() in ['BULK-10','BULK-11','BULK-12']]
        assert names==['BULK-12','BULK-11','BULK-10']
        s=BeautifulSoup(client.get('/records',params={'start':'2035-01-10','end':'2035-01-12','mid':i}).text,'html.parser')
        assert [r.select_one('td').get_text() for r in s.select('table tr')[1:]]==['2035-01-12','2035-01-12','2035-01-11','2035-01-10']


def test_additive_migration(tmp_path,monkeypatch):
    import app.db as db
    from sqlalchemy import create_engine,text,inspect
    e=create_engine('sqlite:///'+str(tmp_path/'legacy.sqlite'))
    # Reproduce the old materials schema and a previously saved original quantity.
    with e.begin() as c:
        c.execute(text('CREATE TABLE purchase_materials (id INTEGER PRIMARY KEY, name VARCHAR(200) NOT NULL, name_key VARCHAR(200) NOT NULL UNIQUE, unit VARCHAR(50) NOT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)'))
        c.execute(text("INSERT INTO purchase_materials (id,name,name_key,unit) VALUES (257,'기존원물','기존원물','박스')"))
    monkeypatch.setattr(db,'engine',e)
    db.init()
    with e.begin() as c:
        c.execute(insert(records).values(day=date(2026,12,1),material_id=257,original_name='기존원물',quantity=3,amount=90000,source_key='old:1'))
    db.init() # restart is idempotent
    with e.connect() as c:
        r=c.execute(select(materials)).mappings().one()
        assert r['id']==257 and r['unit']=='박스' and r['cost_unit'] is None and r['cost_factor'] is None
        assert c.execute(select(records.c.quantity,records.c.amount)).one()==(3,90000)
    e.dispose()


def test_record_display_and_cost_units_independent():
    from bs4 import BeautifulSoup
    from openpyxl import load_workbook
    with TestClient(app) as client:
        client.auth=('admin','test-password-1234')
        with engine.begin() as c:
            i=add_material(c,'표시검증라디치오','통')
            j=add_material(c,'표시검증기타','kg')
            c.execute(insert(records),[dict(day=date(2038,1,d),material_id=i,original_name='과거',quantity=q,amount=a,source_key=f'display-unit:{d}') for d,q,a in [(11,96,48000),(14,120,40000),(15,108,42000)]])
            c.execute(insert(records).values(day=date(2038,1,15),material_id=j,original_name='기타',quantity=30,amount=20000,source_key='display-unit:other'))
            save_rule(c,'표시검증라디치오 원본',i,'BOX',12,True)
        edit={'csrf':TOKEN,'material_name':'표시검증라디치오','base_unit':'통','display_unit':'BOX','display_factor':'12','cost_unit':'','cost_factor':''}
        assert client.post(f'/materials/{i}',data=edit).url.path=='/materials'
        params={'start':'2038-01-11','end':'2038-01-15','mid':i}
        s=BeautifulSoup(client.get('/classic',params=params).text,'html.parser')
        assert [s.select_one(f'[data-summary={k}]').get_text(strip=True) for k in ['qty','avg','amount']]==['27 BOX','401원/통','130,000원']
        chart=json.loads(s.select_one('#dashboard-chart')['data-chart'])
        assert Decimal(chart['month'][0]['qty'])==27 and Decimal(chart['month'][0]['avg']).quantize(Decimal('.01'))==Decimal('401.23')
        assert '9 BOX' in s.select_one('#dashboard-daily').get_text()
        assert not s.select('#dashboard-products')
        ranks=BeautifulSoup(client.get('/classic',params={**params,'mid':0}).text,'html.parser').select('#rank-q li')
        assert '표시검증기타' in ranks[0].get_text() and '27 BOX' in ranks[1].get_text()
        assert '108 통' not in client.get('/records',params=params).text and '9 BOX' in client.get('/records',params=params).text  # storage quantity hidden in legacy row
        api=client.get('/api/v1/daily-prices',params=params).json()[0]
        assert Decimal(api['quantity'])==96 and api['record_unit']=='통' and Decimal(api['display_quantity'])==8 and api['display_unit']=='BOX' and Decimal(api['cost_unit_price'])==500
        row=list(load_workbook(io.BytesIO(client.get('/export.xlsx',params=params).content)).active.values)[1]
        assert row[4]==96 and row[7]==500 and row[9:]==('BOX',12,8)
        for changes,msg in [({'display_factor':''},'표시단위당 수량을 입력'),({'display_factor':'0'},'숫자 범위'),({'base_unit':''},'기록단위를 입력')]:
            assert msg in client.post(f'/materials/{i}',data={**edit,**changes}).text
        with engine.connect() as c:
            assert c.execute(select(func.sum(records.c.quantity),func.sum(records.c.amount)).where(records.c.material_id==i)).one()==(324,130000)
        data=[{'row_type':'goods','name':'표시검증라디치오 원본','quantity':2,'unit':'BOX','unit_price':6000,'sum_amount':12000}]
        r=client.post('/upload',data={'csrf':TOKEN},files={'html':('a.html',make_html('DISPLAY-NEW','2038-01-16',data))})
        client.post(r.url.path+'/process',data={'csrf':TOKEN,'confirm':'yes'})
        api=client.get('/api/v1/daily-prices',params={**params,'end':'2038-01-16'}).json()[-1]
        assert Decimal(api['quantity'])==24 and Decimal(api['display_quantity'])==2 and Decimal(api['cost_unit_price'])==500
        # Clear the optional display settings without changing stored quantities.
        client.post(f'/materials/{i}',data={**edit,'display_unit':'','display_factor':''})
        assert '324 통' in client.get('/classic',params=params).text


def test_v14_migration_preserves_existing_cost_settings(tmp_path,monkeypatch):
    import app.db as db
    from sqlalchemy import create_engine,text
    e=create_engine('sqlite:///'+str(tmp_path/'v14.sqlite'))
    with e.begin() as c:
        c.execute(text('CREATE TABLE purchase_materials (id INTEGER PRIMARY KEY, name VARCHAR(200) NOT NULL, name_key VARCHAR(200) NOT NULL UNIQUE, unit VARCHAR(50) NOT NULL, cost_unit VARCHAR(50), cost_factor NUMERIC(28,8), created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)'))
        c.execute(text("INSERT INTO purchase_materials (id,name,name_key,unit,cost_unit,cost_factor) VALUES (266,'라디치오','라디치오','BOX','통',12)"))
    monkeypatch.setattr(db,'engine',e)
    db.init()
    with e.begin() as c:
        c.execute(insert(records).values(day=date(2026,12,15),material_id=266,original_name='라디치오',quantity=324,amount=130000,source_key='v14:1'))
    db.init()
    with e.connect() as c:
        r=c.execute(select(materials)).mappings().one()
        assert (r['id'],r['unit'],r['cost_unit'],r['cost_factor'],r['display_unit'],r['display_factor'])==(266,'BOX','통',12,None,None)
        assert c.execute(select(records.c.quantity,records.c.amount)).one()==(324,130000)
    e.dispose()


def test_variable_box_quantity_correction_and_restore():
    from bs4 import BeautifulSoup
    from openpyxl import load_workbook
    with TestClient(app) as client:
        client.auth=('admin','test-password-1234')
        with engine.begin() as c:
            i=add_material(c,'가변검증고수','단',du='박스',df='10')
            save_rule(c,'가변 고수',i,'BOX',10,True)
            save_rule(c,'가변 고수(단)',i,'',1,True)
        def upload(no,d,raw,qty,unit_,amt):
            rows=[dict(row_type='goods',name=raw,quantity=qty,unit=unit_,unit_price=amt/qty,sum_amount=amt)]
            r=client.post('/upload',data={'csrf':TOKEN},files={'html':('a.html',make_html(no,d,rows))})
            path=r.url.path;assert path.startswith('/slips/'),r.text[:500]
            assert client.post(path+'/process',data={'csrf':TOKEN,'confirm':'yes'}).url.path==path
            with engine.connect() as c:
                rid=c.execute(select(records.c.id).select_from(records.join(lines,records.c.line_id==lines.c.id).join(slips,lines.c.slip_id==slips.c.id)).where(slips.c.number==no)).scalar_one()
            return path,rid
        a,rid=upload('VARIABLE-10','2039-01-10','가변 고수',3,'BOX',90000)
        b,rid2=upload('VARIABLE-11','2039-01-11','가변 고수',3,'BOX',90000)
        params=dict(start='2039-01-10',end='2039-01-11',mid=i)
        def totals(expected):
            soup=BeautifulSoup(client.get('/classic',params=params).text,'html.parser')
            assert [soup.select_one(f'[data-summary={k}]').get_text(strip=True) for k in ['qty','avg','amount']]==expected
            return soup
        totals(['6 박스','3,000원/단','180,000원'])
        data={'csrf':TOKEN,'actual_quantity':'18',**params}
        path=f'/records/{rid2}/quantity'
        assert client.post(path,data=data).url.path=='/records'
        soup=totals(['6 박스','3,750원/단','180,000원'])
        chart=json.loads(soup.select_one('#dashboard-chart')['data-chart'])
        assert Decimal(chart['month'][0]['qty'])==6 and Decimal(chart['month'][0]['avg'])==3750
        assert '3 박스' in soup.select_one('#dashboard-daily').get_text()
        rank=BeautifulSoup(client.get('/classic',params={**params,'mid':0}).text,'html.parser').select_one('#rank-q').get_text()
        assert '6 박스' in rank
        api=client.get('/api/v1/daily-prices',params=params).json()[-1]
        assert Decimal(api['quantity'])==18 and Decimal(api['display_quantity'])==3 and Decimal(api['cost_unit_price'])==5000
        rec=BeautifulSoup(client.get('/records',params=params).text,'html.parser')
        assert '18 단' in rec.select_one('tr.manual-row').get_text() and '3 박스' in rec.select_one('tr.manual-row').get_text()
        assert '3 BOX' not in rec.select_one('tr.manual-row').get_text()
        slip_page=BeautifulSoup(client.get(b).text,'html.parser')
        assert any([td.get_text(strip=True) for td in tr.find_all('td',recursive=False)][2:4]==['BOX','3'] for tr in slip_page.select('tr'))
        assert '원래값 복원' in rec.text and '직접 수정' in client.get(b).text
        row=list(load_workbook(io.BytesIO(client.get('/export.xlsx',params=params).content)).active.values)[-1]
        assert row[4]==18 and row[5]==90000 and row[7]==5000 and row[11]==3
        # Repeat registration must keep manual overrides and not duplicate the record.
        client.post(b+'/process',data={'csrf':TOKEN,'confirm':'yes','mode':'pending'})
        totals(['6 박스','3,750원/단','180,000원'])
        with engine.connect() as c:
            rr=c.execute(select(records).where(records.c.id==rid2)).mappings().one()
            ln=c.execute(select(lines).where(lines.c.id==rr['line_id'])).mappings().one()
            assert rr['quantity']==18 and rr['amount']==90000 and ln['quantity']==3 and ln['converted_quantity']==30 and ln['manual_quantity']==18
        assert '숫자 범위' in client.post(path,data={**data,'actual_quantity':'0'}).text
        totals(['6 박스','3,750원/단','180,000원'])
        client.post(path,data={**data,'mode':'restore'})
        totals(['6 박스','3,000원/단','180,000원'])
        # Loose bundles count as box equivalents, not as literal boxes.
        upload('VARIABLE-12','2039-01-12','가변 고수(단)',5,'단',15000)
        params['end']='2039-01-12'
        totals(['6.5 박스','3,000원/단','195,000원'])
        # Historical data lacks the original packaging, so stays a fixed-factor equivalent.
        with engine.begin() as c:
            old=c.execute(insert(records).values(day=date(2039,1,13),material_id=i,original_name='이전',quantity=20,amount=60000,source_key='variable-old').returning(records.c.id)).scalar_one()
        assert '신규 매입기록만 수정' in client.post(f'/records/{old}/quantity',data=data).text
        params['end']='2039-01-13'
        totals(['8.5 박스','3,000원/단','255,000원'])


def test_v15_lines_migration(tmp_path,monkeypatch):
    import app.db as db
    from sqlalchemy import create_engine,text,inspect
    e=create_engine('sqlite:///'+str(tmp_path/'v15-lines.sqlite'))
    # Create the current schema then emulate an older copy without the new column.
    monkeypatch.setattr(db,'engine',e)
    db.init()
    with e.begin() as c:
        c.execute(text('ALTER TABLE purchase_lines DROP COLUMN manual_quantity'))
        i=add_material(c,'기존 고수','단')
        sid=c.execute(insert(slips).values(number='MIGRATION-16',day=date(2039,2,1),legacy=False,cancelled=False).returning(slips.c.id)).scalar_one()
        lid=c.execute(text("INSERT INTO purchase_lines (slip_id,original,unit,quantity,amount,material_id,converted_quantity,applied_multiplier,status) VALUES (:sid,'고수','BOX',3,90000,:mid,30,10,'입력완료') RETURNING id"),{'sid':sid,'mid':i}).scalar_one()
        c.execute(insert(records).values(day=date(2039,2,1),material_id=i,original_name='고수',quantity=30,amount=90000,line_id=lid))
    db.init();db.init()
    with e.connect() as c:
        assert 'manual_quantity' in {r['name'] for r in inspect(c).get_columns(lines.name)}
        assert c.execute(select(lines.c.quantity,lines.c.converted_quantity,lines.c.manual_quantity)).one()==(3,30,None)
        assert c.execute(select(records.c.quantity,records.c.amount)).one()==(30,90000)
    e.dispose()


def test_v17_connection_checks_and_registration():
    from bs4 import BeautifulSoup
    with TestClient(app) as client:
        client.auth=('admin','test-password-1234')
        with engine.begin() as c:
            missing=add_material(c,'연결검증미등록')
            inactive_id=add_material(c,'연결검증미사용')
            active_id=add_material(c,'연결검증정상')
            save_rule(c,'연결검증 미사용 원본',inactive_id,'BOX',1,False)
            save_rule(c,'연결검증 정상 원본',active_id,'BOX',1,True)
            save_rule(c,'연결검증 정상 보조',active_id,'',1,False)
        def pending_page():
            return BeautifulSoup(client.get('/pending').text,'html.parser')
        s=pending_page()
        assert '연결검증미등록' in s.select_one('#pending-lines').text
        assert '연결검증미사용' in s.select_one('#inactive-rules').text
        assert '연결검증정상' not in s.select_one('#pending-lines').text+s.select_one('#inactive-rules').text
        assert s.select_one('[data-count=orphan-rules]').text=='0건'
        link=s.select_one(f'#pending-lines a[href="/rules?mid={missing}"]')
        assert link is not None
        form=BeautifulSoup(client.get(link['href']).text,'html.parser').select_one('main dialog form')
        assert form.select_one('select[name=material_id] option[selected]')['value']==str(missing)
        assert form.select_one('input[name=original]')['value']==''
        assert client.post('/rules',data={'csrf':TOKEN,'original':'연결검증 등록 원본','material_id':missing,'multiplier':'1','use':'사용'}).url.path=='/rules'
        assert '연결검증미등록' not in pending_page().select_one('#pending-lines').text
        r=client.post('/rules',data={'csrf':TOKEN,'original':'연결검증 미사용 원본','material_id':inactive_id,'source_unit':'BOX','multiplier':'1','use':'사용','replace':'yes'})
        assert r.url.path=='/rules'
        assert '연결검증미사용' not in pending_page().select_one('#inactive-rules').text
        for path in ['/materials','/rules']:
            assert BeautifulSoup(client.get(path).text,'html.parser').select_one('#connection-summary') is None
        with engine.connect() as c:
            assert c.execute(select(rules.c.multiplier).where(rules.c.material_id==missing)).scalar_one()==1


def test_v17_orphan_detection_and_repair_link(tmp_path,monkeypatch):
    import app.main as main
    from sqlalchemy import create_engine
    from bs4 import BeautifulSoup
    # Simulated damaged old database, without FK enforcement. Normal production FKs prevent this state.
    e=create_engine('sqlite:///'+str(tmp_path/'orphan.sqlite'))
    m.create_all(e)
    with e.begin() as c:
        good=add_material(c,'연결복구원물')
        rid=c.execute(insert(rules).values(original='연결끊긴규칙',name_key='연결끊긴규칙',material_id=99999,unit='BOX',multiplier=12,active=True).returning(rules.c.id)).scalar_one()
        missing,orphan,inactive=main.rule_connection_status(c)
        assert [x['id'] for x in orphan]==[rid] and [x['id'] for x in missing]==[good] and not inactive
    with TestClient(app) as client:
        client.auth=('admin','test-password-1234')
        monkeypatch.setattr(main,'engine',e)
        s=BeautifulSoup(client.get('/pending').text,'html.parser')
        assert s.select_one('[data-count=orphan-rules]').text=='1건'
        link=s.select_one('#orphan-rules a')['href']
        row=BeautifulSoup(client.get(link).text,'html.parser').select_one('dialog[data-auto]')
        assert row.select_one('[name=original]')['value']=='연결끊긴규칙'
        assert row.select_one('input[name=replace]')['value']=='yes'
        # Repair via the existing rule domain operation (same transaction semantics).
        with e.begin() as c:save_rule(c,'연결끊긴규칙',good,'BOX',12,True,True)
        s=BeautifulSoup(client.get('/pending').text,'html.parser')
        assert s.select_one('[data-count=orphan-rules]').text=='0건'
        assert s.select_one('[data-count=pending-lines]').text=='0건'
    e.dispose()


def test_v17_record_table_and_portion_detail():
    from bs4 import BeautifulSoup
    from openpyxl import load_workbook
    with TestClient(app) as client:
        client.auth=('admin','test-password-1234')
        with engine.begin() as c:
            i=add_material(c,'화면검증타임','100g',du='kg',df='10')
            save_rule(c,'화면검증 타임',i,'KG',10,True)
        r=client.post('/upload',data={'csrf':TOKEN},files={'html':('a.html',make_html('DISPLAY-17','2041-01-01',[dict(row_type='goods',name='화면검증 타임',quantity=9,unit='KG',unit_price=12000,sum_amount=108000)]))})
        assert r.url.path.startswith('/slips/')
        client.post(r.url.path+'/process',data={'csrf':TOKEN,'confirm':'yes'})
        params={'start':'2041-01-01','end':'2041-01-01','mid':i}
        soup=BeautifulSoup(client.get('/records',params=params).text,'html.parser')
        table=soup.select_one('table')
        assert [x.get_text(strip=True) for x in table.select('th')]==['매입일','원물번호','품명','기존/원본 품명','매입량','평균단가','총매입금액','수정']
        row=table.select('tr')[1]
        assert len(row.find_all('td',recursive=False))==8
        assert '전표 원본 수량' not in [x.get_text(strip=True) for x in table.select('th')]
        assert [x.get_text(strip=True) for x in row.find_all('td',recursive=False)[4:7]]==['9 kg','1,200원/100g','108,000원']
        details=row.select_one('details');assert '90 × 100g' in details.text and not details.has_attr('open')
        assert details.select_one('input[name=actual_quantity]')['value']=='90'
        with engine.connect() as c:
            assert c.execute(select(records.c.quantity,records.c.amount,records.c.original_price).where(records.c.material_id==i)).one()==(90,108000,None)
            assert c.execute(select(lines.c.original_unit_price).where(lines.c.material_id==i)).scalar_one()==12000
            assert c.execute(select(lines.c.quantity,lines.c.unit).where(lines.c.material_id==i)).one()==(9,'KG')
        row=list(load_workbook(io.BytesIO(client.get('/export.xlsx',params=params).content)).active.values)[1]
        assert row[4:8]==(90,108000,None,1200)
        api=client.get('/api/v1/daily-prices',params=params).json()[0]
        assert Decimal(api['quantity'])==90 and Decimal(api['display_quantity'])==9 and Decimal(api['cost_unit_price'])==1200


def test_negative_items_hidden_and_not_applied():
    from bs4 import BeautifulSoup
    from openpyxl import load_workbook
    with TestClient(app) as client:
        client.auth=('admin','test-password-1234')
        with engine.begin() as c:
            mid=add_material(c,'음수테스트정상','BOX')
            save_rule(c,'음수테스트정상',mid,'BOX',1,True)
            # Simulate previously stored unprocessed negative row from v1.7.
            sid=c.execute(insert(slips).values(number='NEG-OLD',day=date(2041,1,1),total=-9000,legacy=False,cancelled=False).returning(slips.c.id)).scalar_one()
            c.execute(insert(lines).values(slip_id=sid,original='음수과거품목',unit='BOX',quantity=-1,amount=-9000,status='반품/수량 확인'))
        def row(n,q,a):return dict(row_type='goods',name=n,quantity=q,unit='BOX',unit_price=1000,sum_amount=a)
        r=client.post('/upload',data={'csrf':TOKEN},files={'html':('a.html',make_html('NEG-MIX','2041-01-02',[row('음수테스트정상',2,2000),row('음수수량품목',-1,-9000),row('음수금액품목',1,-100),row('음수수량양수금액',-2,100)]))})
        path=r.url.path
        assert '음수테스트정상' in r.text and '대기 → 입력완료' in r.text
        for n in ['음수수량품목','음수금액품목','음수수량양수금액']:assert n not in r.text
        assert '전표 총액 -7,000원' in r.text and '품목 합계 -7,000원' in r.text
        pending=client.get('/pending').text
        for n in ['음수과거품목','음수수량품목','음수금액품목','음수수량양수금액']:assert n not in pending
        listing=client.get('/slips').text
        assert 'NEG-OLD' in listing and 'NEG-MIX' in listing and '-7,000원' in listing
        for mode in ['pending','pending']:
            r=client.post(path+'/process',data={'csrf':TOKEN,'mode':mode,'confirm':'yes'});assert '입력완료' in r.text
        client.post('/pending/process',data={'csrf':TOKEN,'confirm':'yes'})
        r=client.post('/upload',data={'csrf':TOKEN},files={'html':('a.html',make_html('NEG-ONLY','2041-01-03',[row('음수전용품목',-1,-9000)]))})
        assert '반영할 품목이 없습니다' in r.text and '음수전용품목' not in r.text
        assert 'NEG-ONLY' in client.get('/slips').text and '전표 총액 -9,000원' in r.text
        assert 'value="cancel"' in r.text and 'value="pending"' not in r.text
        assert '취소됨' in client.post(r.url.path+'/process',data={'csrf':TOKEN,'mode':'cancel','confirm':'yes'}).text
        with engine.connect() as c:
            sid2=c.execute(select(slips.c.id).where(slips.c.number=='NEG-MIX')).scalar_one()
            assert c.execute(select(func.count()).select_from(lines).where(lines.c.slip_id==sid2)).scalar_one()==4
            assert c.execute(select(func.count()).select_from(lines).where(lines.c.slip_id==sid2,lines.c.status=='음수제외')).scalar_one()==3
            assert c.execute(select(func.sum(records.c.amount)).where(records.c.material_id==mid)).scalar_one()==2000
        # Existing negative historical records are not deleted, but ordinary queries exclude them.
        with engine.begin() as c:
            c.execute(insert(records).values(day=date(2041,1,2),material_id=mid,original_name='음수이전기록',quantity=-1,amount=-9000,source_key='negative-test-legacy'))
        params={'start':'2041-01-01','end':'2041-01-03','mid':mid}
        api=client.get('/api/v1/daily-prices',params=params).json()
        assert len(api)==1 and Decimal(api[0]['amount'])==2000 and Decimal(api[0]['quantity'])==2
        assert '음수이전기록' not in client.get('/records',params=params).text
        w=load_workbook(io.BytesIO(client.get('/export.xlsx',params=params).content))
        assert len(list(w.active.values))==2
        assert '음수전용품목' in client.get('/backup.json').text



def test_v19_cancelled_slip_reupload_and_duplicate_guard():
    from bs4 import BeautifulSoup
    with TestClient(app) as client:
        client.auth=('admin','test-password-1234')
        with engine.begin() as c:
            mid=add_material(c,'재등록검증','통',du='BOX',df='12')
            save_rule(c,'재등록검증',mid,'BOX',12,True)
        def row(q,a):return {'row_type':'goods','name':'재등록검증','quantity':q,'unit':'BOX','unit_price':a/q,'sum_amount':a}
        def upload(rows):return client.post('/upload',data={'csrf':TOKEN},files={'html':('a.html',make_html('V19-REUPLOAD','2042-01-01',rows))})
        path=upload([row(2,24000)]).url.path
        sid=int(path.split('/')[-1])
        def action(mode):return client.post(path+'/process',data={'csrf':TOKEN,'mode':mode,'confirm':'yes'})
        # Cancel a staged slip and upload a changed version of the same number.
        assert '취소됨' in action('cancel').text
        r=upload([row(3,36000)]);assert r.url.path==path and not r.url.query and '취소됨' not in r.text
        with engine.connect() as c:
            assert c.execute(select(lines.c.quantity).where(lines.c.slip_id==sid)).scalar_one()==3
            assert c.execute(select(records.c.id).where(records.c.material_id==mid)).first() is None
        assert '입력완료' in action('pending').text
        assert '중복 저장하지 않았습니다' in upload([row(4,48000)]).text
        with engine.connect() as c:
            assert c.execute(select(records.c.quantity).where(records.c.material_id==mid)).scalar_one()==36
            assert c.execute(select(records.c.amount).where(records.c.material_id==mid)).scalar_one()==36000
        # Cancel a previously posted slip, including a manual correction, and start a fresh review.
        with engine.begin() as c:
            rid=c.execute(select(records.c.id).where(records.c.material_id==mid)).scalar_one()
            correct_record_quantity(c,rid,'30')
        r=action('cancel');assert '매입 반영 금액 0원' in r.text
        r=upload([row(1,12000),row(-1,-12000)]);assert r.url.path==path and not r.url.query
        with engine.connect() as c:
            ls=c.execute(select(lines).where(lines.c.slip_id==sid)).mappings().all()
            assert len(ls)==2 and all(x['manual_quantity'] is None for x in ls)
            assert {x['status'] for x in ls}=={'대기','음수제외'}
            assert c.execute(select(records.c.id).where(records.c.material_id==mid)).first() is None
            events=c.execute(select(audit.c.detail).where(audit.c.action=='취소 전표 재등록 이전')).scalars().all()
            assert any(any(x['manual_quantity'] is not None for x in json.loads(v)['lines']) for v in events)
        action('pending');action('pending')
        with engine.connect() as c:
            assert c.execute(select(records.c.quantity).where(records.c.material_id==mid)).scalar_one()==12
            assert c.execute(select(records.c.amount).where(records.c.material_id==mid)).scalar_one()==12000
            assert c.execute(select(func.count()).select_from(slips).where(slips.c.number=='V19-REUPLOAD')).scalar_one()==1
        # Legacy slips must remain blocked, even if flagged cancelled.
        with engine.begin() as c:
            c.execute(insert(slips).values(number='V19-LEGACY',day=date(2042,1,2),legacy=True,cancelled=True,legacy_status='처리완료'))
        assert '중복 저장하지 않았습니다' in client.post('/upload',data={'csrf':TOKEN},files={'html':('a.html',make_html('V19-LEGACY','2042-01-02'))}).text


def test_v19_material_table_and_alias_preservation():
    from bs4 import BeautifulSoup
    with TestClient(app) as client:
        client.auth=('admin','test-password-1234')
        with engine.begin() as c:
            mid=add_material(c,'표개선원물','통',du='BOX',df='12')
            alias(c,'표개선별칭',mid)
            save_rule(c,'표개선전표',mid,'BOX',12,True)
        soup=BeautifulSoup(client.get('/materials').text,'html.parser')
        assert '이전 품명 연결' not in soup.text and '등록된 별칭' not in soup.text
        assert client.post('/aliases',data={'csrf':TOKEN,'old_name':'금지별칭','material_id':mid}).status_code==404
        table=soup.select_one('.materials-table')
        assert [x.text for x in table.select('thead th')]==['표시될 상품명','기록단위','매입량 표시단위','표시단위당 수량','관리']
        row=table.select_one('tr[data-search-row=표개선원물]')
        assert [x.text for x in row.select('td')[:4]]==['표개선원물','통','BOX','1 BOX = 12 통']
        row=BeautifulSoup(client.get(f'/materials?edit={mid}').text,'html.parser').select_one('dialog[data-auto]')
        assert code(mid) in row.text and row.select_one('[name=base_unit]').has_attr('readonly')
        assert row.select_one('input[name=display_factor]')['value']=='12'
        r=client.post(f'/materials/{mid}',data={'csrf':TOKEN,'material_name':'표개선변경','base_unit':'통','display_unit':'BOX','display_factor':'12','cost_unit':'','cost_factor':''})
        assert r.url.path=='/materials'
        with engine.connect() as c:
            assert lookup(c,'표개선원물')==lookup(c,'표개선별칭')==lookup(c,'표개선변경')==mid
            assert c.execute(select(rules.c.material_id).where(rules.c.original=='표개선전표')).scalar_one()==mid


def test_v191_register_and_past_quantity_correction():
    from bs4 import BeautifulSoup
    with TestClient(app) as client:
        client.auth=('admin','test-password-1234')
        with engine.begin() as c:
            mid=add_material(c,'과거수정테스트','단')
            save_rule(c,'과거수정테스트',mid,'BOX',10,True)
        rows=[dict(row_type='goods',name='과거수정테스트',quantity=2,unit='BOX',unit_price=30000,sum_amount=60000)]
        resp=client.post('/upload',data={'csrf':TOKEN},files={'html':('a.html',make_html('V191-PAST','2025-01-01',rows))})
        path=resp.url.path
        soup=BeautifulSoup(resp.text,'html.parser')
        assert soup.select_one('button[name=mode][value=pending]').get_text(strip=True)=='등록'
        assert soup.select_one('button[name=mode][value=all]') is None
        assert '확인 체크가 필요합니다' in client.post(path+'/process',data={'csrf':TOKEN,'mode':'pending'}).text
        client.post(path+'/process',data={'csrf':TOKEN,'mode':'pending','confirm':'yes'})
        with engine.connect() as c:
            rid=c.execute(select(records.c.id).where(records.c.material_id==mid)).scalar_one()
        assert '수량 수정' in client.get('/records',params={'start':'2025-01-01','end':'2025-01-01','mid':mid}).text
        assert client.post(f'/records/{rid}/quantity',data={'csrf':TOKEN,'actual_quantity':'12'}).url.path=='/records'
        with engine.begin() as c:
            save_rule(c,'과거수정테스트',mid,'BOX',6,True,replace=True)
        assert '전체 재처리 기능은 삭제되었습니다' in client.post(path+'/process',data={'csrf':TOKEN,'mode':'all','confirm':'yes'}).text
        client.post(path+'/process',data={'csrf':TOKEN,'mode':'pending','confirm':'yes'})
        with engine.connect() as c:
            r=c.execute(select(records).where(records.c.material_id==mid)).mappings().one()
            assert r['quantity']==12 and r['amount']==60000 and r['day']==date(2025,1,1)
        assert client.post(f'/records/{rid}/quantity',data={'csrf':TOKEN,'mode':'restore'}).url.path=='/records'
        with engine.connect() as c:
            assert c.execute(select(records.c.quantity).where(records.c.id==rid)).scalar_one()==20


def test_v192_selective_reactivation_and_slip_registration():
    from bs4 import BeautifulSoup
    with TestClient(app) as client:
        client.auth=('admin','test-password-1234')
        with engine.begin() as c:
            mid=add_material(c,'재사용아보카도','통',du='BOX',df='10')
            keep=add_material(c,'재사용기존품목','단')
            save_rule(c,'재사용아보카도',mid,'BOX',10,False)
            save_rule(c,'재사용기존품목',keep,'BOX',10,True)
        def row(n,q=2,u='BOX',a=60000):return dict(row_type='goods',name=n,quantity=q,unit=u,unit_price=30000,sum_amount=a)
        def upload(no,d,rows):return client.post('/upload',data={'csrf':TOKEN},files={'html':('a.html',make_html(no,d,rows))}).url.path
        def action(path,mode='pending'):return client.post(path+'/process',data={'csrf':TOKEN,'confirm':'yes','mode':mode})
        a=upload('REACT-A','2044-01-01',[row('재사용아보카도'),row('재사용기존품목'),row('재사용미등록')]);action(a)
        b=upload('REACT-B','2044-01-02',[row('재사용아보카도')]);action(b)
        cancelled=upload('REACT-CANCEL','2044-01-03',[row('재사용아보카도')]);action(cancelled);action(cancelled,'cancel')
        draft=upload('REACT-DRAFT','2044-01-04',[row('재사용아보카도')])
        mismatch=upload('REACT-MISMATCH','2044-01-05',[row('재사용아보카도',u='KG')]);action(mismatch)
        negative=upload('REACT-NEGATIVE','2044-01-06',[row('재사용아보카도',q=-1,a=-30000),row('재사용기존품목')]);action(negative)
        def line_id(path,n):
            with engine.connect() as c:return c.execute(select(lines.c.id).where(lines.c.slip_id==int(path.split('/')[-1]),lines.c.original==n)).scalar_one()
        aid,bid,mid_bad=line_id(a,'재사용아보카도'),line_id(b,'재사용아보카도'),line_id(mismatch,'재사용아보카도')
        with engine.begin() as c:
            rid=c.execute(select(records.c.id).where(records.c.line_id==line_id(a,'재사용기존품목'))).scalar_one()
            correct_record_quantity(c,rid,'12')
        def section():return BeautifulSoup(client.get('/pending').text,'html.parser').select_one('#reactivated-lines')
        assert 'REACT-A' not in section().text
        with engine.begin() as c:
            save_rule(c,'재사용아보카도',mid,'BOX',10,True,replace=True)
        sec=section();assert 'REACT-A' in sec.text and 'REACT-B' in sec.text and 'REACT-MISMATCH' in sec.text
        assert sec.select_one('form button').get_text(strip=True)=='선택 등록'
        assert sec.select_one('input[name=confirm][required]') is not None
        assert '단위 불일치' in sec.text
        for n in ['REACT-CANCEL','REACT-DRAFT','REACT-NEGATIVE']:assert n not in sec.text
        assert {int(x['value']) for x in sec.select('input[name=line_ids]')}=={aid,bid}
        assert '사용 전환 → 등록 가능' in client.get(a).text
        # Even when the same slip has an ordinary pending line, bulk must not reactivate.
        with engine.begin() as c:save_rule(c,'재사용미등록',keep,'BOX',10,True)
        client.post('/pending/process',data={'csrf':TOKEN,'confirm':'yes'})
        assert 'REACT-A' in section().text
        def choose(ids,confirm='yes'):return client.post('/pending/reactivate',data={'csrf':TOKEN,'confirm':confirm,'line_ids':ids})
        assert '확인 체크가 필요합니다' in choose([aid],'').text
        assert '등록할 품목을 선택하세요' in choose([]).text
        assert '등록할 수 없는 품목' in choose([aid,mid_bad]).text
        assert 'REACT-A' in section().text
        r=choose([aid]);assert '선택 품목 1건 등록 완료' in r.text
        assert 'REACT-A' not in section().text and 'REACT-B' in section().text
        assert '등록할 수 없는 품목' in choose([aid]).text
        # Reactivate the other record through the existing explicit registration button.
        assert '입력완료' in action(b).text
        action(a);action(b)
        with engine.connect() as c:
            got=c.execute(select(records).where(records.c.material_id==mid)).mappings().all()
            assert len(got)==2 and all(x['quantity']==20 and x['amount']==60000 for x in got)
            assert {x['day'] for x in got}=={date(2044,1,1),date(2044,1,2)}
            assert c.execute(select(records.c.quantity).where(records.c.id==rid)).scalar_one()==12
        assert 'REACT-B' not in section().text
        # A later rule deactivation invalidates a stale selection; leave all rows untouched.
        with engine.begin() as c:save_rule(c,'재사용아보카도',mid,'BOX',10,False,replace=True)
        assert 'REACT-MISMATCH' not in section().text
        assert '등록할 수 없는 품목' in choose([mid_bad]).text


def test_v195_pending_labels_order_and_visibility():
    from bs4 import BeautifulSoup
    with TestClient(app) as client:
        client.auth=('admin','test-password-1234')
        response=client.get('/pending')
        assert response.status_code==200
        soup=BeautifulSoup(response.text,'html.parser')
        expected=[('pending-lines','미등록 품목'),('unit-review','단위 확인'),('reactivated-lines','사용 전환 품목'),('orphan-rules','연결 오류'),('inactive-rules','미사용 원물')]
        assert [(a['href'][1:],a.get_text(strip=True)) for a in soup.select('#connection-summary a')]==expected
        assert [(s['id'],s.h2.get_text(strip=True)) for s in soup.select('main > section[id]')]==expected
        assert soup.select_one('[data-count=orphan-rules]').get_text(strip=True)=='0건'
        assert soup.select_one('#orphan-rules').get_text(strip=True).endswith('연결 오류 없음')
        form=soup.select_one('form[action="/pending/process"]')
        assert form.button.get_text(strip=True)=='일괄 등록'
        assert form.select_one('input[name=confirm][required]') is not None
        assert '등록할 품목을 확인했습니다.' in form.get_text()
        assert '처음 등록하지 않은 전표' in soup.select_one('#pending-lines').get_text()



def test_v195_unified_pending_and_reactivation_empty_table(tmp_path,monkeypatch):
    import app.main as main
    from bs4 import BeautifulSoup
    from sqlalchemy import create_engine
    e=create_engine('sqlite:///'+str(tmp_path/'unified.sqlite'))
    m.create_all(e)
    with e.begin() as c:
        c.execute(insert(lock).values(id=1))
        linked=add_material(c,'통합검증세이지','kg')
        alias(c,'통합검증 세이지 원본',linked)
        standalone=add_material(c,'통합검증버터헤드','통')
        sid=c.execute(insert(slips).values(number='UNIFIED-A',day=date(2045,1,1),legacy=False,cancelled=False).returning(slips.c.id)).scalar_one()
        for name in ['통합검증 세이지 원본','통합검증 세이지 원본','통합검증모르는상품']:
            c.execute(insert(lines).values(slip_id=sid,original=name,unit='KG',quantity=2,amount=40000,status='미등록상품'))
    with TestClient(app) as client:
        client.auth=('admin','test-password-1234')
        monkeypatch.setattr(main,'engine',e)
        def page():
            r=client.get('/pending');assert r.status_code==200
            return BeautifulSoup(r.text,'html.parser')
        s=page();sec=s.select_one('#pending-lines')
        assert s.select_one('#missing-rules') is None
        assert s.select_one('[data-count=pending-lines]').text=='4건'
        assert len(sec.select('[data-pending-line]'))==3
        assert len(sec.select('[data-missing-material]'))==1
        assert sec.select_one(f'[data-missing-material="{standalone}"]') is not None
        assert sec.select_one(f'[data-missing-material="{linked}"]') is None
        matches=[r for r in sec.select('[data-pending-line]') if '통합검증 세이지 원본' in r.text]
        assert len(matches)==2 and all('환산규칙 누락' in r.text for r in matches)
        href=matches[0].select('td')[-1].a['href']
        assert f'mid={linked}' in href
        form=BeautifulSoup(client.get(href).text,'html.parser').select_one('main dialog form')
        assert form.select_one('select[name=material_id] option[selected]')['value']==str(linked)
        assert form.select_one('input[name=original]')['value']=='통합검증 세이지 원본'
        assert '원물 확인 필요' in sec.text
        empty=s.select_one('#reactivated-lines')
        assert len(empty.select('th'))==9 and empty.select_one('td[colspan="9"]').text=='사용 전환 품목 없음'
        assert empty.select_one('button[disabled]') and empty.select_one('input[name=confirm][disabled]')
        with e.begin() as c:save_rule(c,'통합검증 세이지 원본',linked,'KG',1,True)
        client.post('/pending/process',data={'csrf':TOKEN,'confirm':'yes'})
        with e.connect() as c:
            assert c.execute(select(func.count()).select_from(records)).scalar()==2
            assert c.execute(select(func.sum(records.c.quantity))).scalar()==4
            assert c.execute(select(func.sum(records.c.amount))).scalar()==80000
        sec=page().select_one('#pending-lines')
        assert len(sec.select('[data-pending-line]'))==1 and len(sec.select('[data-missing-material]'))==1
        assert '통합검증 세이지 원본' not in sec.text
        client.post('/pending/process',data={'csrf':TOKEN,'confirm':'yes'})
        with e.connect() as c:assert c.execute(select(func.count()).select_from(records)).scalar()==2
    e.dispose()


def test_dashboard_price_analysis_single_day_and_history():
    from bs4 import BeautifulSoup
    with TestClient(app) as client:
        client.auth=('admin','test-password-1234')
        with engine.begin() as c:
            i=add_material(c,'가격분석검증','통',du='BOX',df='10')
            j=add_material(c,'가격분석다른원물','kg')
            rows=[(date(2041,1,1),i,10,5000),(date(2041,1,17),i,10,10000),(date(2041,2,4),i,20,40000),(date(2041,2,8),i,10,30000),(date(2041,2,10),i,10,40000),(date(2041,2,10),i,20,80000),(date(2041,2,11),i,1,900000),(date(2041,2,9),i,-10,-10000),(date(2041,2,10),j,1,990000)]
            c.execute(insert(records),[dict(day=d,material_id=m,original_name='검증',quantity=q,amount=a,source_key=f'analysis196:{k}') for k,(d,m,q,a) in enumerate(rows)])
        def get(start,end,mid=i):
            return BeautifulSoup(client.get('/classic',params=dict(start=start,end=end,mid=mid)).text,'html.parser')
        def value(s,key):return s.select_one(f'[data-analysis={key}]').get_text(strip=True)
        s=get('2041-02-10','2041-02-10')
        assert not s.select('#dashboard-products')
        assert len(s.select('#dashboard-daily tbody tr'))==1
        assert [x.get_text(strip=True) for x in s.select('#dashboard-daily tbody td')]==['2041-02-10','3 BOX','4,000원/통','+33.3%','3,167원/통','2,857원/통','120,000원']
        assert [value(s,k) for k in ['latest','previous','avg7','avg30','low30','high30']]==['4,000원/통','3,000원/통','3,167원/통','2,857원/통','1,000원/통','4,000원/통']
        assert 'price-up' in s.select_one('[data-analysis=change]')['class']
        assert len(json.loads(s.select_one('#dashboard-chart')['data-chart'])['day'])==1
        assert '시작일과 종료일을 모두 비우면' not in s.text and '조회 기간 전체 기준' not in s.text
        s=get('2041-02-09','2041-02-09')
        assert s.select_one('[data-summary=qty]').get_text(strip=True)=='0 BOX'
        assert s.select_one('[data-summary=avg]').get_text(strip=True)=='—'
        assert value(s,'latest')=='3,000원/통' and value(s,'previous')=='2,000원/통'
        assert not json.loads(s.select_one('#dashboard-chart')['data-chart'])['day']
        s=get('2040-01-01','2040-01-01');assert value(s,'latest')=='—' and value(s,'avg30')=='—'
        s=get('2041-02-10','2041-02-10',0);assert s.select('#dashboard-products') and not s.select('#dashboard-price-analysis')
        s=get('2041-02-04','2041-02-10');assert len(s.select('#dashboard-daily tbody tr'))==3
        assert s.select_one('#dashboard-daily tbody tr:last-child td:nth-child(4)').get_text(strip=True)=='+100.0%'
        with engine.connect() as c:assert c.execute(select(func.count()).select_from(records).where(records.c.source_key.like('analysis196:%'))).scalar()==9

def test_v2_live_preview_and_export(monkeypatch):
    import app.main as main
    def raise_error(req,e):raise e
    from bs4 import BeautifulSoup
    from openpyxl import load_workbook
    with TestClient(app) as client:
        client.auth=('admin','test-password-1234')
        with engine.begin() as c:
            mid=add_material(c,'v2라디치오','통','BOX','12')
            save_rule(c,'v2라디치오 원본',mid,'BOX',12,True)
            save_rule(c,'v2라디치오 낱개',mid,'통',1,True)
            kg=add_material(c,'v2바질','kg')
            save_rule(c,'v2바질 kg',kg,'kg',1,True)
        rules_html=BeautifulSoup(client.get('/rules').text,'html.parser')
        assert rules_html.select_one('tr[data-search-row^="v2바질 kg"] td:nth-child(4)').text=='1'
        for text,v in [('원본','12(통)'),('낱개','1')]:
            assert rules_html.select_one(f'tr[data-search-row^="v2라디치오 {text}"] td:nth-child(4)').text==v
        for d,m,scope in [(1,12,'once'),(6,8,'once'),(10,10,'future')]:
            rows=[dict(row_type='goods',name='v2라디치오 원본',quantity=10,unit='BOX',unit_price=38400,sum_amount=384000)]
            resp=client.post('/upload',data={'csrf':TOKEN},files={'html':('v2.html',make_html(f'V2-{d}',f'2048-02-{d:02}',rows))})
            line=BeautifulSoup(resp.text,'html.parser').select_one('[data-line]')['data-line']
            url=resp.url.path+'/line/'+line
            payload=dict(csrf=TOKEN,material_id=mid,multiplier=m,scope=scope,confirm='yes')
            assert client.post(url,data=payload).url.path==resp.url.path
            assert '반영할 수 없는' in client.post(url,data=payload).text
            with engine.connect() as c:
                assert c.execute(select(rules.c.multiplier).where(rules.c.original=='v2라디치오 원본')).scalar_one()==(10 if d==10 else 12)
        assert '기록단위를 바꿀 수 없습니다' in client.post(f'/materials/{mid}',data=dict(csrf=TOKEN,material_name='v2라디치오',base_unit='kg')).text
        params=dict(start='2048-02-06',end='2048-02-06')
        monkeypatch.setattr(main,"err",raise_error)
        home=client.get('/',params=params).text
        assert '384,000원' in home and '50.0%' in home and '10BOX' in home
        params['mid']=mid
        detail=client.get('/prices',params=params).text
        assert '4,800' in detail and '3,200' in detail and '10BOX' in detail
        assert json.loads(BeautifulSoup(detail,'html.parser').select_one('#plot')['data-rows'])[0]['v']==10
        wb=load_workbook(io.BytesIO(client.get('/export.xlsx',params={**params,'analysis':1}).content))
        assert len(wb.worksheets)==5 and wb.worksheets[1]['D2'].value==4800 and wb.worksheets[3]['E2'].value==80
        assert wb.worksheets[4]['E2'].value==3200

def test_v201_display_and_quantity_correction():
    from bs4 import BeautifulSoup
    from openpyxl import load_workbook
    from app.main import compact_quantity_label
    assert compact_quantity_label(338,'kg')=='338kg'
    assert compact_quantity_label(82,'box')=='82BOX'
    assert compact_quantity_label(21,'100g')=='21 × 100g'
    assert compact_quantity_label(2.5,'kg')=='2.5kg'
    with TestClient(app) as client:
        client.auth=('admin','test-password-1234')
        with engine.begin() as c:
            i=add_material(c,'표시수정적양파','kg','BOX',10)
            save_rule(c,'표시수정적양파 원본',i,'BOX',10,True)
            second=add_material(c,'가정렬확인','kg')
            save_rule(c,'가정렬확인',second,'kg',1,True)
        rows=[dict(row_type='goods',name='표시수정적양파 원본',quantity=2,unit='BOX',unit_price=30000,sum_amount=60000)]
        slip=client.post('/upload',data={'csrf':TOKEN},files={'html':('a.html',make_html('V201-A','2051-01-01',rows))}).url.path
        client.post(slip+'/process',data={'csrf':TOKEN,'confirm':'yes','mode':'pending'})
        with engine.connect() as c:
            rid=c.execute(select(records.c.id).where(records.c.material_id==i)).scalar_one()
        params=dict(start='2051-01-01',end='2051-01-01',mid=i)
        assert '3,000' in client.get('/prices',params=params).text
        client.post(f'/records/{rid}/quantity',data={'csrf':TOKEN,'actual_quantity':'18'})
        s=BeautifulSoup(client.get('/prices',params=params).text,'html.parser')
        assert '3,333' in s.select_one('.price-set').text and '2BOX' in s.select_one('.price-set').text
        plot=json.loads(s.select_one('#plot')['data-rows'])
        assert plot[0]['q']==18 and plot[0]['v']==2 and plot[0]['a']==60000
        x=load_workbook(io.BytesIO(client.get('/export.xlsx',params=params).content)).active
        assert x['E2'].value==18 and x['F2'].value==60000 and abs(x['H2'].value-60000/18)<1e-8
        for url in ['/materials','/rules']:
            rows=BeautifulSoup(client.get(url).text,'html.parser').select('[data-table-search] tbody tr')
            names=[r.select_one('td').get_text(strip=True) for r in rows]
            from app.main import korean_key
            assert names==sorted(names,key=korean_key)

def test_v203_previous_purchase_and_period_label(monkeypatch):
    from bs4 import BeautifulSoup
    import app.main as main
    from datetime import datetime as original_datetime
    class FixedTime(original_datetime):
        @classmethod
        def now(cls,tz=None):
            return cls(2099,12,22,9,tzinfo=tz)
    monkeypatch.setattr(main,'datetime',FixedTime)
    with TestClient(app) as client:
        client.auth=('admin','test-password-1234')
        with engine.begin() as c:
            mid=add_material(c,'직전매입일검증','kg')
            save_rule(c,'직전매입일검증 원본',mid,'kg',1,True)
            c.execute(insert(records),[
                dict(day=date(2099,12,d),material_id=mid,original_name='직전매입일검증',quantity=q,amount=a)
                for d,q,a in [(19,4,40000),(21,-1,-1000),(22,1,20000),(23,3,30000)]
            ])
        def parse(url):return BeautifulSoup(client.get(url).text,'html.parser')
        s=parse('/')
        assert s.select_one('.purchase-period').text=='2099-12-22'
        prev=next(a for a in s.select('.tabs a') if a.text=='직전 매입일')
        assert prev['href']=='?start=2099-12-19&end=2099-12-19&mid=0'
        s=parse('/'+prev['href'])
        assert s.select_one('.purchase-period').text=='2099-12-19'
        assert '40,000' in s.select_one('.cards .card').text
        assert parse('/?start=2099-12-01&end=2099-12-20').select_one('.purchase-period').text=='2099-12-01 ~ 12-20'
        assert parse('/?start=2098-12-01&end=2099-01-01').select_one('.purchase-period').text=='2098-12-01 ~ 2099-01-01'
        assert '어제' in parse('/records').select_one('.quick').text
        for path in ['/materials','/rules']:
            s=parse(path)
            assert s.select_one('.settings-list > .settings-table-scroll > table > thead')
            assert s.select_one('.settings-list > input[data-row-search]')
        class EarlyTime(original_datetime):
            @classmethod
            def now(cls,tz=None):return cls(1901,1,1,9,tzinfo=tz)
        monkeypatch.setattr(main,'datetime',EarlyTime)
        disabled=parse('/').select_one('.tabs button[disabled]')
        assert disabled.text=='직전 매입일'

def test_v204_bulk_quantity_preview_apply_and_restore():
    from bs4 import BeautifulSoup
    from openpyxl import load_workbook
    from app import bulk_quantity as bq
    with TestClient(app) as client:
        client.auth=('admin','test-password-1234')
        with engine.begin() as c:
            mid=add_material(c,'일괄미니양배추','kg')
            other=add_material(c,'일괄다른상품','kg')
            save_rule(c,'일괄미니양배추 원본',mid,'kg',11,True)
            save_rule(c,'일괄품목 BOX',mid,'BOX',11,True)
            save_rule(c,'일괄다른상품 원본',other,'kg',11,True)
            save_rule(c,'일괄품목 정상',mid,'kg',1,True)
            c.execute(insert(records).values(day=date(2097,12,1),material_id=mid,original_name='과거이관',quantity=121,amount=132000))
        def row(n,q,u='KG',a=None):
            return dict(row_type='goods',name=n,quantity=q,unit=u,unit_price=12000,sum_amount=a or q*12000)
        def upload(k,day,rows):
            path=client.post('/upload',data={'csrf':TOKEN},files={'html':('b.html',make_html('BULK204-'+k,day,rows))}).url.path
            assert path.startswith('/slips/')
            assert client.post(path+'/process',data={'csrf':TOKEN,'confirm':'yes'}).url.path==path
            return path
        name='일괄미니양배추 원본'
        upload('a','2097-12-17',[row(name,11),row('일괄품목 BOX',2,'BOX'),row('일괄다른상품 원본',11),row('일괄품목 정상',4)])
        upload('b','2097-12-18',[row(name,11)])
        upload('c','2097-12-21',[row(name,22)])
        upload('d','2097-12-20',[row(name,11)])
        upload('outside','2097-11-30',[row(name,11)])
        p_cancel=upload('cancel','2097-12-19',[row(name,11)])
        client.post(p_cancel+'/process',data={'csrf':TOKEN,'confirm':'yes','mode':'cancel'})
        with engine.begin() as c:
            manual=c.execute(select(records.c.id).where(records.c.material_id==mid,records.c.day==date(2097,12,20))).scalar_one()
            correct_record_quantity(c,manual,'12')
            save_rule(c,name,mid,'kg',1,True,True)
        def state():
            with engine.connect() as c:
                return {r['id']:dict(r) for r in c.execute(select(records)).mappings()}
        before=state()
        p=dict(csrf=TOKEN,mid=mid,start='2097-12-01',end='2097-12-22',old='11',new='1',source_unit='kg')
        assert '수량 일괄 수정' in client.get('/records',params={'mid':mid}).text
        assert '매입수량 일괄 수정' in client.get('/records/bulk',params={'mid':mid}).text
        def preview():
            s=BeautifulSoup(client.post('/records/bulk/preview',data=p).text,'html.parser')
            stamp=s.select_one('input[name=stamp]')['value']
            ids=[int(x['value']) for x in s.select('input[name=record_ids]')]
            assert len(ids)==3
            assert '기존 직접 수정 1건' in s.text and '원본단위 다름 1건' in s.text
            assert '기존 환산수량 다름 1건' in s.text
            assert '원본 전표 미연결 또는 상태 확인 필요 1건' in s.text
            assert '484 → 44 kg' in s.text
            return stamp,ids
        stamp,ids=preview()
        assert state()==before
        data=dict(p,stamp=stamp,record_ids=ids,confirm='yes')
        assert '일괄 수정 결과를 확인' in client.post('/records/bulk/apply',data=dict(data,confirm='')).text
        assert '미리보기에서 수정할 기록' in client.post('/records/bulk/apply',data=dict(data,record_ids=ids+[manual])).text
        assert state()==before
        # A stale preview must never silently change a newly corrected row.
        client.post(f'/records/{ids[0]}/quantity',data={'csrf':TOKEN,'actual_quantity':'13'})
        assert '미리보기 이후 기록이 변경' in client.post('/records/bulk/apply',data=data).text
        client.post(f'/records/{ids[0]}/quantity',data={'csrf':TOKEN,'mode':'restore'})
        stamp,ids=preview()
        data=dict(p,stamp=stamp,record_ids=ids,confirm='yes')
        resp=client.post('/records/bulk/apply',data=data)
        assert resp.url.path=='/records/bulk' and '일괄 수정을 완료' in resp.text
        batch_id=int(resp.url.params['done'])
        after=state()
        for k,r in before.items():
            if k in ids:
                assert after[k]['quantity']==r['quantity']/11
                assert after[k]['amount']==r['amount']
                assert {x:v for x,v in r.items() if x!='quantity'}=={x:v for x,v in after[k].items() if x!='quantity'}
            else:assert after[k]==r
        assert sum(after[i]['quantity'] for i in ids)==44
        assert sum(after[i]['amount'] for i in ids)==528000
        assert '미리보기 이후 기록이 변경' in client.post('/records/bulk/apply',data=data).text
        s=BeautifulSoup(client.get('/prices',params=dict(mid=mid,start='2097-12-21',end='2097-12-21')).text,'html.parser')
        assert '12,000' in s.select_one('.price-set').text and '22kg' in s.select_one('.price-set').text
        x=load_workbook(io.BytesIO(client.get('/export.xlsx',params=dict(mid=mid,start='2097-12-21',end='2097-12-21')).content)).active
        assert (x['E2'].value,x['F2'].value,x['H2'].value)==(22,264000,12000)
        with engine.connect() as c:
            for i in ids:
                l=c.execute(select(lines).where(lines.c.id==after[i]['line_id'])).mappings().one()
                assert l['quantity']==after[i]['quantity'] and l['converted_quantity']==before[i]['quantity'] and l['applied_multiplier']==11
            assert c.execute(select(rules.c.multiplier).where(rules.c.original==name)).scalar_one()==1
        restore_url=f'/records/bulk/{batch_id}/restore'
        assert '확인 체크' in client.post(restore_url,data={'csrf':TOKEN}).text
        # A later manual modification blocks batch undo, preserving both edits.
        client.post(f'/records/{ids[0]}/quantity',data={'csrf':TOKEN,'actual_quantity':'14'})
        assert '일괄 수정 이후 변경' in client.post(restore_url,data={'csrf':TOKEN,'confirm':'yes'}).text
        client.post(f'/records/{ids[0]}/quantity',data={'csrf':TOKEN,'actual_quantity':'11'})
        resp=client.post(restore_url,data={'csrf':TOKEN,'confirm':'yes'})
        assert '3건을 기존 수량으로 복원' in resp.text and '복원 완료' in resp.text
        assert state()==before
        assert '이미 일괄 복원' in client.post(restore_url,data={'csrf':TOKEN,'confirm':'yes'}).text
        # Select only one row and verify all other rows remain unchanged.
        stamp,ids=preview()
        resp=client.post('/records/bulk/apply',data=dict(p,stamp=stamp,record_ids=ids[1:2],confirm='yes'))
        assert resp.url.path=='/records/bulk'
        subset=state()
        assert subset[ids[1]]['quantity']==11
        assert all(subset[k]==r for k,r in before.items() if k!=ids[1])

def test_v205_all_period_and_repeat_safety():
    from bs4 import BeautifulSoup
    with TestClient(app) as client:
        client.auth=('admin','test-password-1234')
        name='전체기간검증 원본'
        with engine.begin() as c:
            mid=add_material(c,'전체기간검증','kg')
            other=add_material(c,'전체기간검증 다른상품','kg')
            save_rule(c,name,mid,'kg',11,True)
            save_rule(c,'전체기간 다른원본',other,'kg',11,True)
        for idx,d in enumerate(['1980-01-01','2026-12-21','2096-12-21']):
            rows=[dict(row_type='goods',name=n,quantity=11,unit='KG',unit_price=12000,sum_amount=132000) for n in (name,'전체기간 다른원본')]
            path=client.post('/upload',data={'csrf':TOKEN},files={'html':('a.html',make_html(f'ALL205-{idx}',d,rows))}).url.path
            assert path.startswith('/slips/')
            client.post(path+'/process',data={'csrf':TOKEN,'confirm':'yes'})
        def state():
            with engine.connect() as c:
                return {r['id']:(r['material_id'],r['quantity'],r['amount']) for r in c.execute(select(records).where(records.c.material_id.in_([mid,other]))).mappings()}
        before=state()
        p=dict(csrf=TOKEN,mid=mid,old='11',new='1',source_unit='KG')
        assert '조회 시작일·종료일을 선택' in client.post('/records/bulk/preview',data=p).text
        assert '조회 기간을 확인' in client.post('/records/bulk/preview',data=dict(p,period='oops')).text
        p['period']='all'
        def preview():
            return BeautifulSoup(client.post('/records/bulk/preview',data=p).text,'html.parser')
        s=preview()
        assert s.select_one('input[name=period][value=all]').has_attr('checked')
        assert s.select_one('#bulk-start').has_attr('disabled')
        ids=[int(x['value']) for x in s.select('input[name=record_ids]')]
        assert len(ids)==3
        assert '1980-01-01' in s.text and '2096-12-21' in s.text
        stamp=s.select_one('input[name=stamp]')['value']
        assert s.select_one('#bulk-apply input[name=period]')['value']=='all'
        data=dict(p,stamp=stamp,selection='all',confirm='yes')
        # The scope is signed along with the records; changing it needs a fresh preview.
        assert '미리보기 이후 기록이 변경' in client.post('/records/bulk/apply',data=dict(data,period='range',start='1980-01-01',end='2096-12-21')).text
        res=client.post('/records/bulk/apply',data=data)
        assert res.url.path=='/records/bulk' and res.url.params['period']=='all'
        batch_id=res.url.params['done']
        after=state()
        for k,(i,q,a) in before.items():
            assert after[k]==(i,q/11 if k in ids else q,a)
        assert '미리보기 이후 기록이 변경' in client.post('/records/bulk/apply',data=data).text
        # Re-running the same criteria creates no candidates, even with a new preview.
        s=preview()
        assert not s.select('input[name=record_ids]')
        assert '기존 직접 수정 3건' in s.text and '조건에 맞는 수정 가능 기록이 없습니다' in s.text
        assert state()==after
        assert '3건을 기존 수량으로 복원' in client.post(f'/records/bulk/{batch_id}/restore',data={'csrf':TOKEN,'confirm':'yes'}).text
        assert state()==before
        assert len(preview().select('input[name=record_ids]'))==3


def test_bonus_exclusion_and_existing_zero_record():
    with TestClient(app) as client:
        client.auth=('admin','test-password-1234')
        def row(n,a):
            return dict(row_type='goods',name=n,quantity=3,unit='EA',sum_amount=a)
        data=make_html('COMP-206','2051-10-01',[row('유상206',6000),row('보상206',0),row('공란206',0)])
        data=data.replace(b'&quot;sum_amount&quot;: 0}',b'&quot;sum_amount&quot;: &quot; &quot;}',1)
        with engine.begin() as c:
            mid=add_material(c,'유상206','kg')
            save_rule(c,'유상206',mid,'EA',2,True)
            save_rule(c,'보상206',mid,'EA',2,True)
            sid,_=stage(c,data)
            process(c,sid)
            ids=c.execute(select(lines.c.id).where(lines.c.slip_id==sid,lines.c.status=='보상제외')).scalars().all()
            assert len(ids)==2
            assert c.execute(select(records.c.quantity).where(records.c.material_id==mid)).scalar_one()==6
            c.execute(insert(records).values(day=date(2051,10,1),material_id=mid,quantity=30,amount=0,original_name='예전보상206',line_id=ids[0]))
        assert '보상 품목 2건' in client.get(f'/slips/{sid}').text
        assert '공란206' not in client.get('/pending').text
        result=client.get('/api/v1/daily-prices',params=dict(start='2051-10-01',end='2051-10-01',mid=mid)).json()
        assert len(result)==1 and Decimal(result[0]['quantity'])==6 and Decimal(result[0]['unit_price'])==1000
        client.post(f'/slips/{sid}/line/{ids[1]}',data=dict(csrf=TOKEN,material_id=mid,multiplier=2,confirm='yes',scope='once'))
        with engine.connect() as c:
            assert not c.execute(select(records.c.id).where(records.c.line_id==ids[1])).first()


def test_pending_once_factor_and_duplicate():
    from bs4 import BeautifulSoup
    with TestClient(app) as client:
        client.auth=('admin','test-password-1234')
        original='검증206적양파(15K)'
        with engine.begin() as c:
            mid=add_material(c,'검증206적양파','kg')
            save_rule(c,original,mid,'EA',15,True)
            sid,_=stage(c,make_html('ONCE-206','2051-10-02',[dict(row_type='goods',name=original,quantity=3,unit='BOX',sum_amount=66000)]))
            # Simulate a previously held pre-upgrade mismatch, still eligible for a one-off factor.
            c.execute(update(lines).where(lines.c.slip_id==sid).values(status='단위 불일치',material_id=mid))
            line=c.execute(select(lines).where(lines.c.slip_id==sid)).mappings().one()
            assert line['status']=='단위 불일치' and line['applied_multiplier'] is None
        for url in ['/pending',f'/slips/{sid}']:
            page=BeautifulSoup(client.get(url).text,'html.parser')
            btn=page.select_one(f'button[data-original="{original}"]')
            assert btn['data-factor']=='15' and btn['data-rule-unit']=='EA'
            assert page.select_one('#line [value=once][checked]')
        payload=dict(csrf=TOKEN,material_id=mid,multiplier=15,confirm='yes',scope='once',origin_page='pending')
        path=f"/slips/{sid}/line/{line['id']}"
        assert client.post(path,data=payload,follow_redirects=False).headers['location']=='/pending#pending-lines'
        client.post(path,data=payload)
        with engine.connect() as c:
            assert c.execute(select(records.c.quantity,records.c.amount).where(records.c.line_id==line['id'])).one()==(45,66000)
            assert c.execute(select(rules.c.unit,rules.c.multiplier).where(rules.c.material_id==mid)).one()==('EA',15)

def test_posted_unit_review_lifecycle():
    from bs4 import BeautifulSoup
    with TestClient(app) as client:
        client.auth=('admin','test-password-1234')
        with engine.begin() as c:
            mid=add_material(c,'검토용레몬','개')
            save_rule(c,'검토용레몬',mid,'BOX',140,True)
        def upload(n):
            data=make_html(n,'2051-11-01',[dict(row_type='goods',name='검토용레몬',quantity=2,unit='EA',sum_amount=140000)])
            return client.post('/upload',data={'csrf':TOKEN},files={'html':('a.html',data)}).url.path
        def post(path,mode='pending'):
            return client.post(path+'/process',data=dict(csrf=TOKEN,confirm='yes',mode=mode))
        def listing():
            return BeautifulSoup(client.get('/pending').text,'html.parser').select_one('#unit-review')
        def stamps():
            return [tr.select_one('[name=stamp]')['value'] for tr in listing().select('tbody tr') if '검토용레몬' in tr.text]
        def check(items,action,**kw):
            return client.post('/pending/unit-review',data=dict(stamp=items,action=action,csrf=TOKEN,**kw),follow_redirects=False)
        a=upload('REVIEW-A')
        assert 'REVIEW-A' not in client.get('/pending').text
        assert '등록 대기' in client.get('/slips').text
        post(a);post(a)
        assert '280 개' in listing().get_text()
        ids=stamps();assert len(ids)==1
        assert check(ids,'correct',quantity='240').status_code==303
        assert check(ids,'correct',quantity='1').status_code!=303
        with engine.connect() as c:
            assert c.execute(select(records.c.quantity,records.c.amount).where(records.c.material_id==mid)).one()==(240,140000)
            assert c.execute(select(rules.c.multiplier).where(rules.c.material_id==mid)).scalar_one()==140
        b=upload('REVIEW-B');post(b)
        old=stamps();post(b,'cancel');assert not stamps()
        post(upload('REVIEW-B'));assert check(old,'accept').status_code!=303
        post(upload('REVIEW-C'))
        ids=stamps();assert len(ids)==2
        assert check(ids,'all').status_code!=303
        assert check(ids,'all',all_ack='yes').status_code==303
        assert not stamps()
        post(upload('REVIEW-D'))
        from unittest.mock import patch
        with patch('app.main.closed_dates',return_value={'2051-11-01'}):
            assert listing().select_one('[name=closed_ack]')
            assert check(stamps(),'correct',quantity='26').status_code!=303
            assert check(stamps(),'correct',quantity='26',closed_ack='yes').status_code==303
        post(upload('REVIEW-E'))
        assert check(stamps(),'accept').status_code==303
        assert not stamps()
