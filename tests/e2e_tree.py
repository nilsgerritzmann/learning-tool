"""Browser test of New topic with one lecture script: knowledge tree, edited tree text, topic with pages and concepts,
material sorted by pages, and cards that name their concept. Gemini is faked.
Run: python3 tests/e2e_tree.py   (needs playwright with chromium and reportlab)
"""
import json, os, re, subprocess, sys, tempfile, time
from playwright.sync_api import sync_playwright
from reportlab.lib.pagesizes import landscape, A4
from reportlab.pdfgen import canvas

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8129
BASE = f'http://localhost:{PORT}/'
CORS = {'access-control-allow-origin': '*', 'access-control-allow-headers': '*'}
seen = []
images_sent = []
fails = 0


def check(ok, what):
    global fails
    print(('ok   ' if ok else 'FAIL ') + what)
    if not ok:
        fails += 1


def make_pdf(folder):
    path = os.path.join(folder, 'script.pdf')
    c = canvas.Canvas(path, pagesize=landscape(A4))
    pages = [('Rechnungslegung', 'Titel'), ('Agenda', '1 Besonderheiten 2 Rueckstellungen'),
             ('Besonderheiten', 'Zeitraumbezogenheit: Beitrag und Leistung fallen auseinander'),
             ('Besonderheiten', 'Stochastizitaet: Hoehe und Zeitpunkt ungewiss'),
             ('Rueckstellungen', 'Schwankungsrueckstellung glaettet die Schadenbelastung'),
             ('Rueckstellungen', 'Beitragsueberträge grenzen Beitraege periodengerecht ab')]
    # the script comes as two files, pages 1-3 and 4-6: they are read as one script with pages 1-6
    path2 = os.path.join(folder, 'script2.pdf')
    for k, (t, body) in enumerate(pages):
        if k == 3:
            c.save()
            c = canvas.Canvas(path2, pagesize=landscape(A4))
        c.setFont('Helvetica-Bold', 20); c.drawString(40, 520, t)
        c.setFont('Helvetica', 12); c.drawString(60, 480, body)
        c.showPage()
    c.save()
    exam = os.path.join(folder, 'Fragenkatalog.pdf')
    c = canvas.Canvas(exam, pagesize=A4)
    c.setFont('Helvetica', 12)
    c.drawString(40, 800, 'a) Was bedeutet Zeitraumbezogenheit?')
    c.drawString(40, 780, 'b) Wozu dient die Schwankungsrueckstellung?')
    c.drawString(40, 760, 'c) Was ist Solvency II?')
    c.showPage(); c.save()
    return [path, path2], exam


def slides_in(text):
    return sorted({int(x) for x in re.findall(r'=== Folie (\d+) ===', text)})


def pipeline(user):
    step = re.search(r'# Schritt (\d)', user).group(1)
    seen.append('P' + step)
    if step == '2':
        return {'questions': [
            {'local_no': 'a', 'text': 'Was bedeutet Zeitraumbezogenheit?', 'kind': 'wissen', 'topic_hint': '', 'points': None},
            {'local_no': 'b', 'text': 'Wozu dient die Schwankungsrückstellung?', 'kind': 'wissen', 'topic_hint': '', 'points': None},
            {'local_no': 'c', 'text': 'Was ist Solvency II?', 'kind': 'wissen', 'topic_hint': '', 'points': None}]}
    if step == '3':
        return {'assignments': [
            {'qid': 'E1-a', 'chapter_ids': ['M1'], 'slides': [3], 'in_script': True, 'note': ''},
            {'qid': 'E1-b', 'chapter_ids': ['M2'], 'slides': [5], 'in_script': True, 'note': ''},
            {'qid': 'E1-c', 'chapter_ids': [], 'slides': [], 'in_script': False, 'note': 'nicht im Skript'}]}
    if step == '5':
        nums = slides_in(user)
        key = re.search(r'card_key fortlaufend: (\S+)-01', user).group(1)
        q = re.findall(r'"qid":"(E1-[a-z])"', user)
        concepts = re.findall(r'^- (.+)$', user.split('Konzepte dieses Abschnitts')[1].split('Folien (Text')[0], re.M)
        cards = []
        for i, n in enumerate(nums[:-1]):  # leaves the last page out on purpose
            cards.append({'card_key': f'{key}-{i + 1:02d}', 'chapter_label': 'X', 'question': f'Was steht auf Seite {n}?', 'back': f'→ Inhalt von Seite {n}\n- Punkt',
                          'image_slide': n if i == 0 else None, 'source_slides': [n], 'question_ids': q if i == 0 else [], 'derived': False, 'concept': concepts[i % len(concepts)] if concepts else ''})
        return {'cards': cards, 'not_covered': []}
    if step == '6':
        missing = [int(x) for x in re.findall(r'\d+', re.search(r'Folien ohne Karte: ([^\n]*)', user).group(1))]
        new = [{'card_key': 'L1', 'chapter_label': 'X', 'question': f'Was steht auf Seite {missing[0]}?', 'back': '→ nachgefüllt', 'image_slide': None, 'source_slides': missing, 'question_ids': [], 'derived': False, 'concept': ''}] if missing else []
        return {'new_cards': new, 'extended_cards': [], 'not_covered': []}
    if step == '7':
        keys = re.findall(r'"card_key":"([^"]+)"', user)
        return {'checks': [{'card_key': k, 'verdict': 'ok', 'unsupported_lines': [], 'corrected_question': None, 'corrected_back': None, 'reason': ''} for k in keys]}
    if step == '8':
        qids = list(dict.fromkeys(re.findall(r'"qid":"(E1-[a-z])"', user)))
        return {'results': [{'qid': q, 'required_points': ['x'], 'covered_points': ['x'], 'missing_points': [], 'covering_card_keys': []} for q in qids]}
    raise Exception('step ' + step)


def answer(system, user):
    if 'Pipeline' in system:
        return pipeline(user)
    if 'knowledge tree' in system:
        seen.append('tree')
        return {'tree': [
            {'title': 'Besonderheiten', 'sections': [{'title': 'Charakteristika', 'from': 3, 'to': 4, 'concepts': [{'title': 'Zeitraumbezogenheit', 'page': 3}, {'title': 'Stochastizitaet', 'page': 4}]}]},
            {'title': 'Rueckstellungen', 'sections': [{'title': 'Versicherungstechnische Rueckstellungen', 'from': 5, 'to': 6, 'concepts': [{'title': 'Schwankungsrueckstellung', 'page': 5}, {'title': 'Beitragsuebertraege', 'page': 6}]}]}]}
    if 'spaced-repetition flashcards' in system:
        seen.append(user)
        if 'Zeitraumbezogenheit' in user:
            return {'cards': [{'front': 'Was bedeutet Zeitraumbezogenheit?', 'back': 'Beitrag und Leistung fallen zeitlich auseinander.', 'concept': 'zeitraumbezogenheit'},
                              {'front': 'Was bedeutet Stochastizitaet?', 'back': 'Hoehe und Zeitpunkt des Schadens sind ungewiss.', 'concept': 'Etwas anderes'},
                              {'front': 'Was ist Versicherung?', 'back': 'Risikotransfer gegen Beitrag im Kollektiv.'}]}
        return {'cards': [{'front': 'Wozu dient die Schwankungsrueckstellung?', 'back': 'Sie glaettet die Schadenbelastung ueber die Jahre.', 'concept': 'Schwankungsrueckstellung'},
                          {'front': 'Wozu dienen Beitragsuebertraege?', 'back': 'Sie grenzen Beitraege periodengerecht ab.', 'concept': 'Beitragsuebertraege'},
                          {'front': 'Was ist eine Rueckstellung?', 'back': 'Eine Passivposition fuer ungewisse Verbindlichkeiten.', 'concept': 'Schwankungsrueckstellung'}]}
    return {'cards': []}


def gemini(route):
    req = route.request
    if req.method == 'OPTIONS':
        return route.fulfill(status=204, headers=CORS)
    body = req.post_data_json or {}
    system = ''.join(p.get('text', '') for p in (body.get('systemInstruction') or {}).get('parts', []))
    user = ''.join(p.get('text', '') for c in body.get('contents', []) for p in c.get('parts', []) if 'text' in p)
    imgs = sum(1 for c in body.get('contents', []) for p in c.get('parts', []) if 'inline_data' in p)
    if '# Schritt 5' in user:
        images_sent.append(imgs)
    out = json.dumps(answer(system, user), ensure_ascii=False)
    route.fulfill(status=200, content_type='application/json', headers=CORS, body=json.dumps({'candidates': [{'content': {'parts': [{'text': out}]}, 'finishReason': 'STOP'}]}))


def main():
    srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT), '--directory', ROOT, '--bind', '127.0.0.1'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    tmp = tempfile.mkdtemp()
    pdf, exam = make_pdf(tmp)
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
            ev = lambda js: page.evaluate(js)
            ev("""async () => { const S = await import('./js/store.js'); await S.saveSettings({ provider: 'free', chain: [{ id: 'g', preset: 'gemini', key: 'AIza-test', model: 'gemini-flash-latest', on: true }] }); }""")
            page.goto(BASE + '#new')
            page.wait_for_selector('#new-top')
            page.fill('input[name=name]', 'Versicherung')
            page.set_input_files('#nt-files', [*pdf, exam])
            page.wait_for_selector('.nt-file:nth-child(3)')
            check(page.eval_on_selector('.nt-file:has-text("Fragenkatalog") .nt-kind .on', 'b => b.dataset.kind') == 'exam', 'the question catalogue is taken as an exam')
            page.click('#build')
            page.wait_for_selector('#ol')
            check(seen == ['tree'], 'one script builds a knowledge tree, not the plain outline')
            text = page.input_value('#ol')
            check('## Charakteristika (p. 3–4)' in text and '- Zeitraumbezogenheit (p. 3)' in text, 'the tree is shown as text with pages')
            check('2 chapters, 2 sections and 4 concepts' in page.inner_text('body'), 'the counts are shown')
            # the person adds a concept and renames a section
            page.fill('#ol', text.replace('## Charakteristika (p. 3–4)', '## Charakteristika des Geschäfts (p. 3–4)').replace('- Stochastizitaet (p. 4)', '- Stochastizitaet (p. 4)\n- Kollektivbildung (p. 4)'))
            page.click('#make')
            page.wait_for_function("location.hash.startsWith('#topic-')", timeout=15000)
            for _ in range(90):
                done = ev("""async () => { const S = await import('./js/store.js'); return S.all('concepts').filter((c) => c.parentId && c.gen && c.gen.state === 'review').length; }""")
                if done >= 2:
                    break
                time.sleep(0.5)
            data = ev("""async () => { const S = await import('./js/store.js');
              const t = S.all('topics')[0];
              return { topic: { course: t.course, examKind: t.examKind, q: t.examQuestions },
                       concepts: S.all('concepts').map((c) => ({ id: c.id, title: c.title, parent: c.parentId, pages: c.pages || null, concepts: c.concepts || null, gen: c.gen || null })),
                       cards: S.all('cards').map((c) => ({ conceptId: c.conceptId, front: c.front, back: c.back, concept: c.concept, flags: c.flags, status: c.status })) }; }""")
            secs = [c for c in data['concepts'] if c['parent']]
            chs = [c for c in data['concepts'] if not c['parent']]
            check(len(chs) == 2 and len(secs) == 2, 'chapters and sections become nodes, concepts do not')
            parts = ev("async () => (await import('./js/store.js')).all('snippets').filter((x) => x.bucket === 'material').map((x) => [x.sections.length, x.parts])")
            check(len(parts) == 1 and parts[0][0] == 6 and [p['from'] for p in parts[0][1]] == [1, 4], f'two script files are kept as one script with pages 1-6 ({parts})')
            s1 = next((c for c in secs if c['title'] == 'Charakteristika des Geschäfts'), None)
            s2 = next((c for c in secs if c['title'] != 'Charakteristika des Geschäfts'), None)
            check(s1 is not None and s1['pages'] == [3, 4], 'the edited section keeps its pages, without them in the title')
            check(s1 and [k['title'] for k in s1['concepts']] == ['Zeitraumbezogenheit', 'Stochastizitaet', 'Kollektivbildung'], 'the concepts sit on the section, the added one included')
            check(data['topic']['course'] == 'hauptvorlesung_theorie' and data['topic']['examKind'] == 'wissen', 'the topic keeps course and exam kind')
            q = {x['qid']: x for x in (data['topic']['q'] or [])}
            check(set(q) == {'E1-a', 'E1-b', 'E1-c'}, 'the exam questions are read once and kept on the topic')
            check(q.get('E1-a', {}).get('moduleIds') == [s1['id']] and q.get('E1-b', {}).get('moduleIds') == [s2['id']], 'each question is assigned to its section')
            check(seen.count('P2') == 1 and seen.count('P3') == 1, 'questions are read and assigned only once for the topic')
            gen5 = [u for u in seen if u == 'P5']
            check(len(gen5) == 2 and not any(u == 'tree' for u in seen[1:]), 'each section is written by the pipeline')
            c1 = [c for c in data['cards'] if c['conceptId'] == s1['id']]
            fronts = ' '.join(c['front'] for c in c1)
            check('Seite 3' in fronts and 'Seite 4' in fronts and 'Seite 5' not in fronts, 'a section gets only its own pages')
            check(any(c['concept'] == 'Zeitraumbezogenheit' for c in c1), 'cards carry the concept of the section')
            check(any('filled' in (c['flags'] or []) for c in c1), 'the page the AI left out is filled and marked')
            check(c1 and all(c['front'].startswith('Was steht auf Seite') for c in c1), 'the front is the question alone; chapter and section show on the chip')
            check(all(c['status'] == 'draft' for c in data['cards']), 'the cards wait as drafts for the check')
            check(images_sent and all(n >= 1 for n in images_sent), f'slide pictures of thin slides go to Gemini ({images_sent})')
            imgs = ev("""async () => { const S = await import('./js/store.js'); return S.all('cards').filter((c) => c.image).map((c) => [c.image.slice(0, 15), c.imageOnBack, c.image.length]); }""")
            check(len(imgs) == 2 and all(i[0] == 'data:image/jpeg' and i[1] is True and i[2] < 400000 for i in imgs), f'a card with image_slide gets the slide picture on its answer side ({[(i[1], i[2]) for i in imgs]})')
            page.goto(BASE + '#review-' + s1['id'])
            page.wait_for_selector('.rv-row')
            check('Zeitraumbezogenheit' in page.inner_text('.rv-list') and 'added to close a gap' in page.inner_text('.rv-list'), 'the review shows concept and marks')
            page.click('#rv-save')
            time.sleep(0.8)
            tid = ev("async () => (await import('./js/store.js')).all('topics')[0].id")
            page.goto(BASE + '#exam-' + tid)
            page.wait_for_selector('#practise-exam')
            check('Past exam questions' in page.inner_text('#view') and 'PL-300' not in page.inner_text('#view'), 'the mock exam page offers the past exam questions, without the PL-300 pass mark')
            page.click('#practise-exam')
            page.wait_for_selector('#xq-show')
            seen_q = []
            for _ in range(2):
                q = page.inner_text('.xq-q')
                seen_q.append(q)
                page.click('#xq-show')
                txt = page.inner_text('#xq')
                if 'Zeitraumbezogenheit' in q:
                    check('Was steht auf Seite 3?' in txt, 'the answer shows the card written for this question')
                if page.is_enabled('#xq-next'):
                    page.click('#xq-next')
            check(len(set(seen_q)) == 2 and not any('Solvency' in x for x in seen_q), f'only questions the script answers are practised ({seen_q})')
            check(not errors, f'no page errors {errors}')
            b.close()
    finally:
        srv.terminate()
    print('\nall ok' if not fails else f'\n{fails} failed')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
