"""Run python tests/check_count_editor.py with Node 24 and Playwright.
Use Playwright's Chromium or set CHROMIUM_PATH to a local executable.
"""
import json
import os
import secrets
import socket
import sys
import tempfile
import threading
import time
from contextlib import contextmanager
from datetime import date
from pathlib import Path
from uuid import uuid4

import uvicorn
from playwright.sync_api import expect, sync_playwright


@contextmanager
def local_app():
    """Serve the actual FastAPI page and Node frame against one disposable database."""
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    credentials = dict(username='demo', password=secrets.token_hex(24))
    with tempfile.TemporaryDirectory() as work, socket.socket() as web:
        web.bind(('127.0.0.1', 0))
        with socket.socket() as worker:
            worker.bind(('127.0.0.1', 0))
            node_port = worker.getsockname()[1]
        os.environ.update(LOCAL_TEST='1', DATABASE_URL=f'sqlite:///{work}/test.sqlite',
                          APP_USERNAME=credentials['username'], APP_PASSWORD=credentials['password'],
                          INVENTORY_ENABLED='1', SHARED_RULES_ENABLED='1', INVENTORY_AUTO_CLOSE='0',
                          INVENTORY_SHEET_ENABLED='0', INVENTORY_INTERNAL_PORT=str(node_port),
                          STOCK_API_TOKEN=secrets.token_hex(32))
        from app.main import app, engine
        server = uvicorn.Server(uvicorn.Config(app, log_level='warning', access_log=False))
        thread = threading.Thread(target=server.run, kwargs={'sockets': [web]}, daemon=True)
        thread.start()
        try:
            deadline = time.monotonic() + 50
            while not server.started:
                assert thread.is_alive() and time.monotonic() < deadline, 'Local app did not start'
                time.sleep(.05)
            yield f'http://127.0.0.1:{web.getsockname()[1]}', credentials
        finally:
            server.should_exit = True
            thread.join(12)
            engine.dispose()


def seed():
    from app.main import inv, common
    from app.domain import add_material, engine, records, save_rule
    day = inv.master_state()['date']
    ids = {}
    with engine.begin() as c:
        for name in ['고수', '래디쉬', '쌈추', '청경채', '청치커리', '케일', '토마토']:
            mid = ids[name] = add_material(c, name, '단', 'BOX', '10')
            save_rule(c, name, mid, 'BOX', 10, True)
            common.save(c, mid, json.dumps(dict(unit='단', grams=None, sales={})), 'null')
        c.execute(records.insert().values(day=date.fromisoformat(day), original_name='관리외',
                                          material_id=add_material(c, '관리외', '단'), quantity=1, amount=500))
    for mid in [*ids.values(), 0]:
        inv.master_write('masterToggle' if mid else 'masterActivate',
                         dict(id=mid, enable=True, requestId=uuid4().hex, date=day,
                              version=inv.master_state()['version']))
    order = dict(date=day, version=inv.master_state()['version'], requestId=uuid4().hex,
                 draft={ids['고수']: dict(wave0=2.5), ids['쌈추']: dict(wave1=2)})
    result = inv.request('/api/edit', 'POST', body=json.dumps(order),
                         headers={'Content-Type': 'application/json', 'X-Farm': '1'})
    assert result.ok, result.text
    return ids


def exercise(page, base_url, ids):
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(base_url + '/inventory/today')
    frame = page.frame_locator('iframe.inventory-frame')
    open_editor = frame.locator('[data-action="open-count-editor"]')
    editor = frame.locator('#count-editor')
    tooltip = frame.locator('#stock-tooltip')

    def row(name):
        return editor.locator(f'[data-count-name="{name}"]')

    def qty(name):
        return row(name).locator('input[data-count-qty]')

    def cell(name, field='remaining'):
        return frame.locator(f'#stock-{field}-{ids[name]}')

    def names():
        return editor.locator('[data-count-name]').evaluate_all('(rows) => rows.map(r => r.dataset.countName)')

    def save(button):
        with page.expect_response('**/inventory/api/edit') as sent:
            editor.locator(button).click()
        assert sent.value.ok, sent.value.text()
        return sent.value.request.post_data_json

    expect(cell('고수')).to_have_value('27.5')
    expect(frame.locator('[data-action="cancel-count"]')).to_have_count(0)
    expect(frame.locator('#app')).not_to_contain_text('재고 관리 외 매입')
    cell('고수').hover()
    expect(tooltip).to_have_count(0)
    frame.locator(f'[data-product="{ids["고수"]}"]').first.hover()
    expect(tooltip).to_have_count(0)
    frame.locator(f'[data-product="{ids["고수"]}"]').first.click()
    expect(frame.locator('#stock-side h2')).to_have_text('고수')
    expect(frame.locator('#stock-side [data-day]')).to_have_count(7)
    frame.locator('[data-side-days="30"]').click()
    expect(frame.locator('#stock-side [data-day]')).to_have_count(30)
    cell('청치커리', 'wave0').fill('1.25')
    expect(tooltip).not_to_be_visible()

    open_editor.click()
    initial = names()
    assert len(initial) == 33 and initial[22:25] == ['청경채', '청치커리', '케일']
    assert initial[:2] == ['고수', '공심채'] and initial[-3:] == ['차이브', '세이지', '시금치']
    assert '토마토' not in initial
    expect(qty('공심채')).to_be_disabled()
    expect(qty('청치커리')).to_be_disabled()
    expect(qty('적환')).to_be_enabled()
    expect(qty('쌈배추')).to_have_value('-2')
    expect(qty('고수')).to_have_value('27.5')
    qty('고수').fill('0')
    row('고수').locator('[data-count-down]').click()
    row('케일').locator('[data-count-remove]').click()
    select = editor.locator('#count-add-select')
    select.select_option(value='토마토')
    editor.locator('#count-add').click()
    edited = names()
    assert edited[:2] == ['공심채', '고수'] and '케일' not in edited and '토마토' in edited
    request = save('#count-layout-save')
    assert request['countLayout'] == edited and 'draft' not in request
    expect(editor).to_be_visible()
    expect(qty('고수')).to_have_value('0')
    expect(cell('고수')).to_have_value('27.5')

    qty('적환').fill('1.25')
    qty('쌈배추').fill('-1')
    qty('토마토').fill('2.75')
    request = save('#count-save')
    assert set(request['draft']) == {str(ids[n]) for n in ['고수', '래디쉬', '쌈추', '토마토']}
    expect(editor).not_to_be_visible()
    expect(cell('청치커리', 'wave0')).to_have_value('1.25')
    for name, value in [('고수', '0'), ('래디쉬', '1.25'), ('쌈추', '-1'), ('토마토', '2.75')]:
        expect(cell(name)).to_have_value(value)
    expect(cell('고수', 'opening')).to_have_value('30')
    expect(cell('고수', 'wave0')).to_have_value('2.5')
    frame.locator(f'[data-product="{ids["고수"]}"]').first.hover()
    expect(tooltip).to_have_count(0)

    cell('청치커리', 'wave0').fill('0')
    page.reload()
    expect(cell('케일')).to_be_visible()
    open_editor.click()
    assert names() == edited
    expect(qty('고수')).to_have_value('0')
    expect(qty('적환')).to_have_value('1.25')
    expect(qty('쌈배추')).to_have_value('-1')
    # Reverting a large change leaves the typed value available for review.
    qty('고수').fill('50')
    confirmations = []

    def decline(dialog):
        confirmations.append(dialog.type)
        dialog.dismiss()

    page.once('dialog', decline)
    editor.locator('#count-save').click()
    assert confirmations == ['confirm']
    expect(qty('고수')).to_have_value('50')
    expect(cell('고수')).to_have_value('0')
    page.once('dialog', lambda dialog: dialog.accept())
    assert save('#count-save')['confirmed'] is True
    expect(editor).not_to_be_visible()
    expect(cell('고수')).to_have_value('50')
    assert not errors, errors


def run():
    with local_app() as (base_url, credentials), sync_playwright() as playwright:
        ids = seed()
        browser = playwright.chromium.launch(executable_path=os.getenv('CHROMIUM_PATH'))
        try:
            page = browser.new_page(http_credentials=credentials, viewport={'width': 1440, 'height': 960})
            page.set_default_timeout(8000)
            exercise(page, base_url, ids)
        finally:
            browser.close()
    print('PASS inventory side panel, manual layout, aliases, disabled rows, edits and persistence')


if __name__ == '__main__':
    run()
