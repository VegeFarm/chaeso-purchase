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
def book():
    w=Workbook();s=w.active;s.title='매입기록';s.append(['매입일','상품명','매입량','매입총액','단가','월']);s.append(['2026-07-01','래디시',15,10000,34516.12903225807,'7월']);s.append(['2026-07-02','래디시',3,3000,1000,'7월']);s=w.create_sheet('품목환산표');s.append(['원본품명','변환품명','단위','1개당 환산수량','사용여부']);s.append(['적환(레디쉬)','래디시','BOX',2,'사용']);s=w.create_sheet('전표관리');s.append(['전표번호','매입일','처리상태']);s.append(['legacy001','2026-07-01','처리완료']);b=io.BytesIO();w.save(b);return b.getvalue()
def test_full():
    with TestClient(app) as client:
        assert client.get('/').status_code==401
        assert client.get('/health').json()=={'ok':True}
        client.auth=('admin','test-password-1234')
        for path in ['/','/materials','/rules','/upload','/slips','/pending','/records','/prices','/import','/backup']:
            r=client.get(path);assert r.status_code==200,(path,r.text)
        form={'csrf':TOKEN,'source':'2026','mapping':'래디시=래디쉬','rules_on':'yes','mode':'preview'}
        r=client.post('/import',data=form,files={'xlsx':('a.xlsx',book())});assert '시험 이전 결과' in r.text,r.text
        with engine.connect() as c:assert c.execute(select(func.count()).select_from(records)).scalar()==0
        form.update(mode='apply',confirm='yes');r=client.post('/import',data=form,files={'xlsx':('a.xlsx',book())});assert '실제 이전 결과' in r.text,r.text
        r=client.post('/import',data=form,files={'xlsx':('a.xlsx',book())});assert 'already' in r.text,r.text
        with engine.connect() as c:
            assert c.execute(select(func.count()).select_from(records)).scalar()==2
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
        for path in ['/','/materials','/rules','/slips','/pending','/records','/prices','/import','/backup','/api/v1/materials','/api/v1/daily-prices?start=2026-01-01&end=2027-12-31','/export.xlsx','/backup.json']:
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



def test_price_precision():
    import pytest
    assert historical_price('34516.12903225807') == Decimal('34516.12903226')
    assert historical_price('1.123456785') == Decimal('1.12345679')
    assert historical_price('₩1,234.56789') == Decimal('1234.56789000')
    for bad in ('NaN','Infinity','1e19','oops'):
        with pytest.raises(ValueError):historical_price(bad)
    with pytest.raises(ValueError):number('1.123456789')
