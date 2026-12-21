"""Regression checks for explicit registration of unposted rows."""
import os
os.environ.update(LOCAL_TEST='1',DATABASE_URL=os.getenv('TEST_DATABASE_URL','sqlite:///:memory:'),APP_PASSWORD='test-password-1234')
from datetime import date
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, insert, select
import app.main as main
from app.domain import add_material,save_rule
from app.db import m,lines,slips,records,lock

def test_select_only_ready_lines(tmp_path,monkeypatch):
    engine=create_engine('sqlite:///'+str(tmp_path/'selection.db'))
    m.create_all(engine)
    with engine.begin() as c:
        c.execute(insert(lock).values(id=1))
        mid=add_material(c,'고수','단')
        save_rule(c,'고수',mid,'BOX',10,True)
        sid=c.execute(insert(slips).values(number='S1',day=date(2026,12,21),legacy=False,cancelled=False).returning(slips.c.id)).scalar_one()
        def row(status,unit='BOX'):
            return c.execute(insert(lines).values(slip_id=sid,original='고수',quantity=1,unit=unit,amount=30000,status=status).returning(lines.c.id)).scalar_one()
        a,b=row('미등록상품'),row('미등록상품')
        blocked=[row('대기'),row('미사용제외'),row('단위 불일치','kg')]
    monkeypatch.setattr(main,'engine',engine)
    with TestClient(main.app) as client:
        client.auth=('admin','test-password-1234')
        def post(ids):
            return client.post('/pending/selected',data={'csrf':main.TOKEN,'line_ids':ids,'confirm':'yes'})
        for other in blocked:
            assert '확인이 필요합니다' in post([a,other]).text
        with engine.connect() as c:
            assert not c.execute(select(records)).first()
        assert '선택한 품목 1건 등록 완료' in post([a,a]).text
        assert '확인이 필요합니다' in post([a,b]).text
        with engine.connect() as c:
            assert c.execute(select(records.c.line_id,records.c.quantity)).all()==[(a,10)]
