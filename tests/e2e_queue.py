"""Browser test of the card queue and the check list, with a faked Gemini.
Run: python3 tests/e2e_queue.py   (needs playwright with chromium)
Checks: sections reach the right module, cards are written per module as drafts, nothing goes live before the check,
the queue survives a reload and shows a paused AI, the list check (untick, edit in place), and the phone layout.
"""
import json, re, subprocess, sys, time, os
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8126
BASE = f'http://localhost:{PORT}/'
CORS = {'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*'}
mode = {'limit': False}
calls = []


def check(cond, msg):
    print(('PASS ' if cond else 'FAIL ') + msg)
    if not cond:
        check.failed += 1
check.failed = 0


def gemini(route):
    req = route.request
    if req.method == 'OPTIONS':
        return route.fulfill(status=204, headers=CORS)
    body = req.post_data_json
    user = ''.join(p.get('text', '') for c in body.get('contents', []) for p in c.get('parts', []))
    calls.append(user)
    if mode['limit']:
        return route.fulfill(status=429, content_type='application/json', headers=CORS, body=json.dumps({'error': {'code': 429, 'message': 'Resource exhausted', 'details': [{'@type': 'type.googleapis.com/google.rpc.RetryInfo', 'retryDelay': '3600s'}]}}))
    m = re.search(r'Make exactly (\d+) cards', user)
    n = int(m.group(1)) if m else 3
    mod = re.search(r'Concept: (.*)', user).group(1).strip()
    cards = [{'front': f'Question {i + 1} about {mod}?', 'back': f'Answer {i + 1} for {mod}.'} for i in range(n)]
    route.fulfill(status=200, content_type='application/json', headers=CORS, body=json.dumps({'candidates': [{'content': {'parts': [{'text': json.dumps({'cards': cards})}]}, 'finishReason': 'STOP'}]}))


SETUP = """async () => {
  const S = await import('./js/store.js'); const M = await import('./js/model.js');
  await S.put('settings', { id: 'app', value: { provider: 'free', chain: [{ id: 'g1', preset: 'gemini', key: 'AIza-test', base: '', model: 'gemini-flash-latest', on: true }] } });
  const d = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);
  const t = await M.createTopicFromOutline({ name: 'Finance', goal: '', deadline: d, outline: '# Part one\\n- Capital budgeting\\n- Cost of capital\\n- Risk and return' });
  await M.addSources(t.id, [{ bucket: 'material', name: 'deck.pptx', kind: 'pptx', text: 'x', sections: [
    { title: 'Capital budgeting', text: 'Net present value discounts cash flows.' },
    { title: 'Slide 2', text: 'IRR is the rate where NPV is zero.' },
    { title: 'Cost of capital', text: 'WACC weights debt and equity.' },
    { title: 'Risk and return', text: 'Beta measures market risk.' } ] }]);
  return t.id;
}"""

STATES = """async () => { const S = await import('./js/store.js');
  return S.all('concepts').filter((c) => c.parentId).sort((a, b) => a.order - b.order).map((c) => ({ id: c.id, title: c.title, state: c.gen?.state || '', n: c.gen?.n || 0 })); }"""
CARDS = """async () => { const S = await import('./js/store.js');
  return S.all('cards').map((c) => ({ c: c.conceptId, s: c.status, f: c.front })); }"""


def until(page, state, timeout=30):
    end = time.time() + timeout
    js = "async (st) => { const S = await import('./js/store.js'); return S.all('concepts').some((c) => c.gen?.state === st); }"
    while time.time() < end:
        if page.evaluate(js, state):
            return True
        time.sleep(0.3)
    return False


def main():
    srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT), '--directory', ROOT, '--bind', '127.0.0.1'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    errors = []
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()
            page = browser.new_page(viewport={'width': 1200, 'height': 1000})
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.route('https://generativelanguage.googleapis.com/**', gemini)
            page.route('**/*supabase.co/**', lambda r: r.abort())
            page.goto(BASE)
            page.wait_for_selector('#view')
            time.sleep(0.8)
            ev = page.evaluate

            # ---------- the AI is at its limit: the queue pauses and says so ----------
            mode['limit'] = True
            tid = ev(SETUP)
            n = ev("async (id) => { const Q = await import('./js/queue.js'); const S = await import('./js/store.js'); return Q.planQueue(S.get('topics', id)); }", tid)
            check(n >= 1, f'the plan puts modules in the line ({n})')
            check(until(page, 'paused', 20), 'a module pauses')
            st = ev(STATES)
            check(st[0]['state'] == 'paused', f'the first module is paused when every AI is at its limit ({[s["state"] for s in st]})')
            check(not [c for c in ev(CARDS)], 'no card was saved while paused')

            # survives a reload, and the topic page shows it
            time.sleep(0.6)
            page.goto(BASE + f'#topic-{tid}')
            page.reload()
            page.wait_for_selector('.queue')
            time.sleep(1.0)
            txt = page.inner_text('.queue')
            check('Paused' in txt and 'rests until' in txt or 'Paused' in txt, f'after a reload the queue is still there and shows the pause')
            check(page.locator('.q-row').count() >= 1, 'the queue lists the modules')

            # ---------- the AI is back: try now ----------
            mode['limit'] = False
            page.click('#q-now')
            check(until(page, 'review', 30), 'a module reaches the check')
            st = ev(STATES)
            first = st[0]
            check(first['state'] == 'review' and 2 <= first['n'] <= 12, f'a module is ready to check ({first})')
            cards = ev(CARDS)
            mine = [c for c in cards if c['c'] == first['id']]
            check(len(mine) == first['n'] and all(c['s'] == 'draft' for c in mine), 'its cards are drafts')
            # material landed in the right module: the card prompt for module one mentions its slides, not the others
            prompt = next(c for c in calls if 'Concept: Capital budgeting' in c)
            check('IRR is the rate' in prompt and 'WACC' not in prompt and 'Beta' not in prompt, 'the module got its own slides (the untitled slide stayed with it)')

            # nothing goes live without the check, also after a reload
            page.reload()
            page.wait_for_selector('#view')
            time.sleep(1.2)
            mine = [c for c in ev(CARDS) if c['c'] == first['id']]
            check(mine and all(c['s'] == 'draft' for c in mine), 'a reload does not release drafts')

            # ---------- the check list ----------
            page.goto(BASE + f'#review-{first["id"]}')
            page.wait_for_selector('.rv-row')
            rows = page.locator('.rv-row')
            check(rows.count() == first['n'] and rows.locator('input:checked').count() == first['n'], 'all cards are listed and ticked')
            rows.nth(1).locator('input').uncheck()
            rows.nth(0).locator('[data-front]').fill('Edited question?')
            check(page.inner_text('#rv-save') == f'Add {first["n"] - 1} cards', 'the button counts the ticked cards')
            page.click('#rv-save')
            page.wait_for_selector('.queue, .tree, .rv-row')  # the next module to check may open
            time.sleep(0.8)
            cards = ev(CARDS)
            mine = [c for c in cards if c['c'] == first['id']]
            check(len(mine) == first['n'] - 1 and all(c['s'] == 'active' for c in mine), 'ticked cards are live, the unticked one is gone')
            check(any(c['f'] == 'Edited question?' for c in mine), 'the edit in the row was saved')
            st = ev(STATES)
            check(st[0]['state'] == 'done', 'the module is marked done')

            # ---------- phone width ----------
            page.set_viewport_size({'width': 390, 'height': 800})
            for h in (f'#topic-{tid}', '#today'):
                page.goto(BASE + h)
                page.reload()
                page.wait_for_selector('#view')
                time.sleep(0.8)
                w = page.evaluate('[document.documentElement.scrollWidth, window.innerWidth]')
                check(w[0] <= w[1], f'no sideways scroll on the phone at {h[:8]} ({w})')
            other = next((s for s in ev(STATES) if s['state'] == 'review'), None)
            if other:
                page.goto(BASE + f'#review-{other["id"]}')
                page.reload()
                page.wait_for_selector('.rv-row')
                w = page.evaluate('[document.documentElement.scrollWidth, window.innerWidth]')
                check(w[0] <= w[1], f'no sideways scroll in the check list on the phone ({w})')
                bar = page.evaluate("(() => { const b = document.querySelector('.rv-bar').getBoundingClientRect(); const t = document.querySelector('#tabbar').getBoundingClientRect(); return b.bottom <= t.top + 1; })()")
                check(bar, 'the save bar sits above the tab bar')
                page.screenshot(path='/tmp/review-mobile.png')
            page.goto(BASE + f'#topic-{tid}')
            page.reload()
            page.wait_for_selector('.queue')
            page.screenshot(path='/tmp/topic-mobile.png')

            check(not errors, f'no console or page errors {errors[:2]}')
            browser.close()
    finally:
        srv.terminate()
    print('\nALL PASSED' if not check.failed else f'\n{check.failed} FAILED')
    sys.exit(1 if check.failed else 0)


main()
