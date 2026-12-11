"""Browser test of the whole app with a faked Claude API.
Run: python3 tests/e2e.py   (needs playwright with chromium)
It serves the repo folder on localhost, opens it in headless Chromium and checks the exam profile
feature end to end: profile editor, prompts, multiple-answer questions in the daily session,
the mock exam, the card editor, and the PL-300 starter profile.
"""
import json, subprocess, sys, time, os, signal
from playwright.sync_api import sync_playwright, expect

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8123
FX = os.path.join(ROOT, 'tests', 'fixtures')
BASE = f'http://localhost:{PORT}/'

PROFILE_MOCK = "Question types\n- Single answer, some multiple answer.\n\nDepth\n- Applying rules to a case.\n\nWording style\n- Short setup, then a question.\n\nFrequent topics\n- Leverage and WACC."
calls = []  # every request to the faked Claude API


def fake_claude(route):
    req = route.request
    body = req.post_data_json or {}
    system = body.get('system', '') or ''
    user = ''.join(p.get('text', '') for m in body.get('messages', []) for p in (m['content'] if isinstance(m['content'], list) else [{'text': m['content']}]) if p.get('type') == 'text')
    beta = req.headers.get('anthropic-beta', '')
    calls.append({'system': system, 'user': user, 'beta': beta})
    if 'web-fetch' in beta:
        out = {'content': [{'type': 'web_fetch_tool_result', 'content': {'type': 'web_fetch_result', 'content': {'title': 'Sample exam page', 'source': {'type': 'text', 'data': 'Q1 Which formula gives WACC? Q2 Select two drivers of leverage.'}}}}]}
    elif 'You study sample exams' in system:
        out = {'content': [{'type': 'text', 'text': PROFILE_MOCK}]}
    elif 'multiple-choice questions' in system:
        qs = {'questions': [
            {'card': 1, 'question': 'Q-single-gen', 'options': ['a', 'b', 'c', 'd'], 'correct': 1, 'explanation': 'e'},
            {'card': 1, 'question': 'Q-multi-gen. Select two.', 'options': ['a', 'b', 'c', 'd', 'e'], 'correct': [0, 3], 'explanation': 'e'},
        ]}
        out = {'content': [{'type': 'text', 'text': json.dumps(qs)}]}
    elif 'learning path' in system:
        out = {'content': [{'type': 'text', 'text': json.dumps({'outline': [
            {'title': 'Cost concepts', 'modules': ['Fixed and variable costs', 'Contribution margin']},
            {'title': 'Decision making', 'modules': ['Break-even analysis', 'Make or buy']},
        ]})}]}
    elif 'flashcards' in system:
        out = {'content': [{'type': 'text', 'text': json.dumps({'cards': [{'front': 'F?', 'back': 'B'}]})}]}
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
            ctx = browser.new_context(viewport={'width': 1200, 'height': 900})
            page = ctx.new_page()
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'Failed to load resource' not in m.text and 'supabase' not in m.text.lower() else None)
            page.route('https://api.anthropic.com/**', lambda r: r.fulfill(status=204, headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*'}) if r.request.method == 'OPTIONS' else fake_claude(r))
            page.route('**/*supabase.co/**', lambda r: r.abort())

            page.goto(BASE)
            page.wait_for_selector('#view')
            time.sleep(0.8)
            ev = lambda js, arg=None: page.evaluate(js, arg)
            ev("""async () => { const S = await import('./js/store.js'); await S.saveSettings({ provider: 'claude', claudeKey: 'sk-test' }); }""")

            # ---------- PL-300 starter profile ----------
            seeded = ev("""async () => {
              const S = await import('./js/store.js'); const M = await import('./js/model.js');
              const t = await M.createPl300Topic('2026-12-23');
              const old = await S.put('topics', { id: 'old-pl300', name: 'Old PL-300', template: 'pl300', createdAt: new Date().toISOString() });
              const changed = await M.seedExamProfiles();
              const a = S.get('topics', t.id).examProfile, b = S.get('topics', 'old-pl300').examProfile;
              await M.setExamProfile('old-pl300', { text: '' });
              const again = await M.seedExamProfiles();
              return { newHas: !!a?.text, oldHas: !!b?.text, changed, again, cleared: S.get('topics', 'old-pl300').examProfile.text === '' };
            }""")
            check(seeded['newHas'], 'new PL-300 topic gets the starter profile')
            check(seeded['oldHas'] and seeded['changed'], 'existing PL-300 topic without profile is seeded')
            check(seeded['cleared'] and not seeded['again'], 'a profile you cleared does not come back')
            ev("""async () => { const S = await import('./js/store.js'); const M = await import('./js/model.js'); for (const t of S.all('topics')) await M.deleteTopic(t.id); }""")

            # ---------- generic topic with two cards ----------
            ids = ev("""async () => {
              const S = await import('./js/store.js'); const M = await import('./js/model.js');
              const t = await M.createTopic({ name: 'Corporate Finance', goal: 'Pass the finance exam' });
              const c = await M.addConcept(t.id, null, 'Capital structure');
              const k1 = await M.addManualCard(c, { type: 'flashcard', front: 'What is WACC?', back: 'Weighted average cost of capital' });
              const k2 = await M.addManualCard(c, { type: 'flashcard', front: 'What drives leverage?', back: 'Debt share of financing' });
              return { t: t.id, c: c.id, k: [k1.id, k2.id] };
            }""")
            tid, cid = ids['t'], ids['c']

            # ---------- prompts without a profile ----------
            ev("""async (ids) => { const AI = await import('./js/ai.js'); const S = await import('./js/store.js');
              const t = S.get('topics', ids.t);
              await AI.makeCards({ topic: t, path: ['Capital structure'], concept: S.get('concepts', ids.c), text: 'WACC text', depth: 'exam' });
              await AI.generateQuiz({ topic: t, scope: 'x', cards: [{ id: 'k', conceptId: ids.c, concept: 'Capital structure', front: 'F', back: 'B' }], count: 2 }); }""", ids)
            check(not any('Exam profile of the real exam' in c['system'] for c in calls), 'no profile text in prompts when the topic has no profile')
            calls.clear()

            # ---------- new topic from documents ----------
            page.goto(BASE + '#today')
            page.goto(BASE + '#new')
            page.wait_for_selector('#nt-drop')
            page.fill('input[name=name]', 'Managerial Accounting')
            page.fill('input[name=deadline]', '2027-03-01')
            page.set_input_files('#nt-files', [FX + '/lecture.pptx', FX + '/notes.md', FX + '/exam.pdf', FX + '/syllabus.docx'])
            page.wait_for_selector('.nt-file:nth-child(4)')
            rows = {r.inner_text().split('\n')[0].strip(): r for r in page.query_selector_all('.nt-file')}
            kind = lambda name: page.eval_on_selector(f'.nt-file:has-text("{name}") .nt-kind .on', 'b => b.dataset.kind')
            check(kind('lecture.pptx') == 'material' and kind('notes.md') == 'material', 'slides and notes are taken as script')
            check(kind('exam.pdf') == 'exam', 'a file named exam is taken as an exam')
            check(kind('syllabus.docx') == 'other', 'a syllabus is taken as the outline')
            check('3 p.' in page.inner_text('.nt-file:has-text("lecture.pptx")'), 'PowerPoint is read into slides in the browser')
            check(' p.' in page.inner_text('.nt-file:has-text("exam.pdf")'), 'PDF text is read in the browser')
            page.click('.nt-file:has-text("notes.md") [data-kind=exam]')
            check(kind('notes.md') == 'exam', 'one tap changes the kind of a file')
            page.click('.nt-file:has-text("notes.md") [data-kind=material]')
            check(page.input_value('input[name=name]') == 'Managerial Accounting', 'the name stays while files are added')
            calls.clear()
            page.click('#build')
            page.wait_for_selector('#ol')
            sent = calls[-1]
            check('Cost accounting basics' in sent['user'], 'slide titles go to the outline call')
            check('Break-even' in sent['user'], 'the exam text is used for wording')
            check('Fixed and variable costs' in sent['user'] or 'Syllabus' in sent['user'], 'the syllabus goes in full')
            check('Fixed vs variable costs' not in sent['user'], 'slide bodies are left out, only titles are sent')
            check(len(calls) == 1, 'one call builds the whole path')
            check('Cost concepts' in page.input_value('#ol') and '- Break-even analysis' in page.input_value('#ol'), 'the path comes back as editable text')
            page.fill('#ol', page.input_value('#ol') + chr(10) + '- Extra module')
            page.click('#make')
            page.wait_for_selector('.tree')
            made = ev("""async () => { const S = await import('./js/store.js');
              const t = S.all('topics').find((x) => x.name === 'Managerial Accounting');
              const cs = S.all('concepts').filter((c) => c.topicId === t.id);
              const sn = S.all('snippets').filter((c) => c.topicId === t.id);
              return { deadline: t.deadline, titles: cs.map((c) => c.title), buckets: sn.map((s) => s.bucket).sort(), slides: (sn.find((s) => s.title === 'lecture.pptx') || {}).sections.length };
            }""")
            check(made['deadline'] == '2027-03-01', 'the exam date is kept')
            check('Break-even analysis' in made['titles'] and 'Extra module' in made['titles'], 'edits to the path are used')
            check(made['buckets'] == ['exam', 'material', 'material', 'other'], 'all four documents stay with the topic')
            check(made['slides'] == 3, 'the slides are stored section by section for later')
            ev("""async () => { const S = await import('./js/store.js'); const M = await import('./js/model.js');
              const t = S.all('topics').find((x) => x.name === 'Managerial Accounting'); if (t) await M.deleteTopic(t.id); }""")

            # ---------- profile editor ----------
            page.goto(BASE + f'#topic-{tid}')
            page.wait_for_selector('#topic-menu')
            page.click('#topic-menu')
            check('not set' in page.inner_text('#open-profile'), 'menu tells you there is no profile yet')
            page.click('#open-profile')
            page.wait_for_selector('#profile-text')
            check(page.input_value('#profile-text') == '', 'profile box starts empty')
            check(page.is_visible('#profile-src'), 'sample box is open when there is no profile')
            page.fill('#profile-src', 'SAMPLE-EXAM-TEXT Q1 which of the following ...')
            page.click('#profile-make')
            page.wait_for_function("document.querySelector('#profile-text').value.length > 0")
            check(page.input_value('#profile-text') == PROFILE_MOCK, 'AI draft lands in the editable box')
            c = calls[-1]
            check('You study sample exams' in c['system'] and 'SAMPLE-EXAM-TEXT' in c['user'], 'sample text goes to the profile prompt')
            check('Current profile' not in c['user'], 'first sample has no existing profile to merge')
            check(page.input_value('#profile-src') == '', 'sample box is cleared after reading')
            page.screenshot(path='/tmp/profile-modal.png')
            # edit by hand, then save
            page.fill('#profile-text', PROFILE_MOCK + '\n- Edited by hand.')
            page.click('#tf button.primary')
            page.wait_for_selector('#modal', state='detached')
            saved = ev("""async (id) => { const S = await import('./js/store.js'); return S.get('topics', id).examProfile; }""", tid)
            check(saved['text'].endswith('Edited by hand.') and len(saved['sources']) == 1, 'edited profile is saved with its source')
            page.wait_for_selector('#topic-menu')
            page.click('#topic-menu')
            check('on' in page.inner_text('#open-profile'), 'menu shows the profile is on')
            page.keyboard.press('Escape')

            # second sample as a link: merges into the existing profile
            page.click('#topic-menu')
            page.click('#open-profile')
            page.wait_for_selector('#profile-text')
            check('Edited by hand' in page.input_value('#profile-text'), 'profile is shown for editing')
            page.fill('#profile-src', 'https://example.com/exam-2024')
            page.click('#profile-make')
            page.wait_for_function("document.querySelector('#profile-msg').textContent.includes('Profile written')")
            c = calls[-1]
            check('Sample exam page' in c['user'] and 'Current profile' in c['user'] and 'Edited by hand' in c['user'], 'link is loaded and merged with the current profile')
            check('Merge what the new material shows' in c['system'], 'merge instruction is in the prompt')
            page.click('#cancel')
            saved2 = ev("""async (id) => { const S = await import('./js/store.js'); return S.get('topics', id).examProfile; }""", tid)
            check(saved2['text'] == saved['text'], 'cancel does not change the saved profile')

            # ---------- prompts with a profile ----------
            calls.clear()
            res = ev("""async (ids) => { const AI = await import('./js/ai.js'); const S = await import('./js/store.js'); const M = await import('./js/model.js');
              const t = S.get('topics', ids.t);
              const cards = [{ id: 'k', conceptId: ids.c, concept: 'Capital structure', front: 'F', back: 'B' }];
              await AI.makeCards({ topic: t, path: ['Capital structure'], concept: S.get('concepts', ids.c), text: 'WACC text', depth: 'exam' });
              const qs = await AI.generateQuiz({ topic: t, scope: 'x', cards, count: 2 });
              await M.addQuizQuestions(t.id, qs);
              return qs; }""", ids)
            cardsPrompt = next(c for c in calls if 'flashcards' in c['system'])
            quizPrompt = next(c for c in calls if 'multiple-choice questions' in c['system'])
            check('Leverage and WACC' in cardsPrompt['system'] and 'worth a card' in cardsPrompt['system'], 'card prompt carries the profile (depth)')
            check('Leverage and WACC' in quizPrompt['system'] and 'profile wins' in quizPrompt['system'], 'question prompt carries the profile')
            check('share of multiple-answer' in quizPrompt['user'], 'question prompt asks for the multiple-answer share')
            check(len(res) == 2 and res[1].get('correctSet') == [0, 3] and res[0].get('correctSet') is None, 'multiple-answer question is parsed and saved')

            # ---------- daily session with a multiple-answer question ----------
            # bring the knowledge cards into the review state with the real scheduler, due in the future
            ev("""async (ids) => { const S = await import('./js/store.js'); const R = await import('./js/srs.js');
              const future = new Date(Date.now() + 5 * 864e5).toISOString();
              for (const id of ids.k) {
                let srs = R.newSrs(new Date(Date.now() - 20 * 864e5)); let day = 20;
                for (let i = 0; i < 8 && srs.state !== 2; i++) { srs = R.rate(srs, 3, new Date(Date.now() - day-- * 864e5)).srs; }
                await S.put('cards', { ...S.get('cards', id), srs: { ...srs, due: future } });
              } }""", ids)
            page.goto(BASE + f'#study-{tid}')
            page.wait_for_selector('.study-card')
            seen = {'single': 0, 'multi': 0}
            for _ in range(4):
                page.wait_for_selector('.mc-opt:not([disabled]), .study-done')
                if not page.query_selector('.study-card'):
                    break
                multi = page.query_selector('.study-card .chip:has-text("Multiple answers")') is not None
                text = page.inner_text('.question')
                if multi:
                    seen['multi'] += 1
                    check(page.is_disabled('#check'), 'multi: Check is disabled until you pick something')
                    page.click('.mc-opt:has-text("a")', timeout=3000) if False else None
                    opts = page.query_selector_all('.mc-opt')
                    labels = [o.inner_text().replace('\n', ' ') for o in opts]
                    # correct are texts 'a' and 'd' (indexes 0 and 3). Pick only 'a' first: not right.
                    first = [o for o in opts if o.inner_text().strip().split('\n')[1:2] == ['a']][0]
                    if seen['multi'] == 2:  # second multi question: pick both correct ones and check with the keyboard
                        first.click()
                        [o for o in page.query_selector_all('.mc-opt') if o.inner_text().strip().split('\n')[1:2] == ['d']][0].click()
                        page.screenshot(path='/tmp/study-multi.png')
                        page.keyboard.press('Space')
                        check('Correct.' in page.inner_text('.feedback'), 'multi: both correct options give Correct (checked with Space)')
                        page.keyboard.press('Space')  # continue
                        continue
                    first.click()
                    check('picked' in page.get_attribute('.mc-opt >> nth=0', 'class') or any('picked' in (o.get_attribute('class') or '') for o in page.query_selector_all('.mc-opt')), 'multi: a picked option is marked')
                    page.click('#check')
                    check('Not quite' in page.inner_text('.feedback'), 'multi: one of two correct is wrong')
                    check(len(page.query_selector_all('.mc-opt.right')) == 2, 'multi: both correct options are shown after checking')
                    page.click('#continue')
                else:
                    seen['single'] += 1
                    opts = page.query_selector_all('.mc-opt')
                    good = [o for o in opts if o.inner_text().strip().split('\n')[1:2] == ['b']][0]
                    good.click()
                    check('Correct.' in page.inner_text('.feedback'), 'single: right answer is correct at once')
                    page.click('#continue')
            check(seen['single'] >= 1 and seen['multi'] >= 1, f'session had both question kinds {seen}')

            # ---------- a correct answer is asked once, a wrong one comes back ----------
            ev("""async (ids) => { const M = await import('./js/model.js');
              await M.addQuizQuestions(ids.t, [
                { conceptId: ids.c, front: 'Q-once-A', options: ['a', 'b', 'c', 'd'], correct: 1, explanation: 'e' },
                { conceptId: ids.c, front: 'Q-once-B', options: ['a', 'b', 'c', 'd'], correct: 1, explanation: 'e' }]); }""", ids)
            page.goto(BASE + '#today')
            page.goto(BASE + f'#study-{tid}')
            page.wait_for_selector('.study-card')
            asked = []
            for _ in range(8):
                page.wait_for_selector('.mc-opt:not([disabled]), .study-done')
                if not page.query_selector('.study-card'):
                    break
                q = page.inner_text('.question').strip()
                if page.query_selector('.study-card .chip:has-text("Multiple answers")'):
                    # a multiple-answer question from before may be due again: answer it right and move on
                    for letter in ('a', 'd'):
                        [o for o in page.query_selector_all('.mc-opt') if o.inner_text().strip().split('\n')[1:2] == [letter]][0].click()
                    page.click('#check'); page.click('#continue')
                    continue
                asked.append(q)
                wrong_now = q.startswith('Q-once-B') and asked.count(q) == 1
                letter = 'a' if wrong_now else 'b'
                [o for o in page.query_selector_all('.mc-opt') if o.inner_text().strip().split('\n')[1:2] == [letter]][0].click()
                page.click('#continue')
            check(asked.count('Q-once-A') == 1, f'a correct single-choice question is asked once ({asked})')
            check(asked.count('Q-once-B') == 2, f'a wrong single-choice question comes back once more ({asked})')
            ev("""async () => { const S = await import('./js/store.js'); const M = await import('./js/model.js');
              await M.deleteCards(S.all('cards').filter((c) => String(c.front).startsWith('Q-once-')).map((c) => c.id)); }""")

            # ---------- mock exam ----------
            ev("""async (ids) => { const M = await import('./js/model.js');
              const mk = (n, multi) => ({ conceptId: ids.c, front: (multi ? 'Q-multi-' : 'Q-single-') + n, options: ['ok1', 'bad1', 'ok2', 'bad2', 'bad3'], correct: multi ? 0 : 0, ...(multi ? { correctSet: [0, 2] } : {}), explanation: 'because' });
              await M.addQuizQuestions(ids.t, [mk(1, false), mk(2, false), mk(3, false), mk(4, true), mk(5, true)]); }""", ids)
            page.goto(BASE + f'#exam-{tid}')
            page.wait_for_selector('#start-full')
            check('follow your exam profile' in page.inner_text('.page-head'), 'mock page says questions follow the profile')
            page.click('#start-full')
            page.wait_for_selector('.exam .mc')
            total = int(page.inner_text('.study-top .sub').split(' of ')[1])
            check(total == 7, f'mock has all 7 questions (got {total})')
            wrong_done = {'multi': False, 'single': False}
            for i in range(total):
                q = page.inner_text('.question')
                multi = page.query_selector('.exam .chip:has-text("Multiple answers")') is not None
                def click(label):
                    page.click(f'.mc-opt:has(span:text-is("{label}"))')
                if multi:
                    if q.startswith('Q-multi-gen'):  # generated multi question, correct are a and d
                        click('a'); click('d')
                    elif not wrong_done['multi']:
                        wrong_done['multi'] = True
                        click('ok1')  # only one of two -> wrong
                    else:
                        click('ok1'); click('ok2')
                        check(len(page.query_selector_all('.mc-opt.picked')) == 2, 'exam multi: two picks stay selected')
                        click('ok2')  # toggle off, then on again
                        check(len(page.query_selector_all('.mc-opt.picked')) == 1, 'exam multi: clicking again deselects')
                        click('ok2')
                else:
                    if q.startswith('Q-single-gen'):
                        click('b')
                    elif not wrong_done['single']:
                        wrong_done['single'] = True
                        click('bad1')  # wrong
                    else:
                        click('ok1')
                    check(len(page.query_selector_all('.mc-opt.picked')) == 1, 'exam single: exactly one pick')
                if i < total - 1:
                    page.click('#next')
            page.click('#next')  # Review answers
            page.click('[data-yes]')
            page.wait_for_selector('.exam-result')
            head = page.inner_text('.result-head')
            check('5 of 7 right' in head, f'result counts multiple answers all-or-nothing ({head.splitlines()[1] if len(head.splitlines()) > 1 else head})')
            misses = page.inner_text('.exam-result')
            check('Right: ok1 · ok2' in misses and 'Your answer: ' in misses, 'misses list shows all correct options')
            stored = ev("""async (id) => { const S = await import('./js/store.js'); return S.get('topics', id).mocks.at(-1); }""", tid)
            check(stored['n'] == 7 and stored['right'] == 5, 'mock result is saved')

            # ---------- card editor keeps multiple answers ----------
            page.goto(BASE + f'#concept-{cid}')
            def open_scenarios():
                if page.get_attribute('details:has-text("Scenario questions")', 'open') is None:
                    page.click('details:has-text("Scenario questions") summary')
                page.wait_for_selector('.card-row .opts')
            open_scenarios()
            multi_card = ev("""async (id) => { const S = await import('./js/store.js'); return S.all('cards').find((c) => c.front === 'Q-multi-4').id; }""", tid)
            page.click(f'[data-edit-card="{multi_card}"]')
            page.wait_for_selector('#cf')
            ticked = page.query_selector_all('#cf input[name=correct]:checked')
            check(len(ticked) == 2, 'editor shows both correct options ticked')
            page.click('#cf button.primary')
            page.wait_for_selector('#cf', state='detached')
            after = ev("""async (id) => { const S = await import('./js/store.js'); const c = S.get('cards', id); return { correct: c.correct, set: c.correctSet }; }""", multi_card)
            check(after['set'] == [0, 2], 'saving the editor keeps the multiple-answer set')
            open_scenarios()
            page.click(f'[data-edit-card="{multi_card}"]')
            page.wait_for_selector('#cf')
            page.uncheck('#cf input[name=correct][value="2"]')
            page.click('#cf button.primary')
            page.wait_for_selector('#cf', state='detached')
            after = ev("""async (id) => { const S = await import('./js/store.js'); const c = S.get('cards', id); return { correct: c.correct, set: c.correctSet }; }""", multi_card)
            check(after['set'] is None and after['correct'] == 0, 'unticking down to one makes it a single-answer question')

            check(not errors, 'no console or page errors' + (': ' + '; '.join(errors[:3]) if errors else ''))
            browser.close()
    finally:
        srv.send_signal(signal.SIGTERM)
    print('\nFAILED: %d' % check.failed if check.failed else '\nALL PASSED')
    sys.exit(1 if check.failed else 0)


if __name__ == '__main__':
    main()
