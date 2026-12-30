import os
from sqlalchemy import create_engine, MetaData, Table, Column, Integer, String, Text, Numeric, Date, DateTime, Boolean, ForeignKey, UniqueConstraint, Index, func, insert, select, update, event, inspect, text
from sqlalchemy.pool import StaticPool

url=os.getenv('DATABASE_URL','')
if not url:
    if os.getenv('LOCAL_TEST')!='1': raise RuntimeError('DATABASE_URL 설정 필요 (로컬 시험만 LOCAL_TEST=1 허용)')
    url='sqlite:///local.sqlite'
if url.startswith(('postgres://','postgresql://')):
    url='postgresql+psycopg://'+url.split('://',1)[1]
if not url.startswith('postgresql+psycopg://') and not (os.getenv('LOCAL_TEST')=='1' and url.startswith('sqlite:')):
    raise RuntimeError('운영에는 PostgreSQL 필요')
engine=create_engine(url,pool_pre_ping=True,**({'connect_args':{'check_same_thread':False}, **({'poolclass':StaticPool} if ':memory:' in url else {})} if url.startswith('sqlite:') else {'pool_size':3,'max_overflow':2,'pool_recycle':300}))
if url.startswith('sqlite:'):
    @event.listens_for(engine,'connect')
    def fk(dbapi, _): dbapi.execute('PRAGMA foreign_keys=ON')
m=MetaData()
def table(name,*cols):return Table('purchase_'+name,m,*cols)
def pk():return Column('id',Integer,primary_key=True)
def ts():return Column('created_at',DateTime(timezone=True),server_default=func.now(),nullable=False)
num=Numeric(28,8)
lock=table('write_lock',Column('id',Integer,primary_key=True))
materials=table('materials',pk(),Column('name',String(200),nullable=False),Column('name_key',String(200),nullable=False,unique=True),Column('unit',String(50),nullable=False,default=''),Column('cost_unit',String(50)),Column('cost_factor',num),Column('display_unit',String(50)),Column('display_factor',num),ts())
aliases=table('aliases',Column('name_key',String(200),primary_key=True),Column('name',String(200),nullable=False),Column('material_id',ForeignKey(materials.c.id),nullable=False))
rules=table('rules',pk(),Column('original',String(200),nullable=False),Column('name_key',String(200),nullable=False,unique=True),Column('material_id',ForeignKey(materials.c.id),nullable=False),Column('unit',String(50),nullable=False),Column('multiplier',num,nullable=False),Column('active',Boolean,nullable=False),ts())
slips=table('slips',pk(),Column('number',String(200),nullable=False,unique=True),Column('day',Date,nullable=False,index=True),Column('total',num),Column('expense_linked',Boolean),Column('expense_balance',num),Column('raw_json',Text),Column('legacy',Boolean,nullable=False,default=False),Column('legacy_status',String(100)),Column('cancelled',Boolean,nullable=False,default=False),ts())
lines=table('lines',pk(),Column('slip_id',ForeignKey(slips.c.id),nullable=False,index=True),Column('original',String(200),nullable=False),Column('unit',String(50),nullable=False),Column('quantity',num,nullable=False),Column('amount',num,nullable=False),Column('original_unit_price',num),Column('material_id',ForeignKey(materials.c.id)),Column('converted_quantity',num),Column('applied_multiplier',num),Column('status',String(50),nullable=False),Column('applied_name',String(200)),Column('manual_quantity',num),Column('review_unit',String(50)),Column('review_key',String(32)),ts())
records=table('records',pk(),Column('day',Date,nullable=False,index=True),Column('material_id',ForeignKey(materials.c.id),nullable=False,index=True),Column('original_name',String(200),nullable=False),Column('quantity',num,nullable=False),Column('amount',num,nullable=False),Column('original_price',num),Column('line_id',ForeignKey(lines.c.id),unique=True),Column('source_key',String(250),unique=True),ts())
batches=table('imports',Column('source',String(100),primary_key=True),Column('digest',String(64),nullable=False),Column('summary',Text,nullable=False),ts())
audit=table('audit',pk(),Column('action',String(100),nullable=False),Column('detail',Text,nullable=False),ts())
Index('purchase_records_material_day',records.c.material_id,records.c.day)
def init():
    with engine.begin() as c:
        # Additive migration: preserve all existing quantities, IDs and amounts.
        if c.dialect.name == 'postgresql':
            c.execute(text('SELECT pg_advisory_xact_lock(73041814)'))
        m.create_all(c)
        # NULL is intentionally retained for every pre-deployment slip.
        fields={x['name'] for x in inspect(c).get_columns(slips.name)}
        for col,typ in [('expense_linked','BOOLEAN'),('expense_balance','NUMERIC(28,8)')]:
            if col not in fields:
                c.execute(text(f'ALTER TABLE purchase_slips ADD COLUMN {col} {typ}'))
        existing={x['name'] for x in inspect(c).get_columns(materials.name)}
        for col,typ in [('cost_unit','VARCHAR(50)'),('cost_factor','NUMERIC(28,8)'),('display_unit','VARCHAR(50)'),('display_factor','NUMERIC(28,8)')]:
            if col not in existing:
                c.execute(text(f'ALTER TABLE purchase_materials ADD COLUMN {col} {typ}'))
        if 'manual_quantity' not in {x['name'] for x in inspect(c).get_columns(lines.name)}:
            c.execute(text('ALTER TABLE purchase_lines ADD COLUMN manual_quantity NUMERIC(28,8)'))
        existing_lines={x['name'] for x in inspect(c).get_columns(lines.name)}
        for col,size in [('review_unit',50),('review_key',32)]:
            if col not in existing_lines:
                c.execute(text(f'ALTER TABLE purchase_lines ADD COLUMN {col} VARCHAR({size})'))
        if c.execute(select(lock.c.id)).first() is None:c.execute(insert(lock).values(id=1))
def serialize(c):
    c.execute(update(lock).where(lock.c.id==1).values(id=1))

# One common rule per material, regardless of the supplier's label.
shared_units=table('shared_units',Column('material_id',ForeignKey(materials.c.id),primary_key=True),
                   Column('config',Text,nullable=False))
