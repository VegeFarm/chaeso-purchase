"""Offline workflow with both apps side by side. Only throwaway databases."""
import json
import html
import os
import secrets
import socket
import sys
import tempfile
import uuid
from decimal import Decimal as D
from pathlib import Path
from fastapi.testclient import TestClient

def run():
    root=Path(__file__).resolve().parents[1]
    sys.path.insert(0,str(root))
    sys.path.insert(1,str(root.parent/'stock'))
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
        from app.domain import engine, add_material, save_rule, select, records, stage, process
        from test_shared_rules import order_functions, frame, shared_rules, farm_bridge
        src=root.parent/'stock'
        stock_app=order_functions(src/'app.py')
        rules=(src/'initial_unit_rules.txt').read_text()
        auth=('demo',password)
        with TestClient(app) as client:
            headers={'Authorization':'Bearer '+token,'X-Farm':'1','X-Unit-Rules':'2'}
            def api(path):
                r=client.get('/api/'+path,headers=headers)
                assert r.is_success,r.text
                return r.json()
            def post(path,**p):
                r=client.post(path,data={'csrf':TOKEN,**p},auth=auth,follow_redirects=False)
                assert r.status_code==303,(r.status_code,r.text[-260:])
            def change(mid,op):
                d=inv.master_state()
                post('/inventory/products',version=d['version'],work_date=d['date'],material_id=mid,action=op)
            with engine.begin() as c:
                mid=add_material(c,'레몬','BOX')
                save_rule(c,'레몬',mid,'BOX',1,True)
            def set_unit(target):
                with engine.connect() as c:before=common.configs(c).get(str(mid))
                rule=dict(unit=target,grams=None,sales={},links=[{'from':'박스','amount':150,'to':'개'}])
                post('/rules',original='레몬',material_id=mid,source_unit='BOX',multiplier='1',use='사용',replace='yes',
                     shared_json=json.dumps(rule),shared_before=json.dumps(before))
                assert api('unit-rules')['rules']==[dict(rule,name='레몬')]
            def submit_order():
                snapshot=shared_rules.parse(api('unit-rules'))
                stock_app['st'].session_state.update(product_total_normal_summary=frame(('레몬','1개',20)),market_summary=frame(('레몬','1개',10)))
                out,err=stock_app['combined_order_summary'](rules,True,shared=snapshot)
                assert not err,err
                d=api('stock')
                rows=farm_bridge.build_lines(out.attrs['unit_total_details'])
                data=dict(date=d['date'],version=d['version'],rulesVersion=snapshot.version,w=0,add=False,
                          source=secrets.token_hex(32),requestId=uuid.uuid4().hex,lines=rows)
                response=client.post('/api/register',json=data,headers=headers)
                assert response.status_code==200,response.text
                assert client.post('/api/register',json=data,headers=headers).json()['duplicate']
                return rows
            set_unit('박스')
            assert client.get('/api/unit-rules',headers={'Authorization':'Bearer '+token}).status_code==409
            change(mid,'enable')
            change(0,'start')
            day=api('stock')['date']
            def receive(day,number,boxes):
                obj={'slip':{'trade_slip_de_no':number,'date':day},'goods':[dict(row_type='goods',name='레몬',unit='BOX',quantity=boxes,sum_amount=45000*boxes,unit_price=45000)],'amount':{'total':45000*boxes}}
                with engine.begin() as c:
                    sid,_=stage(c,('<input name="statement" value="'+html.escape(json.dumps(obj))+'">').encode())
                    process(c,sid)
            receive(day,'TEST1',2)
            assert D(submit_order()[0]['qty'])==D('.2')
            before=api('stock')['rows'][0]
            print('Box day:',before)
            assert (before['unit'],before['incoming'],before['remaining'])==('BOX',2,1.8)
            def prices():
                return client.get('/api/v1/daily-prices',params={'start':day,'end':day,'mid':mid},auth=auth).json()
            original=prices()
            assert D(original[0]['unit_price'])==45000 and original[0]['unit']=='BOX'
            set_unit('개')
            assert api('stock')['rows']==[before]
            d=inv.master_state()
            r=client.post('/inventory/products',data=dict(csrf=TOKEN,version=d['version'],work_date=d['date'],material_id=mid,action='applyUnit'),auth=auth)
            assert '당일' in r.text and api('stock')['rows']==[before]
            state=api('stock')
            r=client.post('/inventory/api/close',json=dict(requestId=uuid.uuid4().hex,date=day,version=state['version'],reviewed=True),auth=auth,headers={'X-Farm':'1'})
            assert r.is_success,r.text
            pending=client.get('/inventory/products',auth=auth).text
            assert '새 재고 기준 적용' in pending and '150 개' in pending
            change(mid,'applyUnit')
            now=api('stock')
            print('Converted:',now['rows'][0])
            assert now['rows'][0]['unit']=='개' and now['rows'][0]['opening']==270
            assert prices()==original
            a=client.get('/inventory/api/archive',params={'date':day},auth=auth).json()
            assert a['rows'][0]['remaining']==1.8 and a['rows'][0]['unit']=='BOX'
            # Exact reverse and replay before today's receipts.
            set_unit('박스')
            change(mid,'applyUnit')
            assert api('stock')['rows'][0]['opening']==1.8
            set_unit('개')
            change(mid,'applyUnit')
            assert api('stock')['rows'][0]['opening']==270
            receive(now['date'],'TEST2',2)
            assert D(submit_order()[0]['qty'])==30
            after=api('stock')['rows'][0]
            print('Piece day:',after)
            assert (after['incoming'],after['ordered'],after['remaining'])==(300,30,540)
            assert prices()==original
            with engine.connect() as c:
                assert [r.quantity for r in c.execute(select(records))]==[2,2]
            print('PASS BOX→개→BOX→개, identical 45000/BOX price, snapshots, blocking changes after transactions, duplicate protection.')
        engine.dispose()
if __name__=='__main__':run()
