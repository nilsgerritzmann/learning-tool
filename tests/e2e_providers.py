"""Browser test of the free AI providers (Gemini and OpenAI-compatible) with faked APIs.
Run: python3 tests/e2e_providers.py   (needs playwright with chromium)
Checks the settings screen, the request format of each provider, the quality fix-up round,
the friendly message when a free limit is used up, and that keys never go into a backup.
"""
import json, subprocess, sys, time, os, signal
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8125
BASE = f'http://localhost:{PORT}/'
CORS = {'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*'}
calls = []
mode = {'limit': False, 'busy': 0}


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


def gemini(route):
    req = route.request
    if req.method == 'OPTIONS':
        return route.fulfill(status=204, headers=CORS)
    body = req.post_data_json
    user = text_of_gemini(body)
    calls.append({'who': 'gemini', 'url': req.url, 'key': req.headers.get('x-goog-api-key'), 'body': body, 'user': user})
    if mode['busy'] and 'gemini-flash-latest' in req.url:
        mode['busy'] -= 1
        return route.fulfill(status=503, content_type='application/json', headers=CORS, body=json.dumps({'error': {'code': 503, 'message': 'This model is currently experiencing high demand.'}}))
    if mode['limit'] and 'lite' not in req.url or mode['limit'] == 'all':
        return route.fulfill(status=429, content_type='application/json', headers=CORS, body=json.dumps({'error': {'code': 429, 'message': 'Resource exhausted', 'details': [{'@type': 'type.googleapis.com/google.rpc.RetryInfo', 'retryDelay': '3600s'}]}}))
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

            # ---------- settings: Gemini ----------
            page.goto(BASE + '#settings')
            page.wait_for_selector('#sf')
            page.check('input[name=provider][value=gemini]')
            check(page.is_visible('input[name=geminiKey]') and not page.is_visible('input[name=claudeKey]'), 'Gemini fields show, Claude fields hide')
            page.fill('input[name=geminiKey]', 'AIza-test')
            page.click('#test')
            page.wait_for_function("document.querySelector('#test-out').textContent.length > 0")
            check('Works' in page.inner_text('#test-out'), 'test connection works with Gemini')
            c = calls[-1]
            check(c['key'] == 'AIza-test' and 'gemini-flash-latest:generateContent' in c['url'], 'Gemini call uses the key header and the default model')
            check('Gemini (gemini-flash-latest)' in page.inner_text('#nav'), 'sidebar names the provider')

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

            # ---------- overloaded model ----------
            calls.clear(); mode['busy'] = 2
            out = ev("async () => { const AI = await import('./js/ai.js'); return AI.testConnection(); }")
            check(out == 'OK' and len(calls) == 3, f'503 is retried and then works (calls: {len(calls)})')
            calls.clear(); mode['busy'] = 3
            out = ev("async () => { const AI = await import('./js/ai.js'); return AI.testConnection(); }")
            check(out == 'OK' and 'gemini-flash-lite-latest' in calls[-1]['url'], 'still busy after retries: switches to the lighter model')
            mode['busy'] = 0

            # ---------- free limit used up ----------
            calls.clear(); mode['limit'] = True
            out = ev("async () => { const AI = await import('./js/ai.js'); return AI.testConnection(); }")
            check(out == 'OK' and 'lite' in calls[-1]['url'], 'limit of the main model reached: uses the lighter model')
            mode['limit'] = 'all'
            err = ev("""async () => { const AI = await import('./js/ai.js'); try { await AI.testConnection(); return ''; } catch (e) { return e.message; } }""")
            mode['limit'] = False
            check('free limit of Gemini is used up' in err, 'a 429 gives a clear message instead of a raw error')

            # ---------- settings: Groq (OpenAI-compatible) ----------
            page.goto(BASE + '#settings')
            page.wait_for_selector('#sf')
            page.check('input[name=provider][value=oai]')
            page.select_option('select[name=oaiPreset]', 'openrouter')
            check(page.input_value('input[name=oaiBase]') == 'https://openrouter.ai/api/v1' and page.input_value('input[name=oaiModel]') == 'openrouter/free', 'choosing a service fills address and model')
            page.select_option('select[name=oaiPreset]', 'groq')
            check('console.groq.com' in page.inner_text('#oai-hint'), 'hint links to the free key page')
            page.fill('input[name=oaiKey]', 'AIza-wrong-field')
            ev("() => { document.querySelector('#test-out').textContent = ''; }")
            page.click('#test')
            page.wait_for_function("document.querySelector('#test-out').textContent.length > 0")
            check('did not accept the key' in page.inner_text('#test-out') and 'looks like a Gemini key' in page.inner_text('#test-out'), 'a rejected key explains that it is a Gemini key in the Groq field')
            page.fill('input[name=oaiKey]', 'gsk_test')
            page.click('#sf button.primary')
            time.sleep(0.3)
            calls.clear()
            res = ev("""async () => { const AI = await import('./js/ai.js');
              return AI.makeCards({ topic: { name: 'Finance' }, path: ['Capital'], concept: { title: 'WACC' }, text: 'REJECT-JSON-MODE material', depth: 'core' }); }""")
            check(calls[0]['url'] == 'https://api.groq.com/openai/v1/chat/completions' and calls[0]['auth'] == 'Bearer gsk_test', 'Groq call goes to the chat endpoint with the key')
            check(calls[0]['body'].get('response_format') == {'type': 'json_object'} and 'response_format' not in calls[1]['body'], 'falls back to plain text when JSON mode is refused')
            check(res and res[0]['front'] == 'Groq card?', 'cards come back through Groq')
            check('Groq (openai/gpt-oss-120b)' in page.inner_text('#nav'), 'sidebar names Groq')

            # ---------- keys stay on the device ----------
            backup = ev("""async () => { const S = await import('./js/store.js'); return S.exportAll().settings.find((r) => r.id === 'app').value; }""")
            check(backup['geminiKey'] == '' and backup['oaiKey'] == '' and backup['provider'] == 'oai', 'backup has no keys but keeps the choice')
            kept = ev("""async () => { const S = await import('./js/store.js');
              const remote = { id: 'app', value: { ...S.settings(), geminiKey: '', oaiKey: '', dailyMaxMinutes: 33 } };
              await S.applyRemote('settings', remote, false);
              const s = S.settings(); return { g: s.geminiKey, o: s.oaiKey, m: s.dailyMaxMinutes }; }""")
            check(kept == {'g': 'AIza-test', 'o': 'gsk_test', 'm': 33}, 'a synced change from another device keeps the local keys')

            check(not errors, 'no page errors' + (': ' + '; '.join(errors[:3]) if errors else ''))
            browser.close()
    finally:
        srv.send_signal(signal.SIGTERM)
    print('\nFAILED: %d' % check.failed if check.failed else '\nALL PASSED')
    sys.exit(1 if check.failed else 0)


if __name__ == '__main__':
    main()
