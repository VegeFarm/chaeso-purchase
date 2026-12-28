"""Internal inventory process and same-origin gateway. No new public server port."""
import os
import subprocess
import time
from pathlib import Path

import requests

ENABLED = os.getenv('INVENTORY_ENABLED','0') == '1'
PORT = int(os.getenv('INVENTORY_INTERNAL_PORT','18081'))
BASE = f'http://127.0.0.1:{PORT}'
ROOT = Path(__file__).resolve().parent.parent / 'inventory'
_worker = None

class InventoryUnavailable(RuntimeError):
    pass

def request(path, method='GET', *, body=None, headers=None, params=None):
    if not ENABLED:
        raise InventoryUnavailable('재고 기능이 비활성화되어 있습니다.')
    # Never use a network proxy for the loopback worker. Fixed routes only.
    try:
        with requests.Session() as session:
            session.trust_env = False
            return session.request(method,BASE+path,data=body,headers=headers,params=params,
                                   timeout=(3,35),allow_redirects=False)
    except requests.RequestException as exc:
        raise InventoryUnavailable('재고 엔진 연결 실패. 기존 매입 데이터 변경 없이 재시도하세요.') from exc

def start():
    global _worker
    if not ENABLED:
        return
    env = os.environ.copy()
    if len(env.get('STOCK_API_TOKEN','')) < 32:
        raise RuntimeError('통합 배포에는 기존 STOCK_API_TOKEN 설정이 필요합니다.')
    env.update(PORT=str(PORT), INVENTORY_BIND_HOST='127.0.0.1')
    # SQLite integration test only; production always uses the same PostgreSQL.
    url=env.get('DATABASE_URL','')
    if env.get('LOCAL_TEST')=='1' and url.startswith('sqlite:///'):
        db_path=url[len('sqlite:///'):]
        if db_path==':memory:':
            raise RuntimeError('통합 시험은 공유 SQLite 파일을 사용해야 합니다.')
        env.pop('DATABASE_URL',None)
        env['TEST_DB']=str(Path(db_path).resolve())
    # Limit V8 heap headroom for a shared instance; do not override explicit settings.
    env.setdefault('NODE_OPTIONS','--max-old-space-size=192')
    _worker=subprocess.Popen(['node','server.js'],cwd=ROOT,env=env)
    deadline=time.monotonic()+45
    try:
        while time.monotonic()<deadline:
            if _worker.poll() is not None:
                raise RuntimeError('재고 엔진 시작 실패. 배포 로그 및 DB 설정 확인 필요')
            try:
                if request('/health').status_code==200:
                    return
            except InventoryUnavailable:
                pass
            time.sleep(.25)
        raise RuntimeError('재고 엔진 시작 시간 초과')
    except BaseException:
        stop()
        raise

def stop():
    global _worker
    if _worker is not None:
        if _worker.poll() is None:
            _worker.terminate()
            try:
                _worker.wait(timeout=8)
            except subprocess.TimeoutExpired:
                _worker.kill()
                _worker.wait(timeout=4)
        _worker=None

def healthy():
    if not ENABLED:
        return True
    if _worker is not None and _worker.poll() is not None:
        return False
    try:
        return request('/health').status_code==200
    except InventoryUnavailable:
        return False

def master_state():
    r=request('/api/masterState')
    if not r.ok:
        raise InventoryUnavailable('재고 설정 조회 실패')
    return r.json()

def master_write(operation, data):
    import json
    if operation not in {'masterToggle','masterActivate','masterApplyUnit'}:
        raise ValueError('지원하지 않는 재고 설정')
    r=request('/api/'+operation,'POST',body=json.dumps(data,ensure_ascii=False).encode('utf-8'),
              headers={'Content-Type':'application/json','X-Farm':'1'})
    try:
        out=r.json()
    except ValueError:
        out={}
    if not r.ok or not out.get('ok'):
        raise ValueError(out.get('error') or '재고 설정 저장 실패. 새로고침 후 확인하세요.')
    return out
