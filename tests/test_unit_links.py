"""Regression checks for the per-material conversion table. No live database."""
import os
os.environ.setdefault('LOCAL_TEST','1')
os.environ.setdefault('DATABASE_URL','sqlite:///:memory:')
from decimal import Decimal
from fractions import Fraction
from app import shared_units as sh
import pytest

def config(record, target, links=(), grams=None, sales=None):
    material = dict(unit=record, display_unit='', display_factor=None)
    return sh.clean_config(material, dict(unit=target, grams=grams, sales=sales or {},
        links=[dict(zip(('from','to','amount'), t)) for t in links]))

@pytest.mark.parametrize('qty,unit', [(150,'개'),(30,'개'),(12,'통'),(10,'단'),(9,'팩'),(18,'봉')])
def test_count_conversion_both_directions(qty,unit):
    links=[('박스',unit,qty)]
    for record in ('BOX',unit):
        for target in ('박스',unit):
            cfg=config(record,target,links)
            scale=sh.equivalents(cfg)
            assert scale['박스']/scale[unit]==qty
            assert scale[target]==1 and cfg['grams'] is None
            assert sh.base_grams('BOX',cfg) is None
            factor = 1/Fraction(str(cfg['divisor'])) if cfg['divisor'] else Fraction(str(cfg['factor']))
            assert factor==scale['박스' if record=='BOX' else record]
            assert cfg['box']==(1 if target=='박스' else qty)
            assert cfg==sh.clean_config(dict(unit=record,display_unit='',display_factor=None),cfg)

def test_count_and_weight_in_one_rule():
    links=[('박스','팩',9)]
    cfg=config('kg','팩',links,500)
    assert cfg['divisor']==.5 and cfg['box']==9
    assert sh.base_grams('BOX',cfg)==4500
    assert sh.base_grams('팩',cfg)==500
    cfg=config('kg','박스',links,None,{'팩':500})
    assert cfg['divisor']==4.5 and cfg['box']==1
    assert sh.base_grams('BOX',cfg)==4500
    assert sh.base_grams('팩',cfg)==500
    cfg=config('BOX','개',[('박스','팩',9),('팩','개',3)])
    assert cfg['factor']==27 and sh.equivalents(cfg)['팩']==3

def test_no_guessing_unexpected_invoice_units():
    cfg=config('BOX','개',[('박스','개',150)])
    for source in ['EA','KG','봉']:
        result=sh.resolve_purchase(None,dict(unit=source,quantity=1),dict(active=True,material_id=1,unit='BOX',multiplier=Decimal(1)),dict(name='레몬',unit='BOX'),known={'1':cfg})
        assert result['status']=='단위 불일치'

def test_weight_only_rules_do_not_gain_new_fields():
    for name,d in sh.defaults().items():
        x=config(d['unit'],d['unit'],grams=d['grams'],sales=d['sales'])
        assert x['divisor']==1 and set(x)=={'unit','grams','sales','divisor','box'},name
        assert {k:x[k] for k in d}==d
    assert config('500g','봉',grams=500,sales={'통':100})['divisor']==1
    assert config('100g','kg')['divisor']==10

@pytest.mark.parametrize('links',[
    [('박스','개',0)], [('박스','개',-1)], [('박스','개','NaN')], [('박스','개','0.0000001')],
    [('박스','개',True)], [('통','통',1)], [('박스','개',10),('개','박스',.1)],
    [('박스','개',2), ('봉','팩',2)], [('박스','개',2), ('개','통',5), ('박스','통',9)],
    [('박스','kg',5)], [('박스','미상',9)]])
def test_invalid_count_rules_rejected(links):
    with pytest.raises(ValueError):
        config('BOX','개',links)

def test_missing_record_link_and_contradictory_weights():
    with pytest.raises(ValueError):config('kg','개',[('박스','개',30)])
    with pytest.raises(ValueError):config('BOX','박스',[('박스','팩',9)],4000,{'팩':500})
    with pytest.raises(ValueError):config('BOX','개',[])

def test_box_purchase_sync_and_supplier_exceptions(monkeypatch):
    from sqlalchemy import create_engine
    from app.db import m
    from app.domain import add_material, save_rule, resolve_rule
    monkeypatch.setattr(sh, 'ENABLED', True)
    engine = create_engine('sqlite://')
    m.create_all(engine)
    with engine.begin() as c:
        mid = add_material(c, '삼색파프리카', '봉', 'BOX', 13)
        cfg = config('봉','봉',[('박스','봉',13)])
        sh.write_config(c, {'id':mid}, cfg)
        factor = sh.purchase_multiplier(c,mid,'BOX','1','')
        assert factor == sh.purchase_multiplier(c,mid,'박스','13','auto') == 13
        save_rule(c, '삼색파프리카', mid, 'BOX', factor, True)
        rule = c.execute(sh.select(sh.rules)).mappings().one()
        for boxes, bags in [(1,13), (5,65), (10,130)]:
            result = resolve_rule(dict(quantity=boxes, unit='BOX'),rule,'삼색파프리카')
            assert result['converted_quantity'] == bags
            assert result['converted_quantity'] / Decimal(str(cfg['divisor'])) == bags
        for n in (1,8):
            assert sh.purchase_multiplier(c,mid,'BOX',n,'manual') == n
        assert sh.purchase_multiplier(c,mid,'EA',1,'') == 1
        with pytest.raises(ValueError,match='변경'):
            sh.purchase_multiplier(c,mid,'BOX',14,'auto')
        # A box already recorded as BOX is converted only by the stock equation.
        other = add_material(c, '박스기록', 'BOX')
        sh.write_config(c, {'id':other}, config('BOX','봉',[('박스','봉',13)]))
        assert sh.purchase_multiplier(c,other,'BOX',1,'') == 1
    engine.dispose()
