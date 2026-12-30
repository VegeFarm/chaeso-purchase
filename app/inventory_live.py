"""One PostgreSQL LISTEN connection per worker, independent of browser count."""
import asyncio
import logging
import os

_subscribers = set()
_ready = False

def publish(status):
    global _ready
    _ready = status != 'offline'
    for queue in tuple(_subscribers):
        if queue.full():
            queue.get_nowait()
        queue.put_nowait(status)

async def listen():
    import psycopg
    url = os.environ['DATABASE_URL'].replace('postgresql+psycopg://', 'postgresql://', 1)
    delay = 1
    while True:
        try:
            async with await psycopg.AsyncConnection.connect(
                url, autocommit=True, connect_timeout=8, keepalives=1,
                keepalives_idle=30, keepalives_interval=10, keepalives_count=3
            ) as conn:
                await conn.execute('LISTEN cf_stock_live')
                delay = 1
                publish('sync')
                async for _ in conn.notifies():
                    publish('sync')
        except Exception as exc:
            logging.warning('재고 알림 재연결 중 (%s)', type(exc).__name__)
        publish('offline')
        await asyncio.sleep(delay)
        delay = min(20, delay * 2)

async def stream():
    queue = asyncio.Queue(maxsize=1)
    _subscribers.add(queue)
    try:
        yield 'retry: 3000\ndata: '+('sync' if _ready else 'offline')+'\n\n'
        while True:
            try:
                status = await asyncio.wait_for(queue.get(), timeout=15)
            except asyncio.TimeoutError:
                # Transport heartbeat only. No DB read.
                status = 'alive' if _ready else 'offline'
            yield 'data: '+status+'\n\n'
    finally:
        _subscribers.discard(queue)
