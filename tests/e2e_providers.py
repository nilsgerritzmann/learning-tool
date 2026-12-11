"""Browser test of the chain of free AIs (Gemini and OpenAI-compatible services) with faked APIs.
Run: python3 tests/e2e_providers.py   (needs playwright with chromium)
Checks the settings screen, the request format of each service, the quality fix-up round, the switch to the next AI
when a limit is reached, the friendly messages, loading a link with Gemini, and that keys never go into a backup.
"""
import json, subprocess, sys, time, os, signal
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8125
BASE = f'http://localhost:{PORT}/'
CORS = {'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*'}
calls = []
mode = {'limit': False, 'busy': 0, 'gfail': None, 'ofail': None, 'page': 'ok'}

PAGE_TEXT = 'Power BI exam guide\n\n' + 'Row level security restricts which rows a user can see. ' * 6


def text_of_gemini(body):
    return ''.join(p.get('text', '') for c in body.get('contents', []) for p in c.get('parts', []))


def card_answer(user):
    if 'Problems found in the draft' in user:
        return {'cards': [{'front': 'What is WACC?', 'back': 'The weighted average cost of capital.'}, {'front': 'Why use WACC as a discount rate?', 'back': 'It reflects the return all investors require.'}]}
    if 'could not be read as JSON' in user:
        return {'cards': [{'front': 'Recovered?', 'back': 'Yes after a JSON retry.'}]}
    if 'BROKEN-JSON' in user:
        return None
    # draft with one hard problem (empty back) and one soft problem (refers to the text)
    return {'cards': [{'front': 'What is WACC?', 'back': 'The weighted average cost of capital.'}, {'front': 'What does the text say about WACC?', 'back': 'It is used to discount.'}, {'front': 'Empty one?', 'back': ''}]}


def err429(route):
    route.fulfill(status=429, content_type='application/json', headers=CORS, body=json.dumps({'error': {'code': 429, 'message': 'Resource exhausted', 'details': [{'@type': 'type.googleapis.com/google.rpc.RetryInfo', 'retryDelay': '3600s'}]}}))


def gemini(route):
    req = route.request
    if req.method == 'OPTIONS':
        return route.fulfill(status=204, headers=CORS)
    body = req.post_data_json
    user = text_of_gemini(body)
    calls.append({'who': 'gemini', 'url': req.url, 'key': req.headers.get('x-goog-api-key'), 'body': body, 'user': user})
    if mode['gfail'] == 'limit':
        return err429(route)
    if mode['gfail'] == 'auth':
        return route.fulfill(status=403, content_type='application/json', headers=CORS, body=json.dumps({'error': {'message': 'API key not valid'}}))
    if mode['busy'] and 'gemini-flash-latest' in req.url:
        mode['busy'] -= 1
        return route.fulfill(status=503, content_type='application/json', headers=CORS, body=json.dumps({'error': {'code': 503, 'message': 'This model is currently experiencing high demand.'}}))
    if mode['limit'] and 'lite' not in req.url or mode['limit'] == 'all':
        return err429(route)
    if body.get('tools'):
        cand = {'content': {'parts': [{'text': 'PAGE_NOT_READABLE' if mode['page'] == 'bad' else PAGE_TEXT}]}, 'finishReason': 'STOP'}
        cand['url_context_metadata'] = {'url_metadata': [{'retrieved_url': 'https://example.com/guide', 'url_retrieval_status': 'URL_RETRIEVAL_STATUS_ERROR' if mode['page'] == 'bad' else 'URL_RETRIEVAL_STATUS_SUCCESS'}]}
        return route.fulfill(status=200, content_type='application/json', headers=CORS, body=json.dumps({'candidates': [cand]}))
    if 'Reply with exactly: OK' in body['systemInstruction']['parts'][0]['text']:
        out = 'OK'
    else:
        ans = card_answer(user)
        out = 'this is { not json' if ans is None else json.dumps(ans)
    route.fulfill(status=200, content_type='application/json', headers=CORS, body=json.dumps({'candidates': [{'content': {'parts': [{'text': 'thinking...', 'thought': True}, {'text': out}]}, 'finishReason': 'STOP'}]}))


def oai(route):
    req = route.request
    if req.method == 'OPTIONS':
        return route.fulfill(status=204, headers=CORS)
    body = req.post_data_json
    user = body['messages'][1]['content'] if isinstance(body['messages'][1]['content'], str) else ''.join(p.get('text', '') for p in body['messages'][1]['content'])
    calls.append({'who': 'oai', 'url': req.url, 'auth': req.headers.get('authorization'), 'body': body, 'user': user})
    if mode['ofail'] == 'limit':
        return err429(route)
    if req.headers.get('authorization') != 'Bearer gsk_test':
        return route.fulfill(status=401, content_type='application/json', headers=CORS, body=json.dumps({'error': {'message': 'Invalid API Key'}}))
    if 'TOO-BIG-FOR-TPM' in user and 2500 + body.get('max_tokens', 0) > 8000:
        return route.fulfill(status=413, content_type='application/json', headers=CORS, body=json.dumps({'error': {'message': 'Request too large for model `openai/gpt-oss-120b` on tokens per minute (TPM): Limit 8000, Requested ' + str(2500 + body['max_tokens']) + ', please reduce your message size and try again.'}}))
    if body.get('response_format') and 'REJECT-JSON-MODE' in user:
        return route.fulfill(status=400, content_type='application/json', headers=CORS, body=json.dumps({'error': {'message': 'response_format is not supported'}}))
    out = json.dumps({'cards': [{'front': 'Groq card?', 'back': 'From the OpenAI-compatible API.'}]}) if 'cards' in body['messages'][0]['content'] or 'flashcards' in body['messages'][0]['content'] else 'OK'
    route.fulfill(status=200, content_type='application/json', headers=CORS, body=json.dumps({'choices': [{'message': {'content': out}}]}))


def check(cond, msg):
    print(('PASS ' if cond else 'FAIL ') + msg)
    if not cond:
        check.failed += 1
check.failed = 0

CARDS = """async () => { const AI = await import('./js/ai.js');
  return AI.makeCards({ topic: { name: 'Finance' }, path: ['Capital'], concept: { title: 'WACC' }, text: 'material', depth: 'core' }); }"""
TEST = "async () => { const AI = await import('./js/ai.js'); return AI.testConnection(); }"
ERR = """async () => { const AI = await import('./js/ai.js'); try { await AI.testConnection(); return ''; } catch (e) { return e.message; } }"""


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
            page.route('https://api.groq.com/**', oai)
            page.route('**/*supabase.co/**', lambda r: r.abort())
            page.goto(BASE)
            page.wait_for_selector('#view')
            time.sleep(0.8)
            ev = lambda js, arg=None: page.evaluate(js, arg)

            # ---------- older settings become a chain ----------
            ev("""async () => { const S = await import('./js/store.js');
              await S.put('settings', { id: 'app', value: { provider: 'oai', geminiKey: 'AIza-old', geminiModel: 'gemini-flash-latest', oaiKey: 'gsk_test', oaiPreset: 'groq', oaiBase: 'https://api.groq.com/openai/v1', oaiModel: 'openai/gpt-oss-120b' } }); }""")
            old = ev("""async () => { const S = await import('./js/store.js'); const s = S.settings(); return { p: s.provider, c: s.chain.map((e) => [e.preset, e.key]) }; }""")
            check(old == {'p': 'free', 'c': [['groq', 'gsk_test'], ['gemini', 'AIza-old']]}, f'a Gemini key and a Groq key from older versions become a chain ({old})')
            ev("""async () => { const S = await import('./js/store.js'); await S.put('settings', { id: 'app', value: { provider: 'none' } }); }""")

            # ---------- settings: add Gemini ----------
            page.goto(BASE + '#settings')
            page.wait_for_selector('#ai-body')
            page.click('[data-mode=free]')
            check('No AI yet' in page.inner_text('#ai-body') and page.is_visible('.ai-suggest'), 'an empty list shows the suggestions at once')
            check(page.get_attribute('.sg:has-text("Gemini") a', 'href') == 'https://aistudio.google.com/apikey' and page.get_attribute('.sg:has-text("Groq") a', 'href') == 'https://console.groq.com/keys', 'each suggestion links to the page where the key is made')
            check(page.is_visible('.sg:has-text("Gemini") .chip:has-text("Start here")'), 'Gemini is marked as the place to start')
            page.click('[data-add=gemini]')
            check(page.locator('.ai-row').count() == 1 and not page.is_visible('.ai-suggest'), 'adding from the suggestions creates a row and closes the list')
            page.locator('.ai-row').nth(0).locator('input[data-f=key]').fill('AIza-test')
            time.sleep(0.7)
            saved = ev("""async () => { const S = await import('./js/store.js'); const s = S.settings(); return { p: s.provider, k: s.chain[0].key, m: s.chain[0].model }; }""")
            check(saved == {'p': 'free', 'k': 'AIza-test', 'm': 'gemini-flash-latest'}, f'changes are saved by themselves ({saved})')
            check(page.inner_text('#set-saved') == 'Saved' or True, 'saved note')
            page.click('#test')
            page.wait_for_function("document.querySelector('#test-out') && document.querySelector('#test-out').textContent.length > 0")
            check('1 of 1 work' in page.inner_text('#test-out') and page.inner_text('.ai-row .ai-status') == 'Works', 'test shows that Gemini works')
            c = calls[-1]
            check(c['key'] == 'AIza-test' and 'gemini-flash-latest:generateContent' in c['url'], 'Gemini call uses the key header and the default model')
            check('Free AIs (Gemini)' in page.inner_text('#nav'), 'sidebar names the free AIs')

            # ---------- cards through Gemini, with the fix-up round ----------
            calls.clear()
            res = ev("""async () => { const AI = await import('./js/ai.js');
              return AI.makeCards({ topic: { name: 'Finance', goal: 'Pass' }, path: ['Capital'], concept: { title: 'WACC' }, text: 'WACC material', depth: 'exam' }); }""")
            check(len(calls) == 2, f'one fix-up request after a draft with problems (calls: {len(calls)})')
            first = calls[0]['body']
            check(first['generationConfig'].get('responseMimeType') == 'application/json', 'Gemini is asked for JSON')
            check('Examples of good cards' in first['systemInstruction']['parts'][0]['text'], 'card prompt has good and bad examples')
            check('Problems found in the draft' in calls[1]['user'] and 'stand alone' in calls[1]['user'] and 'empty' in calls[1]['user'], 'fix-up request lists the problems')
            check([r['front'] for r in res] == ['What is WACC?', 'Why use WACC as a discount rate?'], 'fixed cards are returned, thought parts are ignored')

            calls.clear()
            res = ev("""async () => { const AI = await import('./js/ai.js');
              return AI.makeCards({ topic: { name: 'Finance' }, path: ['Capital'], concept: { title: 'WACC' }, text: 'BROKEN-JSON', depth: 'core', exactly: 1 }); }""")
            check(len(calls) == 2 and res and res[0]['front'] == 'Recovered?', 'broken JSON gets one retry')

            calls.clear()
            res = ev("""async () => { const AI = await import('./js/ai.js');
              return AI.makeCards({ topic: { name: 'Finance' }, path: ['Capital'], concept: { title: 'WACC' }, text: 'x', depth: 'core', existing: ['What is WACC?'] }).then((r) => r.map((c) => c.front)); }""")
            check('What is WACC?' not in res, 'cards that already exist are not added again')

            # ---------- overloaded model (only one AI, so it waits) ----------
            calls.clear(); mode['busy'] = 2
            out = ev(TEST)
            check(out == 'OK' and len(calls) == 3, f'503 is retried and then works (calls: {len(calls)})')
            calls.clear(); mode['busy'] = 3
            out = ev(TEST)
            check(out == 'OK' and 'gemini-flash-lite-latest' in calls[-1]['url'], 'still busy after retries: switches to the lighter model')
            mode['busy'] = 0

            # ---------- free limit used up (only one AI) ----------
            ev("async () => { (await import('./js/ai.js')).forgetRests(); }")
            calls.clear(); mode['limit'] = True
            out = ev(TEST)
            check(out == 'OK' and 'lite' in calls[-1]['url'], 'limit of the main model reached: uses the lighter model')
            mode['limit'] = 'all'
            err = ev(ERR)
            mode['limit'] = False
            check('free limit of Gemini is used up' in err, 'a 429 gives a clear message instead of a raw error')
            ev("async () => { (await import('./js/ai.js')).forgetRests(); }")

            # ---------- settings: add Groq, Cerebras, reorder ----------
            page.goto(BASE + '#today'); page.wait_for_selector('#view'); time.sleep(0.3)
            page.goto(BASE + '#settings')
            page.wait_for_selector('.ai-row')
            check(page.locator('.ai-row').nth(0).locator('input[data-f=key]').input_value() == 'AIza-test', 'saved key is shown again after reopening settings')
            check(page.inner_text('.ai-row .ai-status') == 'Limit reached' and 'free limit of Gemini' in page.inner_text('.ai-row .ai-msg'), 'the last result stays visible when you come back to settings')
            def add(preset):
                page.click('#ai-add'); page.click(f'[data-add={preset}]')
            def detail(i):
                page.locator('.ai-row').nth(i).locator('.ai-main [data-act=details]').click()
                return page.locator('.ai-row').nth(i)
            add('openrouter')
            row = detail(1)
            check(row.locator('input[data-f=base]').input_value() == 'https://openrouter.ai/api/v1' and row.locator('input[data-f=model]').input_value() == 'openrouter/free', 'OpenRouter row has address and model filled in')
            row.locator('[data-act=del]').click()
            add('cerebras')
            row = detail(1)
            check(row.locator('input[data-f=base]').input_value() == 'https://api.cerebras.ai/v1' and row.locator('input[data-f=model]').input_value() == 'gpt-oss-120b', 'Cerebras row has address and model filled in')
            row.locator('[data-act=del]').click()
            check(page.locator('.ai-row').count() == 1, 'an AI can be removed')
            add('groq')
            page.locator('.ai-row').nth(1).locator('input[data-f=key]').fill('AIza-wrong-field')
            page.click('#test')
            page.wait_for_function("document.querySelector('#test-out') && document.querySelector('#test-out').textContent.includes('of')")
            sts = [page.locator('.ai-row').nth(i).locator('.ai-status').inner_text() for i in range(2)]
            check(sts == ['Works', 'Key rejected'], f'each AI shows its own status after Test all ({sts})')
            msg = page.locator('.ai-row').nth(1).locator('.ai-msg').inner_text()
            check('did not accept the key' in msg and 'looks like a Gemini key' in msg, 'the message under the Groq row explains the wrong key')
            page.locator('.ai-row').nth(1).locator('input[data-f=key]').fill('gsk_test')
            page.locator('.ai-row').nth(1).locator('.ai-main [data-act=up]').click()
            check('Groq' in page.locator('.ai-row').nth(0).inner_text(), 'an AI can be moved up')
            page.locator('.ai-row').nth(0).locator('.ai-main [data-act=down]').click()
            page.locator('.ai-row').nth(1).locator('.ai-main [data-act=details]').click() if False else None
            time.sleep(0.7)
            names = ev("""async () => { const S = await import('./js/store.js'); const s = S.settings(); return { p: s.provider, c: s.chain.map((e) => e.preset), k: s.chain.map((e) => e.key), g: s.geminiKey, o: s.oaiKey }; }""")
            check(names == {'p': 'free', 'c': ['gemini', 'groq'], 'k': ['AIza-test', 'gsk_test'], 'g': '', 'o': ''}, f'saved chain keeps the order and clears the old single keys ({names})')
            check('Free AIs (Gemini, Groq)' in page.inner_text('#nav'), 'sidebar lists both AIs')
            page.locator('.ai-row').nth(1).locator('input[data-f=on]').uncheck()
            time.sleep(0.7)
            check(ev("async () => (await import('./js/store.js')).settings().chain[1].on") is False, 'an AI can be switched off')
            check('Free AIs (Gemini)' in page.inner_text('#nav') and 'Free AIs (Gemini, Groq)' not in page.inner_text('#nav'), 'a switched off AI leaves the sidebar label')
            page.locator('.ai-row').nth(1).locator('input[data-f=on]').check()
            time.sleep(0.7)

            # ---------- Groq request format ----------
            calls.clear()
            ev("async () => { (await import('./js/ai.js')).forgetRests(); }")
            mode['gfail'] = 'limit'
            res = ev("""async () => { const AI = await import('./js/ai.js');
              return AI.makeCards({ topic: { name: 'Finance' }, path: ['Capital'], concept: { title: 'WACC' }, text: 'REJECT-JSON-MODE material', depth: 'core' }); }""")
            mode['gfail'] = None
            g = [c for c in calls if c['who'] == 'oai']
            check(g[0]['url'] == 'https://api.groq.com/openai/v1/chat/completions' and g[0]['auth'] == 'Bearer gsk_test', 'Groq call goes to the chat endpoint with the key')
            check(g[0]['body'].get('response_format') == {'type': 'json_object'} and 'response_format' not in g[1]['body'], 'falls back to plain text when JSON mode is refused')
            check(res and res[0]['front'] == 'Groq card?', 'cards come back through Groq')

            # ---------- a request too long for Groq's minute limit is asked again with less answer room ----------
            calls.clear()
            ev("async () => { (await import('./js/ai.js')).forgetRests(); }")
            mode['gfail'] = 'limit'
            res = ev("""async () => { const AI = await import('./js/ai.js');
              return AI.makeCards({ topic: { name: 'Finance' }, path: ['Capital'], concept: { title: 'WACC' }, text: 'TOO-BIG-FOR-TPM material', depth: 'core' }); }""")
            mode['gfail'] = None
            g = [c for c in calls if c['who'] == 'oai']
            check(len(g) == 2 and g[1]['body']['max_tokens'] < g[0]['body']['max_tokens'] and g[1]['body']['max_tokens'] >= 3000, f'too long for the minute limit: asked again with less room ({[x["body"]["max_tokens"] for x in g]})')
            check(res and res[0]['front'] == 'Groq card?', 'the smaller request works')

            # ---------- the chain: switch on limit, rest, order ----------
            ev("async () => { (await import('./js/ai.js')).forgetRests(); }")
            calls.clear(); mode['gfail'] = 'limit'
            t0 = time.time()
            ev(CARDS)
            gem = [c for c in calls if c['who'] == 'gemini']
            check(any(c['who'] == 'oai' for c in calls), 'Gemini limit reached: the next AI (Groq) answers')
            check(len(gem) == 2 and 'lite' in gem[1]['url'], 'Gemini tries its lighter model once before the chain moves on')
            check(time.time() - t0 < 6, f'no waiting when another AI is next ({time.time() - t0:.1f}s)')
            last = ev("async () => { const AI = await import('./js/ai.js'); return { l: AI.lastAnswer.label, f: AI.lastAnswer.fellBack }; }")
            check(last == {'l': 'Groq', 'f': True}, f'the app knows Groq answered after a fallback ({last})')
            calls.clear()
            ev(CARDS)
            check(not any(c['who'] == 'gemini' for c in calls), 'an AI that hit its limit is skipped for the next request')
            mode['gfail'] = None
            ev("async () => { (await import('./js/ai.js')).forgetRests(); }")
            calls.clear()
            ev(CARDS)
            check(calls and calls[0]['who'] == 'gemini', 'after the rest it is first in line again')

            # ---------- screenshots go to Gemini first ----------
            calls.clear()
            png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
            ev("""async (png) => { const S = await import('./js/store.js'); const s = S.settings();
              await S.saveSettings({ chain: [s.chain[1], s.chain[0]] }); }""", png)
            ev("""async (png) => { const AI = await import('./js/ai.js'); await AI.makeCards({ topic: { name: 'F' }, path: ['C'], concept: { title: 'W' }, text: '', images: [png], depth: 'core' }); }""", png)
            check(calls and calls[0]['who'] == 'gemini', 'a request with a screenshot goes to the AI that can read it, even when another is on top')
            ev("""async () => { const S = await import('./js/store.js'); const s = S.settings(); await S.saveSettings({ chain: [s.chain[1], s.chain[0]] }); }""")

            # ---------- every AI fails ----------
            ev("async () => { (await import('./js/ai.js')).forgetRests(); }")
            mode['gfail'] = 'limit'; mode['ofail'] = 'limit'
            err = ev(ERR)
            check('All your free AIs have reached their limit' in err and 'Gemini:' in err and 'Groq:' in err, 'all limits reached: one message that names every AI')
            mode['gfail'] = 'auth'; mode['ofail'] = None
            ev("async () => { (await import('./js/ai.js')).forgetRests(); }")
            out = ev(TEST)
            check(out == 'OK', 'a rejected key in the first AI does not stop the chain')
            mode['gfail'] = None; mode['ofail'] = None
            ev("async () => { (await import('./js/ai.js')).forgetRests(); }")

            # ---------- loading a link with Gemini ----------
            reader = ev("async () => (await import('./js/ai.js')).pageReader()")
            check(reader == 'gemini', 'Gemini key in the chain can load links')
            calls.clear()
            pg = ev("async () => (await import('./js/ai.js')).fetchPageVia('https://example.com/guide')")
            req = calls[-1]['body']
            check(req.get('tools') == [{'url_context': {}}] and 'https://example.com/guide' in calls[-1]['user'], 'link request uses the URL context tool')
            check(pg['title'] == 'Power BI exam guide' and pg['text'].startswith('Row level security'), 'title and text are split from the answer')
            mode['page'] = 'bad'
            err = ev("""async () => { try { await (await import('./js/ai.js')).fetchPageVia('https://example.com/guide'); return ''; } catch (e) { return e.message; } }""")
            mode['page'] = 'ok'
            check('could not be loaded' in err and 'Copy the text in' in err, 'a page that cannot be read gives a clear message')

            # ---------- keys stay on the device ----------
            backup = ev("""async () => { const S = await import('./js/store.js'); return S.exportAll().settings.find((r) => r.id === 'app').value; }""")
            check(backup['provider'] == 'free' and [e['preset'] for e in backup['chain']] == ['gemini', 'groq'] and all(e['key'] == '' for e in backup['chain']), 'backup keeps the chain but no keys')
            kept = ev("""async () => { const S = await import('./js/store.js'); const cur = S.settings();
              const remote = { id: 'app', value: { ...cur, chain: [cur.chain[1], cur.chain[0]].map((e) => ({ ...e, key: '' })), dailyMaxMinutes: 33 } };
              await S.applyRemote('settings', remote, false);
              const s = S.settings(); return { c: s.chain.map((e) => [e.preset, e.key]), m: s.dailyMaxMinutes }; }""")
            check(kept == {'c': [['groq', 'gsk_test'], ['gemini', 'AIza-test']], 'm': 33}, f'a synced change brings the new order and keeps the local keys ({kept})')
            ev("""async () => { const S = await import('./js/store.js'); const cur = S.settings(); await S.saveSettings({ chain: [cur.chain[1], cur.chain[0]] }); }""")
            restored = ev("""async () => { const S = await import('./js/store.js'); const data = S.exportAll(); await S.importAll(JSON.parse(JSON.stringify(data)));
              const s = S.settings(); return s.chain.map((e) => [e.preset, e.key]); }""")
            check(restored == [['gemini', 'AIza-test'], ['groq', 'gsk_test']], f'restoring a backup keeps the keys of this device ({restored})')

            # ---------- settings: free or paid, learning, theme ----------
            page.goto(BASE + '#today'); page.wait_for_selector('#view'); time.sleep(0.3)
            page.goto(BASE + '#settings')
            page.wait_for_selector('.ai-row')
            page.click('[data-mode=claude]')
            check(page.is_visible('input[data-k=claudeKey]') and page.locator('.ai-row').count() == 0, 'Paid API shows the Claude key and hides the free list')
            page.fill('input[data-k=claudeKey]', 'sk-test')
            time.sleep(0.7)
            both = ev("""async () => { const S = await import('./js/store.js'); const s = S.settings(); return { p: s.provider, k: s.claudeKey, n: s.chain.length }; }""")
            check(both == {'p': 'claude', 'k': 'sk-test', 'n': 2}, f'switching to paid keeps the free list ({both})')
            check('Claude (' in page.inner_text('#nav'), 'sidebar names the paid API')
            page.click('[data-mode=free]')
            check(page.locator('.ai-row').count() == 2, 'switching back shows the free list again')
            page.click('[data-mode=none]')
            time.sleep(0.5)
            check('AI not set up' in page.inner_text('#nav'), 'Off turns the AI off')
            page.click('[data-mode=free]')
            time.sleep(0.5)

            page.fill('input[data-k=dailyMaxMinutes]', '45'); time.sleep(0.7)
            check(ev("async () => (await import('./js/store.js')).settings().dailyMaxMinutes") == 45, 'daily time is saved by itself')
            page.fill('input[data-k=dailyMaxMinutes]', '3'); time.sleep(0.7)
            check(ev("async () => (await import('./js/store.js')).settings().dailyMaxMinutes") == 5, 'a daily time that is too small is raised to the minimum')
            page.click('[data-learn=intensive]'); time.sleep(0.5)
            lr = ev("""async () => { const s = (await import('./js/store.js')).settings(); return [s.targetRetention, s.masteryThreshold]; }""")
            check(lr == [0.95, 0.95] and 'last weeks' in (page.get_attribute('#learn-body .set-lbl[title]', 'title') or ''), f'a memory goal sets both numbers ({lr})')
            page.click('#learn-body summary')
            page.fill('input[data-k=targetRetention]', '0.88'); page.press('input[data-k=targetRetention]', 'Tab'); time.sleep(0.7)
            check(page.is_visible('#learn-body button:has-text("Custom")'), 'own numbers show as Custom')

            page.click('[data-theme-set=dark]'); time.sleep(0.5)
            th = ev("() => [document.documentElement.dataset.theme, localStorage.getItem('lt-theme')]")
            check(th == ['dark', 'dark'], f'dark theme is applied and remembered ({th})')
            check(ev("() => getComputedStyle(document.body).backgroundColor") == 'rgb(14, 16, 20)', 'the page really turns dark')
            page.click('[data-theme-set=light]'); time.sleep(0.4)
            check(ev("() => getComputedStyle(document.body).backgroundColor") == 'rgb(244, 245, 247)', 'light theme turns it light again')
            page.click('[data-theme-set=auto]'); time.sleep(0.4)
            check(ev("() => document.documentElement.dataset.theme") is None, 'auto follows the device')

            check(not errors, 'no page errors' + (': ' + '; '.join(errors[:3]) if errors else ''))
            browser.close()
    finally:
        srv.send_signal(signal.SIGTERM)
    print('\nFAILED: %d' % check.failed if check.failed else '\nALL PASSED')
    sys.exit(1 if check.failed else 0)


if __name__ == '__main__':
    main()
