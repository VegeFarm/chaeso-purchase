"""Offline FastAPI + Node integration test. Run separately from buy via python tests/check_integration.py."""
import os, sys, tempfile, socket, secrets, uuid, html, json
from pathlib import Path
from decimal import Decimal
from unittest.mock import patch
from bs4 import BeautifulSoup
from fastapi.testclient import TestClient

def run():
    root=Path(__file__).resolve().parents[1]
    sys.path.insert(0,str(root))
    os.chdir(root)
    with tempfile.TemporaryDirectory() as work:
        with socket.socket() as sock:
            sock.bind(('127.0.0.1',0))
            port=str(sock.getsockname()[1])
        password=secrets.token_hex(20)
        token=secrets.token_hex(32)
        os.environ.update(LOCAL_TEST='1',DATABASE_URL='sqlite:///'+work+'/buy.sqlite',APP_PASSWORD=password,
                          APP_USERNAME='demo',INVENTORY_ENABLED='1',INVENTORY_AUTO_CLOSE='0',
                          INVENTORY_SHEET_ENABLED='0',SHARED_RULES_ENABLED='1',
                          INVENTORY_INTERNAL_PORT=port,STOCK_API_TOKEN=token)
        from app.main import app, TOKEN, inv, common
        from app.domain import engine, add_material, save_rule, select, records, lines, stage, process, correct_record_quantity, rules
        with TestClient(app) as client:
            api={'Authorization':'Bearer '+token,'X-Farm':'1'}
            def stock():return client.get('/api/stock',headers=api).json()
            def get_rules():return client.get('/api/unit-rules',headers=api).json()
            def post(path,**p):
                r=client.post(path,data={'csrf':TOKEN,**p},auth=('demo',password),follow_redirects=False)
                assert r.status_code==303,(r.status_code,BeautifulSoup(r.text,'html.parser').get_text()[-350:])
            def change(mid,op):
                d=inv.master_state()
                post('/inventory/products',version=d['version'],work_date=d['date'],material_id=mid,action=op)
            assert client.get('/api/unit-rules').status_code==401 and not get_rules()['enabled']
            assert client.get('/rules/transfer').status_code==401
            m={}
            with engine.begin() as c:
                for n,base,k in [('고수','단',10),('통로메인','BOX',1),('방울토마토','kg',4.5),('케일','BOX',1),('양송이','kg',2),('아보카도','개',30),('뉴그린','',1),('청피망','500g',18)]:
                    mid=add_material(c,n,base,'BOX' if base and base!='BOX' else '',str(k) if base and base!='BOX' else '')
                    save_rule(c,n,mid,'BOX',k,n!='뉴그린')
                    m[n]=mid
                save_rule(c,'고수(단)',m['고수'],'',1,True)
            # A new inventory product requires an explicit stock unit.
            auth=('demo',password)
            pending=client.get('/inventory/products',auth=auth).text
            assert '방울토마토 재고 기준 설정' in pending
            current=inv.master_state()
            rejected=client.post('/inventory/products',auth=auth,data=dict(csrf=TOKEN,
                version=current['version'],work_date=current['date'],material_id=m['방울토마토'],action='enable'))
            assert '먼저 설정' in rejected.text and not any(x.get('id')==m['방울토마토'] for x in inv.master_state()['setup'])
            # Reproduce a material already enabled before shared rules existed.
            from app.db import shared_units
            with engine.begin() as c:
                common.save(c,m['방울토마토'],json.dumps(dict(unit='kg',grams=1000,sales={})), 'null')
            change(m['방울토마토'],'enable')
            with engine.begin() as c:
                c.execute(shared_units.delete().where(shared_units.c.material_id==m['방울토마토']))
            assert inv.master_state()['setup'][-1]['unit']=='kg'
            transfer=client.get('/rules/transfer',auth=('demo',password))
            data=BeautifulSoup(transfer.text,'html.parser')
            assert '4.5 kg → 9팩' in data.get_text() and '2 kg → 4팩' in data.get_text()
            with patch.object(common,'aliases_in_use',return_value={m['고수']:'케일'}):
                with engine.connect() as c:
                    assert next(r for r in common.candidates(c) if r['name']=='케일')['reason']=='stock 이름 확인 필요'
            picked=[int(x['value']) for x in data.select('input[name=chosen]')]
            assert set(picked)=={m[n] for n in ['고수','통로메인','방울토마토','양송이','케일','청피망']},picked
            info={'chosen':picked,'fingerprint':data.select_one('[name=fingerprint]')['value']}
            post('/rules/transfer',**info)
            with patch.object(common,'aliases_in_use',return_value={m['뉴그린']:'케일'}):
                assert client.get('/api/unit-rules',headers=api).status_code==409
            assert '설정이 변경' in client.post('/rules/transfer',data={'csrf':TOKEN,**info},auth=('demo',password)).text
            assert '새 재고 기준 적용' in client.get('/inventory/products',auth=('demo',password)).text
            change(m['방울토마토'],'applyUnit')
            post('/rules',original='아보카도',material_id=m['아보카도'],source_unit='BOX',multiplier='30',use='사용',replace='yes',
                 shared_json=json.dumps(dict(unit='개',grams=None,sales={})),shared_before='null')
            for n in ['통로메인','고수','아보카도','케일','양송이','청피망']:change(m[n],'enable')
            change(0,'start')
            assert len(get_rules()['rules'])==7 and stock()['active']
            assert not client.get('/api/unit-rules',headers={'Authorization':'Bearer invalid'}).is_success
            items=[('고수','BOX',1,30000),('통로메인','BOX',2,24000),('방울토마토','BOX',1,27000),
                   ('케일','KG',4,20000),('케일','G',500,2500),('케일','EA',1,10000),('아보카도','BOX',1,45000),('양송이','BOX',1,12000),('청피망','BOX',1,35000)]
            obj={'slip':{'trade_slip_de_no':'CF-TEST','date':stock()['date']},'goods':[dict(row_type='goods',name=n,unit=u,quantity=q,sum_amount=a,unit_price=a/q) for n,u,q,a in items],'amount':{'total':sum(a for n,u,q,a in items)}}
            with engine.begin() as c:
                sid,_=stage(c,('<input name="statement" value="'+html.escape(json.dumps(obj))+'">').encode())
            assert 'CF-TEST' not in client.get('/pending',auth=auth).text
            post(f'/slips/{sid}/process',confirm='yes')
            with engine.begin() as c:
                lid=c.execute(select(lines.c.id).where(lines.c.review_key.is_not(None))).scalar_one()
                rid=c.execute(select(records.c.id).where(records.c.material_id==m['고수'])).scalar_one()
                correct_record_quantity(c,rid,'5')
                process(c,sid)
            assert not inv.request('/api/state').json()['blockers']
            assert next(x for x in stock()['rows'] if x['name']=='케일')['incoming']==3.25
            review=BeautifulSoup(client.get('/pending',auth=auth).text,'html.parser').select_one('#unit-review')
            stamp=review.select_one('input[name=stamp]')['value']
            post('/pending/unit-review',stamp=stamp,action='correct',quantity='2')
            assert next(x for x in stock()['rows'] if x['name']=='케일')['incoming']==4.25
            with engine.begin() as c:
                posted=c.execute(select(records).where(records.c.line_id==lid)).mappings().one()
                assert posted['amount']==10000
                correct_record_quantity(c,posted['id'],'1')
            with engine.begin() as c:
                assert c.execute(select(rules.c.unit).where(rules.c.original=='케일')).scalar_one()=='BOX'
                assert c.execute(select(rules.c.multiplier).where(rules.c.original=='고수')).scalar_one()==10
                assert c.execute(select(records.c.quantity).where(records.c.id==rid)).scalar_one()==5
            d=stock()
            got={r['name']:r['incoming'] for r in d['rows']}
            assert got=={'통로메인':2,'고수':5,'방울토마토':9,'케일':3.25,'양송이':4,'아보카도':30,'청피망':18},got
            print('INCOMING',got)
            shipment=[{'name':'통로메인','qty':'1.3','unit':'박스'},{'name':'방울토마토','qty':'6','unit':'팩'}]
            p=dict(source='a'*64,requestId=uuid.uuid4().hex,lines=shipment,date=d['date'],w=0,add=False,version=d['version'])
            def reg(body):return client.post('/api/register',json=body,headers=api)
            assert reg(p).status_code==409
            assert reg(dict(p,rulesVersion='wrong')).status_code==409
            p['rulesVersion']=get_rules()['version']
            result=reg(p)
            assert result.status_code==200,result.text
            assert reg(p).json()['duplicate']
            current={r['name']:r for r in stock()['rows']}
            assert current['방울토마토']['remaining']==3 and current['통로메인']['waves'][0]==1.3,current
            print('ORDER',current['방울토마토'],current['통로메인'])
            with engine.connect() as c:before=common.configs(c)[str(m['통로메인'])]
            edit=dict(original='통로메인',material_id=m['통로메인'],source_unit='BOX',multiplier='1',use='사용',replace='yes',
                      shared_json=json.dumps(dict(unit='박스',grams=2000,sales={'통':250})),shared_before=json.dumps(before))
            post('/rules',**edit)
            assert get_rules()['version']!=p['rulesVersion']
            assert reg(p).json()['duplicate']
            assert reg(dict(p,requestId=uuid.uuid4().hex,version=stock()['version'])).status_code==409
            edit['multiplier']='9'
            assert '다른 화면' in client.post('/rules',data=dict(csrf=TOKEN,**edit),auth=('demo',password)).text
            with engine.connect() as c:
                assert c.execute(select(rules.c.multiplier).where(rules.c.original=='통로메인')).scalar_one()==1
            assert len(client.get('/backup.json',auth=('demo',password)).json()['data']['purchase_shared_units'])==7
            print('OK: authentication, selective import, manual correction, mismatch handling, rollback, version and duplicate checks')
        engine.dispose()
if __name__=='__main__':run()
