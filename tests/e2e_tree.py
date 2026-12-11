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
    for t, body in pages:
        c.setFont('Helvetica-Bold', 20); c.drawString(40, 520, t)
        c.setFont('Helvetica', 12); c.drawString(60, 480, body)
        c.showPage()
    c.save()
    return path


def answer(system, user):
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
    out = json.dumps(answer(system, user), ensure_ascii=False)
    route.fulfill(status=200, content_type='application/json', headers=CORS, body=json.dumps({'candidates': [{'content': {'parts': [{'text': out}]}, 'finishReason': 'STOP'}]}))


def main():
    srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT), '--directory', ROOT, '--bind', '127.0.0.1'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    tmp = tempfile.mkdtemp()
    pdf = make_pdf(tmp)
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
            page.set_input_files('input[data-add=material]', pdf)
            page.wait_for_selector('.droplist li')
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
            for _ in range(60):
                n = ev("""async () => { const S = await import('./js/store.js'); return S.all('cards').filter((c) => c.status === 'draft').length; }""")
                if n >= 6:
                    break
                time.sleep(0.5)
            data = ev("""async () => { const S = await import('./js/store.js');
              const cs = S.all('concepts'); const cards = S.all('cards');
              return { concepts: cs.map((c) => ({ id: c.id, title: c.title, parent: c.parentId, pages: c.pages || null, concepts: c.concepts || null })),
                       cards: cards.map((c) => ({ conceptId: c.conceptId, front: c.front, concept: c.concept, status: c.status })) }; }""")
            secs = [c for c in data['concepts'] if c['parent']]
            chs = [c for c in data['concepts'] if not c['parent']]
            check(len(chs) == 2 and len(secs) == 2, 'chapters and sections become nodes, concepts do not')
            s1 = next((c for c in secs if c['title'] == 'Charakteristika des Geschäfts'), None)
            check(s1 is not None and s1['pages'] == [3, 4], 'the edited section keeps its pages, without them in the title')
            check(s1 and [k['title'] for k in s1['concepts']] == ['Zeitraumbezogenheit', 'Stochastizitaet', 'Kollektivbildung'], 'the concepts sit on the section, the added one included')
            first_call = next((u for u in seen[1:] if 'Zeitraumbezogenheit' in u), '')
            check('Stochastizitaet: Hoehe' in first_call and 'Schwankungsrueckstellung glaettet' not in first_call, 'the section gets the text of its own pages only')
            check('Concepts of this section' in first_call and '- Kollektivbildung' in first_call, 'the card prompt lists the concepts of the section')
            cards = {c['front']: c for c in data['cards']}
            check(cards.get('Was bedeutet Zeitraumbezogenheit?', {}).get('concept') == 'Zeitraumbezogenheit', 'a card gets its concept, matched without case')
            check(cards.get('Was bedeutet Stochastizitaet?', {}).get('concept') == '', 'a concept not in the list is left empty')
            check('Was ist Versicherung?' in cards and cards['Was ist Versicherung?']['conceptId'] == s1['id'], 'a card without concept stays at its section')
            check(len(data['cards']) == 6, f'all cards are kept as drafts ({len(data["cards"])})')
            check(not errors, f'no page errors {errors}')
            b.close()
    finally:
        srv.terminate()
    print('\nall ok' if not fails else f'\n{fails} failed')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
