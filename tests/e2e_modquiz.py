"""Browser test of quiz questions from a module: paste a link, 7 questions go into the deck and run as a study session.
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
              const c2 = await M.addConcept(t.id, null, 'Choose a storage mode');
              return { t: t.id, c: c.id, c2: c2.id };
            }""")
            page.goto(BASE + '#today')
            page.wait_for_selector('#capture-btn')
            page.click('#capture-btn')
            page.wait_for_selector('#add-text')
            check(page.is_checked('input[name=add-mode][value=quiz]'), 'the add sheet opens on quiz questions')
            check(page.query_selector('input[name=depth]') is None, 'no depth choice in quiz mode')
            page.select_option('#add-concept', ids['c'])
            page.fill('#add-text', 'https://learn.microsoft.com/en-us/training/modules/get-data/9-import-errors')
            # switching to flashcards and back keeps what was pasted
            page.click('.pill label:has-text("Flashcards")')
            page.wait_for_selector('#make-many')
            check(page.query_selector('input[name=depth]') is not None, 'flashcards mode shows the depth choice')
            check('9-import-errors' in page.input_value('#add-text'), 'the pasted link survives switching mode')
            page.click('.pill label:has-text("Quiz")')
            page.wait_for_selector('#quiz-save')
            check(page.query_selector('#quiz-me') is None, 'there is no quiz-now button, only Add to training')
            calls.clear()
            page.click('#quiz-save')
            page.wait_for_selector('.add-sheet', state='detached')
            check('#study' not in page.url, 'adding does not start a quiz')
            page.goto(BASE + f"#study-{ids['t']}")
            page.wait_for_selector('.study-card .mc')
            sent = calls[0]
            check('exactly 7 questions' in sent['user'] and '"beyond"' in sent['user'], 'prompt asks for 7 questions with the beyond ones')
            check('Resolve data import errors' in sent['user'] and 'split the query and merge' in sent['user'], 'prompt holds the module title and the text loaded from the link')
            saved = ev("""async (cid) => { const S = await import('./js/store.js'); return S.all('cards').filter((c) => c.conceptId === cid).map((c) => ({ type: c.type, mod: !!c.fromModule, beyond: !!c.beyond, src: (c.sourceIds || []).length })); }""", ids['c'])
            check(len(saved) == 7 and all(c['type'] == 'mc' and c['mod'] and c['src'] == 1 for c in saved), 'all 7 questions go into the deck, linked to the module text')
            check(sum(c['beyond'] for c in saved) == 2, 'the 2 beyond questions keep their flag')
            check('of 7' in page.inner_text('.study-top'), 'all 7 questions are in the daily training session')

            wrong = {4, 6}
            seen = set()
            for _ in range(20):
                page.wait_for_selector('.study-card .mc, .study-done')
                if page.query_selector('.study-done'):
                    break
                n = int(page.inner_text('.study-card .question').split(':')[0].strip()[1:])
                first = n not in seen
                seen.add(n)
                if n == 6 and first:
                    check('Beyond the module' in page.inner_text('.study-card'), 'beyond question carries its chip in the session')
                if n in wrong and first:
                    page.click('[data-opt]:has-text("wrong-%d")' % n)
                elif n == 3:
                    page.click(f'[data-opt]:has-text("right-{n}-a")')
                    page.click(f'[data-opt]:has-text("right-{n}-d")')
                    page.click('#check')
                else:
                    page.click(f'[data-opt]:has-text("right-{n}")')
                page.wait_for_selector('.feedback')
                if n == 1:
                    check('Correct' in page.inner_text('.feedback'), 'right answer is marked as right')
                if n == 4 and first:
                    check('Not quite' in page.inner_text('.feedback'), 'wrong answer is marked as wrong')
                page.click('#continue')
                page.wait_for_selector('.feedback', state='detached')
            check(seen == set(range(1, 8)), 'all 7 questions were asked')
            page.wait_for_selector('.study-done')
            check(True, 'the session ends after the questions')
            st = ev("""async (a) => { const S = await import('./js/store.js'); const P = await import('./js/plan.js');
              const reviews = S.all('reviews').filter((r) => r.conceptId === a.c);
              const m = P.conceptMastery(a.c);
              return { reviews: reviews.length, again: reviews.filter((r) => r.grade === 1).length, empty: m.empty, seen: m.seen,
                       missing: P.topicPlan(S.get('topics', a.t)).missingConcepts }; }""", ids)
            check(st['reviews'] == 9 and st['again'] == 2, 'every answer is saved as a review (2 wrong, then right)')
            check(not st['empty'] and st['seen'] == 7, 'the module counts in mastery with questions only')
            check(st['missing'] == 1, 'a module with only questions is not counted as missing in the plan (only the untouched one is)')
            snips = ev("""async (cid) => { const S = await import('./js/store.js'); return S.all('snippets').filter((s) => s.conceptId === cid).map((s) => ({ title: s.title, kind: s.kind })); }""", ids['c'])
            check(len(snips) == 1 and snips[0]['title'] == 'Resolve data import errors' and snips[0]['kind'] == 'link', 'the module text is kept as material, loaded with the free reader')

            # "Only add to deck": saves without starting
            page.goto(BASE + '#today')
            page.wait_for_selector('#capture-btn')
            page.click('#capture-btn')
            page.wait_for_selector('#quiz-save')
            page.select_option('#add-concept', ids['c2'])
            page.fill('#add-text', 'Some other module text about storage modes, Import and DirectQuery, long enough to count as material for a quiz.')
            page.click('#quiz-save')
            page.wait_for_selector('.add-sheet', state='detached')
            n2 = ev("""async (cid) => { const S = await import('./js/store.js'); return S.all('cards').filter((c) => c.conceptId === cid && c.fromModule).length; }""", ids['c2'])
            check(n2 == 7 and '#study' not in page.url, 'a second module is added to training the same way')
            q = ev("""async (a) => { const S = await import('./js/store.js'); const P = await import('./js/plan.js'); const ids = P.buildQueue(S.get('topics', a.t)); return ids.filter((id) => S.get('cards', id).conceptId === a.c2).length; }""", ids)
            check(q >= 1, 'saved questions show up in the daily session')
            # ---------- daily limit for new items; reviews are never cut ----------
            lim = ev("""async () => {
              const S = await import('./js/store.js'); const M = await import('./js/model.js'); const P = await import('./js/plan.js');
              await S.saveSettings({ newPerDay: 5 });
              const t = await M.createTopic({ name: 'Limit test', deadline: '2026-12-11' });
              const c = await M.addConcept(t.id, null, 'Module A');
              const qs = Array.from({ length: 7 }, (_, i) => ({ conceptId: c.id, front: 'LQ' + i, options: ['a', 'b', 'c', 'd'], correct: 0, explanation: 'x', fromModule: true }));
              await M.addQuizQuestions(t.id, qs);
              for (let i = 0; i < 4; i++) await M.addManualCard(c, { type: 'flashcard', front: 'LF' + i + '?', back: 'b' });
              // three old cards that are due now
              const past = new Date(Date.now() - 86400000).toISOString();
              for (let i = 0; i < 3; i++) { const k = await M.addManualCard(c, { type: 'flashcard', front: 'DUE' + i + '?', back: 'b' }); await S.put('cards', { ...S.get('cards', k.id), srs: { ...S.get('cards', k.id).srs, state: 2, due: past, stability: 5, difficulty: 5, reps: 3, last_review: past } }); }
              const q1 = P.buildQueue(S.get('topics', t.id));
              const isDue = (id) => S.get('cards', id).front.startsWith('DUE');
              const newIn = (q) => q.filter((id) => !isDue(id) && S.get('cards', id).srs.state === 0).length;
              const new1 = newIn(q1);
              // answer 3 new ones today: the limit leaves 2
              const fresh = q1.filter((id) => !isDue(id)).slice(0, 3);
              for (const id of fresh) await M.answerCard(id, 3, 5000);
              const q2 = P.buildQueue(S.get('topics', t.id)).filter((id) => !fresh.includes(id) || new Date(S.get('cards', id).srs.due) <= new Date());
              await S.saveSettings({ newPerDay: 20 });
              return { total1: q1.length, due1: q1.filter(isDue).length, new1, new2: newIn(q2), due2: q2.filter(isDue).length };
            }""")
            check(lim['due1'] == 3 and lim['new1'] == 5, 'with a limit of 5, all 3 reviews and exactly 5 new items come (got %s)' % lim)
            check(lim['new2'] == 2 and lim['due2'] == 3, 'after 3 new ones today, 2 new are left and the reviews still all come (got %s)' % lim)
            check(not errors, 'no console or page errors' + (': ' + '; '.join(errors[:3]) if errors else ''))
            browser.close()
    finally:
        srv.send_signal(signal.SIGTERM)
    print('\nFAILED: %d' % check.failed if check.failed else '\nALL PASSED')
    sys.exit(1 if check.failed else 0)


if __name__ == '__main__':
    main()
