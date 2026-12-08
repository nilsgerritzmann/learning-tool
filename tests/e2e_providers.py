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
            page.wait_for_selector('#sf')
            page.check('input[name=provider][value=free]')
            check(page.is_visible('#chain') and not page.is_visible('input[name=claudeKey]'), 'chain shows, Claude fields hide')
            check('No free AI yet' in page.inner_text('#chain'), 'empty chain explains what to do')
            page.select_option('#chain-add', 'gemini'); page.click('#chain-add-btn')
            page.fill('.chain-row[data-i="0"] input[data-f=key]', 'AIza-test')
            check(page.input_value('.chain-row[data-i="0"] input[data-f=model]') == 'gemini-flash-latest', 'Gemini row has the default model')
            page.click('#test')
            page.wait_for_function("document.querySelector('#test-out').textContent.length > 0")
            check('Gemini' in page.inner_text('#test-out') and 'works' in page.inner_text('#test-out'), 'test connection works with Gemini')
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
            page.goto(BASE + '#settings')
            page.wait_for_selector('#sf')
            check(page.input_value('.chain-row[data-i="0"] input[data-f=key]') == 'AIza-test', 'saved key is shown again after reopening settings')
            page.select_option('#chain-add', 'openrouter'); page.click('#chain-add-btn')
            check(page.input_value('.chain-row[data-i="1"] input[data-f=base]') == 'https://openrouter.ai/api/v1' and page.input_value('.chain-row[data-i="1"] input[data-f=model]') == 'openrouter/free', 'OpenRouter row has address and model filled in')
            page.click('.chain-row[data-i="1"] [data-act=del]')
            page.select_option('#chain-add', 'cerebras'); page.click('#chain-add-btn')
            check(page.input_value('.chain-row[data-i="1"] input[data-f=base]') == 'https://api.cerebras.ai/v1' and page.input_value('.chain-row[data-i="1"] input[data-f=model]') == 'gpt-oss-120b', 'Cerebras row has address and model filled in')
            page.click('.chain-row[data-i="1"] [data-act=del]')
            page.select_option('#chain-add', 'groq'); page.click('#chain-add-btn')
            check('console.groq.com' in page.inner_text('.chain-row[data-i="1"]'), 'row links to the free key page')
            page.fill('.chain-row[data-i="1"] input[data-f=key]', 'AIza-wrong-field')
            ev("() => { document.querySelector('#test-out').textContent = ''; }")
            page.click('#test')
            page.wait_for_function("document.querySelector('#test-out').textContent.length > 0")
            out = page.inner_text('#test-out')
            check('Gemini' in out and 'works' in out and 'did not accept the key' in out and 'looks like a Gemini key' in out, 'test shows one line per AI and explains the wrong key in the Groq row')
            page.fill('.chain-row[data-i="1"] input[data-f=key]', 'gsk_test')
            page.click('.chain-row[data-i="1"] [data-act=up]')
            check('1. Groq' in page.inner_text('.chain-row[data-i="0"]') and '2. Gemini' in page.inner_text('.chain-row[data-i="1"]'), 'an AI can be moved up')
            page.click('.chain-row[data-i="0"] [data-act=down]')
            page.click('#sf button.primary')
            time.sleep(0.3)
            names = ev("""async () => { const S = await import('./js/store.js'); const s = S.settings(); return { p: s.provider, c: s.chain.map((e) => e.preset), g: s.geminiKey, o: s.oaiKey }; }""")
            check(names == {'p': 'free', 'c': ['gemini', 'groq'], 'g': '', 'o': ''}, f'saved chain keeps the order and clears the old single keys ({names})')
            check('Free AIs (Gemini, Groq)' in page.inner_text('#nav'), 'sidebar lists both AIs')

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

            check(not errors, 'no page errors' + (': ' + '; '.join(errors[:3]) if errors else ''))
            browser.close()
    finally:
        srv.send_signal(signal.SIGTERM)
    print('\nFAILED: %d' % check.failed if check.failed else '\nALL PASSED')
    sys.exit(1 if check.failed else 0)


if __name__ == '__main__':
    main()
