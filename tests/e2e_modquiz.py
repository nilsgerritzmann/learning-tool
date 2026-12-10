"""Browser test of "Quiz me": paste a module, get 7 questions, answer them, wrong ones come back later.
Run: python3 tests/e2e_modquiz.py   (needs playwright with chromium)
"""
import json, subprocess, sys, time, os, signal
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8125
BASE = f'http://localhost:{PORT}/'
calls = []


def question(n, beyond=False, multi=False):
    if multi:
        return {'question': f'Q{n}: Your report must show which two things? Select two.', 'options': [f'right-{n}-a', f'wrong-{n}-b', f'wrong-{n}-c', f'right-{n}-d', f'wrong-{n}-e'], 'correct': [0, 3], 'explanation': 'Two are needed.', 'beyond': beyond}
    return {'question': f'Q{n}: A user opens the report and sees nothing. What should you check?', 'options': [f'wrong-{n}-a', f'right-{n}', f'wrong-{n}-c', f'wrong-{n}-d'], 'correct': 1, 'explanation': ('Beyond the module: ' if beyond else '') + 'Because of the setting.', 'beyond': beyond}


QS = [question(1), question(2), question(3, multi=True), question(4), question(5), question(6, beyond=True), question(7, beyond=True)]


def fake_claude(route):
    body = route.request.post_data_json or {}
    system = body.get('system', '') or ''
    user = ''.join(p.get('text', '') for m in body.get('messages', []) for p in (m['content'] if isinstance(m['content'], list) else [{'text': m['content']}]) if p.get('type') == 'text')
    calls.append({'system': system, 'user': user})
    if 'multiple-choice questions' in system:
        out = {'content': [{'type': 'text', 'text': json.dumps({'questions': QS})}]}
    else:
        out = {'content': [{'type': 'text', 'text': 'OK'}]}
    route.fulfill(status=200, content_type='application/json', body=json.dumps(out), headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*'})


def check(cond, msg):
    print(('PASS ' if cond else 'FAIL ') + msg)
    if not cond:
        check.failed += 1
check.failed = 0


def main():
    srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT), '--directory', ROOT, '--bind', '127.0.0.1'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    errors = []
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()
            page = browser.new_context(viewport={'width': 1200, 'height': 900}).new_page()
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'Failed to load resource' not in m.text and 'supabase' not in m.text.lower() else None)
            page.route('https://api.anthropic.com/**', lambda r: r.fulfill(status=204, headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*'}) if r.request.method == 'OPTIONS' else fake_claude(r))
            page.route('**/*supabase.co/**', lambda r: r.abort())
            page.route('https://r.jina.ai/**', lambda r: r.fulfill(status=200, content_type='text/plain', headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*'}, body='Title: Resolve data import errors - Training\n\nURL Source: x\n\nMarkdown Content:\nQuery timeout expired means you pulled too much data. Pull fewer columns or rows from a single table, or split the query and merge it in Power Query.'))
            page.goto(BASE)
            page.wait_for_selector('#view')
            time.sleep(0.8)
            ev = page.evaluate
            ev("""async () => { const S = await import('./js/store.js'); await S.saveSettings({ provider: 'claude', claudeKey: 'sk-test' }); }""")
            ids = ev("""async () => {
              const M = await import('./js/model.js');
              const t = await M.createTopic({ name: 'PL-300', goal: 'Pass PL-300' });
              const c = await M.addConcept(t.id, null, 'Resolve data import errors');
              return { t: t.id, c: c.id };
            }""")
            page.goto(BASE + '#today')
            page.wait_for_selector('#capture-btn')
            page.click('#capture-btn')
            page.wait_for_selector('#add-text')
            page.select_option('#add-concept', ids['c'])
            page.fill('#add-text', 'https://learn.microsoft.com/en-us/training/modules/get-data/9-import-errors')
            calls.clear()
            page.click('#quiz-me')
            page.wait_for_selector('.quiz-run .mc')
            sent = calls[0]
            check('exactly 7 questions' in sent['user'] and '"beyond"' in sent['user'], 'prompt asks for 7 questions with the beyond ones')
            check('Resolve data import errors' in sent['user'] and 'split the query and merge' in sent['user'], 'prompt holds the module title and its text')
            snip_title = ev("""async (cid) => '' """, ids['c'])
            check(page.inner_text('.quiz-run').count('of 7') == 1, 'quiz shows 1 of 7')

            def pick_text(prefix):
                for b in page.query_selector_all('[data-q-opt]'):
                    if b.inner_text().strip().endswith(prefix) or prefix in b.inner_text():
                        b.click()

            wrong_expected = []
            for n in range(1, 8):
                q = QS[n - 1]
                page.wait_for_selector(f'.quiz-run .question:has-text("Q{n}:")')
                if n in (4, 6):  # answer these two wrong
                    wrong_expected.append(n)
                    page.click('[data-q-opt]:has-text("wrong-%d")' % n)
                elif q['correct'] == [0, 3]:
                    page.click(f'[data-q-opt]:has-text("right-{n}-a")')
                    page.click(f'[data-q-opt]:has-text("right-{n}-d")')
                else:
                    page.click(f'[data-q-opt]:has-text("right-{n}")')
                if n == 6:
                    check(page.query_selector('.quiz-run .chip.yellow') is not None, 'beyond question carries a "Beyond the module" chip')
                page.click('#q-next')  # check
                page.wait_for_selector('.quiz-run .feedback')
                if n == 4:
                    check('Not quite' in page.inner_text('.quiz-run .feedback'), 'wrong answer is marked as wrong')
                if n == 1:
                    check('Correct' in page.inner_text('.quiz-run .feedback'), 'right answer is marked as right')
                page.click('#q-next')  # next / result
            page.wait_for_selector('#q-done')
            res = page.inner_text('.quiz-run')
            check('5 of 7 right' in res, 'result shows 5 of 7 right')
            check('2 questions you got wrong will come back' in res, 'result says the 2 wrong ones come back')
            saved = ev("""async (cid) => { const S = await import('./js/store.js'); return S.all('cards').filter((c) => c.conceptId === cid).map((c) => ({ type: c.type, retry: !!c.retry, beyond: !!c.beyond, front: c.front.slice(0, 3) })); }""", ids['c'])
            check(len(saved) == 2 and all(c['retry'] and c['type'] == 'mc' for c in saved), 'only the 2 wrong questions are saved, flagged retry')
            check(sorted(c['front'] for c in saved) == ['Q4:', 'Q6:'], 'the saved ones are the wrong ones')
            check(any(c['beyond'] for c in saved), 'the beyond flag is kept')
            snips = ev("""async (cid) => { const S = await import('./js/store.js'); return S.all('snippets').filter((s) => s.conceptId === cid).length; }""", ids['c'])
            check(snips == 1, 'the module text is stored as material')
            st = ev("""async (cid) => { const S = await import('./js/store.js'); const s = S.all('snippets').find((x) => x.conceptId === cid); return { title: s.title, url: s.url, kind: s.kind }; }""", ids['c'])
            check(st['title'] == 'Resolve data import errors' and st['kind'] == 'link', 'a pasted link is loaded with the free reader, no AI key needed')
            queue = ev("""async (tid) => { const S = await import('./js/store.js'); const P = await import('./js/plan.js'); return P.buildQueue(S.get('topics', tid)).length; }""", ids['t'])
            check(queue == 2, 'both wrong questions are in the daily session although the module has no knowledge cards')
            page.click('#q-done')
            page.wait_for_selector('.add-sheet', state='detached')
            check(not errors, 'no console or page errors' + (': ' + '; '.join(errors[:3]) if errors else ''))
            browser.close()
    finally:
        srv.send_signal(signal.SIGTERM)
    print('\nFAILED: %d' % check.failed if check.failed else '\nALL PASSED')
    sys.exit(1 if check.failed else 0)


if __name__ == '__main__':
    main()
