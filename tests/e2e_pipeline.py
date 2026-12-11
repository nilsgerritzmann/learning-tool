"""Browser test of the script-to-cards pipeline (js/pipeline.js, tools/karten-test.html) with a faked Gemini.
Run: python3 tests/e2e_pipeline.py   (needs playwright with chromium and reportlab)
The fake Gemini answers each step, but leaves out a slide when classifying and a slide and a question when
writing cards, so the test sees the code catch the gaps, ask again and fill them.
"""
import json, os, re, subprocess, sys, tempfile, time
from playwright.sync_api import sync_playwright
from reportlab.lib.pagesizes import landscape, A4
from reportlab.pdfgen import canvas

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8127
BASE = f'http://localhost:{PORT}/'
CORS = {'access-control-allow-origin': '*', 'access-control-allow-headers': '*'}
calls = []
fails = 0


def check(ok, what):
    global fails
    print(('ok   ' if ok else 'FAIL ') + what)
    if not ok:
        fails += 1


def make_pdfs(folder):
    script = os.path.join(folder, 'skript.pdf')
    c = canvas.Canvas(script, pagesize=landscape(A4))
    topics = ['Agenda', 'Zeitraumbezogenheit', 'Stochastizitaet', 'Kollektivbildung', 'Beispiel Provinzial', 'Schwankungsrueckstellung', 'Combined Ratio', 'Literatur']
    for i, t in enumerate(topics, 1):
        c.setFont('Helvetica-Bold', 20); c.drawString(40, 520, t)
        c.setFont('Helvetica', 12)
        for k in range(8):
            c.drawString(60, 480 - k * 22, f'Punkt {k + 1} zu {t}: die Rueckstellung wird fuer die Periode gebildet und ist nicht frei waehlbar.')
        c.showPage()
    c.save()
    exam = os.path.join(folder, 'fragen.pdf')
    c = canvas.Canvas(exam, pagesize=A4)
    c.setFont('Helvetica', 12)
    c.drawString(40, 800, 'Vorlesung Rechnungslegung')
    c.drawString(40, 780, 'a) Unter welchen Voraussetzungen wird eine Schwankungsrueckstellung gebildet?')
    c.drawString(40, 760, 'b) Wie berechnet sich die Combined Ratio?')
    c.drawString(40, 740, 'c) Was ist Solvency II?')
    c.showPage(); c.save()
    return script, exam


def slides_in(text):
    return sorted({int(x) for x in re.findall(r'=== Folie (\d+) ===', text)})


def answer(prompt):
    step = re.search(r'# Schritt (\d)', prompt).group(1)
    n_calls = sum(1 for c in calls if c == step)
    calls.append(step)
    if step == '1':
        n = int(re.search(r'Gesamtzahl Folien: (\d+)', prompt).group(1))
        return {'chapters': [{'chapter_id': 'K1', 'title': 'Rechnungslegung', 'first_slide': 1, 'last_slide': 4}, {'chapter_id': 'K2', 'title': 'Kennzahlen', 'first_slide': 5, 'last_slide': n}]}
    if step == '2':
        return {'questions': [
            {'local_no': 'a', 'text': 'Unter welchen Voraussetzungen wird eine Schwankungsrückstellung gebildet?', 'kind': 'wissen', 'topic_hint': 'Rechnungslegung', 'points': None},
            {'local_no': 'b', 'text': 'Wie berechnet sich die Combined Ratio?', 'kind': 'erklaeren', 'topic_hint': 'Rechnungslegung', 'points': None},
            {'local_no': 'c', 'text': 'Was ist Solvency II?', 'kind': 'wissen', 'topic_hint': '', 'points': None}]}
    if step == '3':
        return {'assignments': [
            {'qid': 'E1-a', 'chapter_ids': ['K2'], 'slides': [6], 'in_script': True, 'note': ''},
            {'qid': 'E1-b', 'chapter_ids': ['K2'], 'slides': [7], 'in_script': True, 'note': ''},
            {'qid': 'E1-c', 'chapter_ids': [], 'slides': [], 'in_script': False, 'note': 'kommt im Skript nicht vor'}]}
    if step == '4':
        a, b = map(int, re.search(r'\(Folien (\d+) bis (\d+)\)', prompt).groups())
        out = []
        for s in range(a, b + 1):
            if s in (1, 8):
                out.append({'slide': s, 'decision': 'ueberspringen', 'skip_reason': 'titel_gliederung' if s == 1 else 'literatur_ende', 'topic': '', 'question_ids': []})
            elif s == 5:
                out.append({'slide': s, 'decision': 'ueberspringen', 'skip_reason': 'unternehmensbeispiel', 'topic': 'Beispiel', 'question_ids': []})
            else:
                out.append({'slide': s, 'decision': 'karte', 'topic': f'Thema {s}', 'question_ids': []})
        if a == 1 and n_calls == 0:
            out = [x for x in out if x['slide'] != 3]  # first try forgets slide 3
        return {'slides': out}
    if step == '5':
        kid = re.search(r'card_key fortlaufend: (\S+)-01', prompt).group(1)
        nums = [s for s in slides_in(prompt) if s not in (7,)]  # leaves out slide 7 and its question
        cards = [{'card_key': f'{kid}-{i + 1:02d}', 'chapter_label': 'Rechnungslegung', 'question': f'Was zeigt Folie {s}?', 'back': f'→ Kern von Folie {s}\n- Punkt eins\n- Punkt zwei',
                  'image_slide': None, 'source_slides': [s], 'question_ids': ['E1-a'] if s == 6 else [], 'derived': False} for i, s in enumerate(nums)]
        return {'cards': cards, 'not_covered': []}
    if step == '6':
        missing = re.search(r'Folien ohne Karte: ([^\n]*)', prompt).group(1)
        nums = [int(x) for x in re.findall(r'\d+', missing)]
        q = re.findall(r'(E1-[a-z])', re.search(r'Fragen ohne Karte: ([^\n]*)', prompt).group(1))
        new = [{'card_key': 'K2-L1', 'chapter_label': 'Kennzahlen', 'question': 'Welche Kennzahl zeigt Verlust im Versicherungsgeschäft?', 'back': '→ Combined Ratio = (Schäden + Kosten) / Beiträge\nInterpretation:\n- > 100% Verlust',
                'image_slide': 7, 'source_slides': nums or [7], 'question_ids': q, 'derived': False}] if (nums or q) else []
        return {'new_cards': new, 'extended_cards': [], 'not_covered': []}
    if step == '7':
        keys = re.findall(r'"card_key":"([^"]+)"', prompt)
        return {'checks': [{'card_key': k, 'verdict': 'korrigiert' if i == 0 else 'ok', 'unsupported_lines': [], 'corrected_question': None, 'corrected_back': '→ korrigierter Kern' if i == 0 else None, 'reason': 'Zahl angepasst' if i == 0 else ''} for i, k in enumerate(keys)]}
    if step == '8':
        qids = re.findall(r'"qid":"(E1-[a-z])"', prompt)
        return {'results': [{'qid': q, 'required_points': ['x'], 'covered_points': ['x'], 'missing_points': [], 'covering_card_keys': []} for q in dict.fromkeys(qids)]}
    if step == '9':
        return {'decision': 'beide_behalten', 'merged_card': None, 'reason': 'verschieden'}
    raise Exception('unknown step ' + step)


def gemini(route):
    req = route.request
    if req.method == 'OPTIONS':
        return route.fulfill(status=204, headers=CORS)
    body = req.post_data_json or {}
    text = ''.join(p.get('text', '') for c in body.get('contents', []) for p in c.get('parts', []) if 'text' in p)
    out = json.dumps(answer(text), ensure_ascii=False)
    route.fulfill(status=200, content_type='application/json', headers=CORS, body=json.dumps({'candidates': [{'content': {'parts': [{'text': out}]}, 'finishReason': 'STOP'}]}))


def main():
    srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT), '--directory', ROOT, '--bind', '127.0.0.1'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    tmp = tempfile.mkdtemp()
    script, exam = make_pdfs(tmp)
    try:
        time.sleep(0.8)
        with sync_playwright() as p:
            b = p.chromium.launch()
            page = b.new_page()
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.route('https://generativelanguage.googleapis.com/**', gemini)
            page.goto(BASE)
            page.wait_for_selector('#view')
            page.evaluate("""async () => { const S = await import('./js/store.js'); await S.saveSettings({ provider: 'free', chain: [{ id: 'g', preset: 'gemini', key: 'AIza-test', model: 'gemini-flash-latest', on: true }] }); }""")
            page.goto(BASE + 'tools/karten-test.html')
            page.wait_for_function("document.querySelector('#hint').textContent.length > 0")
            check('Gemini' in page.inner_text('#hint'), 'the test page sees the AI from the app settings')
            page.set_input_files('#f-skript', script)
            page.set_input_files('#f-katalog', exam)
            page.select_option('#kurstyp', 'vorlesungsreihe_praxis')
            page.click('#start')
            page.wait_for_function("document.querySelector('#status').textContent.startsWith('Fertig') || document.querySelector('#status').textContent.startsWith('Fehler')", timeout=120000)
            status = page.inner_text('#status')
            check(status.startswith('Fertig'), f'the run finishes ({status})')
            job = page.evaluate("JSON.parse(localStorage.getItem('lt-pipeline-job'))")
            log = '\n'.join(job['log'])
            check(job['stage'] == 'done', 'the job is marked done')
            check(len(job['slides']) == 8, 'all 8 pages are read as slides')
            check(calls.count('4') == 3, f'classifying: chapter 1 is asked again because slide 3 was missing ({calls.count("4")} calls)')
            check('04_folien_klassifizieren: ok nach 1 Korrektur' in log, 'the log shows the correction')
            k1 = job['work']['K1']; k2 = job['work']['K2']
            check(3 in k1['keep'] and 1 not in k1['keep'], 'slide 3 is kept, the agenda is skipped')
            check(5 not in k2['keep'] and 8 not in k2['keep'], 'company example and literature are skipped')
            check(any(c['card_key'] == 'K2-L1' and 7 in c['source_slides'] and 'E1-b' in c['question_ids'] for c in k2['cards']), 'the gap fill adds a card for slide 7 and question b')
            check(k2['missingSlides'] == [] and k2['missingQids'] == [], 'no slide and no question is left without a card')
            check(any(c.get('corrected') and c['back'] == '→ korrigierter Kern' for c in k1['cards']), 'the fact check correction is applied')
            check('06_luecken_fuellen' in log and '07_faktencheck' in log and '08_abdeckungstest' in log, 'gap fill, fact check and coverage ran')
            text = page.inner_text('#out')
            check('Frage nicht im Skript' in text and 'E1-c' in text, 'the review lists the question that is not in the script')
            check('Welche Kennzahl zeigt Verlust' in text and 'nachgefüllt' in text, 'the review shows the filled card with its mark')
            page.wait_for_timeout(800)
            src = page.eval_on_selector('img.slide', 'el => el.src')
            check(src.startswith('data:image/jpeg'), 'the slide picture of the card is rendered from the PDF')
            sent_imgs = page.evaluate("1")
            # gold comparison
            gold = os.path.join(tmp, 'gold.json')
            json.dump({'folien': [1, 8], 'cards': [{'question': 'Welche Kennzahl zeigt Verlust im Versicherungsgeschäft?', 'back': 'Combined Ratio'}, {'question': 'Was ist Solvency II?', 'back': 'Aufsicht'}]}, open(gold, 'w'))
            page.set_input_files('#gold', gold)
            page.wait_for_selector('#cmp table')
            check('1 von 2' in page.inner_text('#cmp'), 'the gold comparison finds the matching card and not the other')
            check(not errors, f'no page errors {errors}')
            b.close()
    finally:
        srv.terminate()
    print('\nall ok' if not fails else f'\n{fails} failed')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
