import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as S from '../js/scriptcards.js';

const schema = (name) => JSON.parse(readFileSync(new URL(`../pipeline/schemas/${name}.json`, import.meta.url), 'utf8'));

test('fill replaces placeholders and refuses leftovers', () => {
  assert.equal(S.fill('A {{X}} B {{Y_Z}}', { X: 1, Y_Z: 'two' }), 'A 1 B two');
  assert.throws(() => S.fill('A {{X}} {{MISSING}}', { X: 1 }), /MISSING/);
});

test('every prompt names only placeholders that exist', () => {
  const known = ['FOLIENTITEL', 'ANZAHL_FOLIEN', 'ANZAHL', 'DOKUMENTTYP', 'KAPITEL', 'FRAGEN', 'FRAGEN_DES_KAPITELS', 'REGELWERK', 'BEISPIELE', 'KURSTYP', 'KLAUSURTYP', 'QUELLENART', 'PRUEFUNGSMATERIAL_JA_NEIN', 'KAPITEL_ID', 'KAPITEL_TITEL', 'VON', 'BIS', 'SPRACHE', 'FOLIEN', 'FOLIEN_KARTE', 'KARTEN', 'KARTE_A', 'KARTE_B', 'FEHLENDE_FOLIEN', 'FEHLENDE_FRAGEN', 'FEHLENDE_PUNKTE', 'KARTENZAHL', 'AEHNLICHKEIT', 'KONZEPTE'];
  for (const f of ['01_gliederung', '02_fragen_extrahieren', '03_fragen_zuordnen', '04_folien_klassifizieren', '05_karten_generieren', '06_luecken_fuellen', '07_faktencheck', '08_abdeckungstest', '09_zusammenfuehren']) {
    const t = readFileSync(new URL(`../pipeline/prompts/${f}.md`, import.meta.url), 'utf8');
    for (const m of t.match(/\{\{([A-Z_]+)\}\}/g) || []) assert.ok(known.includes(m.slice(2, -2)), `${f}: ${m}`);
  }
});

test('validate finds missing fields, wrong types and enums', () => {
  const s = schema('04_folien_klassifizieren');
  assert.deepEqual(S.validate({ slides: [{ slide: 3, decision: 'karte', topic: 'x', question_ids: [] }] }, s), []);
  const p = S.validate({ slides: [{ slide: '3', decision: 'maybe', topic: 'x' }] }, s);
  assert.ok(p.some((x) => x.includes('whole number')));
  assert.ok(p.some((x) => x.includes('allowed')));
  assert.ok(p.some((x) => x.includes('question_ids is missing')));
  assert.deepEqual(S.validate({ slides: [{ slide: 3, decision: 'ueberspringen', skip_reason: null, topic: 'x', question_ids: [] }] }, s), []);
});

test('chapters must cover every slide once', () => {
  const ok = [{ chapter_id: 'K1', title: 'A', first_slide: 1, last_slide: 20 }, { chapter_id: 'K2', title: 'B', first_slide: 21, last_slide: 50 }];
  assert.deepEqual(S.checkChapters(ok, 50), []);
  const gap = [{ chapter_id: 'K1', title: 'A', first_slide: 1, last_slide: 20 }, { chapter_id: 'K2', title: 'B', first_slide: 23, last_slide: 49 }];
  const p = S.checkChapters(gap, 50);
  assert.equal(p.length, 2);
  assert.deepEqual(S.fallbackChapters(95, 40).map((c) => [c.first_slide, c.last_slide]), [[1, 40], [41, 80], [81, 95]]);
  const split = S.splitChapters([{ chapter_id: 'K1', title: 'A', first_slide: 1, last_slide: 130 }], 60);
  assert.equal(split.length, 3);
  assert.equal(split[0].first_slide, 1);
  assert.equal(split[2].last_slide, 130);
  assert.ok(split.every((c) => c.last_slide - c.first_slide + 1 <= 60));
});

test('question ids are unique and assignments complete', () => {
  const qs = S.questionIds(2, [{ local_no: '7 a' }, { local_no: '7a' }, { local_no: 'c' }]);
  assert.deepEqual(qs.map((q) => q.qid), ['E2-7a', 'E2-7a-2', 'E2-c']);
  const ch = [{ chapter_id: 'K1' }, { chapter_id: 'K2' }];
  const p = S.checkAssignments([{ qid: 'E2-7a', chapter_ids: ['K1'], slides: [3], in_script: true, note: '' }, { qid: 'E2-c', chapter_ids: ['K9'], slides: [999], in_script: true, note: '' }], qs.map((q) => q.qid), ch, 100);
  assert.ok(p.some((x) => x.includes('K9')));
  assert.ok(p.some((x) => x.includes('slide 999')));
  assert.ok(p.some((x) => x.includes('E2-7a-2')));
  assert.equal(S.countMarkers('a) Was ist X?\nb) Wie?\nSonstiges\n c) Warum?'), 3);
});

test('classification needs every slide and keeps slides of exam questions', () => {
  const list = [
    { slide: 10, decision: 'karte', topic: 'a', question_ids: [] },
    { slide: 11, decision: 'ueberspringen', skip_reason: 'statistik_chart', topic: 'b', question_ids: [] },
  ];
  const q = [{ qid: 'E1-a', slides: [11] }];
  const p = S.checkClassification(list, 10, 12, q);
  assert.ok(p.some((x) => x.includes('12')));
  assert.ok(p.some((x) => x.includes('Slide 11 holds the answer')));
  assert.deepEqual(S.keepSlides(list, q), [10, 11]);
});

test('chapter cards: every kept slide and every question needs a card', () => {
  const cards = [
    { card_key: 'K1-01', chapter_label: 'X', question: 'Was ist A?', back: '→ A', source_slides: [10, 11], question_ids: ['E1-a'], derived: false },
    { card_key: 'K1-02', chapter_label: 'X', question: 'Was ist A?', back: '- B (abgeleitet)', source_slides: [12], question_ids: [], derived: false },
  ];
  const r = S.checkChapterCards(cards, { keep: [10, 11, 12, 13, 14], qids: ['E1-a', 'E1-b'], from: 10, to: 20, notCovered: [{ slide: 14, reason: 'Unternehmensbeispiel' }] });
  assert.deepEqual(r.missingSlides, [13]);
  assert.deepEqual(r.missingQids, ['E1-b']);
  assert.ok(r.problems.some((x) => x.includes('same question')));
  assert.ok(r.problems.some((x) => x.includes('abgeleitet')));
});

test('gap fill extends and adds, fact check corrects and strikes', () => {
  const cards = [{ card_key: 'K1-01', question: 'Q1', back: 'B1', source_slides: [1], question_ids: [] }, { card_key: 'K1-02', question: 'Q2', back: 'B2', source_slides: [2], question_ids: [] }];
  const g = S.applyGapFill(cards, { extended_cards: [{ card_key: 'K1-01', question: 'Q1', back: 'B1\n- more', source_slides: [1, 3], question_ids: ['E1-a'] }], new_cards: [{ card_key: 'K1-02', question: 'Q3', back: 'B3', source_slides: [4], question_ids: [] }] });
  assert.equal(g.length, 3);
  assert.equal(g[0].back, 'B1\n- more');
  assert.equal(g[2].card_key, 'K1-02+');
  const checks = [{ card_key: 'K1-01', verdict: 'ok' }, { card_key: 'K1-02', verdict: 'korrigiert', corrected_back: 'B2 fixed', reason: 'Zahl falsch' }, { card_key: 'K1-02+', verdict: 'streichen', reason: 'erfunden' }];
  assert.deepEqual(S.checkFactcheck(checks, g), []);
  const f = S.applyFactcheck(g, checks);
  assert.equal(f[1].back, 'B2 fixed');
  assert.equal(f[1].before.back, 'B2');
  assert.ok(f[2].struck);
  assert.equal(S.toAppCards(f).length, 2);
  assert.deepEqual(S.checkFactcheck(checks.slice(0, 1), g), ['These cards have no check: K1-02, K1-02+.']);
});

test('coverage gaps and duplicates', () => {
  const res = [{ qid: 'E1-a', missing_points: ['Formel fehlt'] }, { qid: 'E1-b', missing_points: [] }];
  assert.deepEqual(S.missingPoints(res), ['E1-a: Formel fehlt']);
  assert.deepEqual(S.checkCoverage(res, ['E1-a', 'E1-b', 'E1-c']), ['These questions have no result: E1-c.']);
  const cards = [
    { card_key: 'a', question: 'Was ist die Combined Ratio?', back: 'Schadenquote plus Kostenquote, über 100 Prozent Verlust' },
    { card_key: 'b', question: 'Welche Kennzahl zeigt Verlust im Versicherungsgeschäft?', back: 'Combined Ratio = Schadenquote + Kostenquote, über 100 Prozent Verlust' },
    { card_key: 'c', question: 'Was ist der Anhang?', back: 'Dritter Pflichtbestandteil des Jahresabschlusses' },
  ];
  const pairs = S.duplicatePairs(cards, 0.5);
  assert.equal(pairs[0].a, 'a');
  assert.equal(pairs[0].b, 'b');
  assert.ok(!pairs.some((p) => p.a === 'c' || p.b === 'c'));
  const merged = S.applyMerge(cards, 'a', 'b', { question: 'Combined Ratio?', back: 'x' });
  assert.equal(merged.length, 2);
  assert.deepEqual(merged[0].merged, ['a', 'b']);
});

test('image heavy slides', () => {
  assert.ok(S.isImageHeavy('Titel\nnur wenig'));
  assert.ok(!S.isImageHeavy('Dies ist ein normaler Folientext mit genug Wörtern. '.repeat(8)));
  const table = ['Kopf mit einigen Wörtern für die Tabelle hier', ...Array.from({ length: 10 }, (_, i) => `Zeile ${i} 1.234 5.678 9,1%`)].join('\n') + '\n' + 'Fließtext '.repeat(30);
  assert.ok(S.isImageHeavy(table));
});

test('slide blocks and titles use the global numbers', () => {
  const slides = [{ n: 5, title: 'A', text: 'x\ny\nz' }, { n: 6, title: 'B', text: '' }];
  assert.equal(S.slideBlock(slides, [6]), '=== Folie 6 ===\nB');
  assert.equal(S.titleBlock(slides).split('\n')[0], '=== Folie 5 === A | x');
});

test('the schemas accept the example answers of the prompts', () => {
  const card = { card_key: 'K1-01', chapter_label: 'Rechnungslegung', question: 'Was ist X?', back: '→ X', image_slide: null, source_slides: [1], question_ids: [], derived: false };
  assert.deepEqual(S.validate({ cards: [card], not_covered: [] }, schema('05_karten_generieren')), []);
  assert.deepEqual(S.validate({ new_cards: [], extended_cards: [card], not_covered: [] }, schema('06_luecken_fuellen')), []);
  assert.deepEqual(S.validate({ decision: 'beide_behalten', merged_card: null, reason: 'x' }, schema('09_zusammenfuehren')), []);
  assert.ok(S.validate({ cards: [{ ...card, source_slides: 'eins' }], not_covered: [] }, schema('05_karten_generieren')).length);
});

test('language of the slides', () => {
  assert.equal(S.guessLanguage('Die Rückstellung wird für die Periode gebildet und ist nicht ...'), 'de');
  assert.equal(S.guessLanguage('The resource-based view focuses on the strengths of the firm and its resources.'), 'en');
});

test('fitAssignments follows the slide numbers and leaves out questions outside a partial run', () => {
  const chapters = [{ chapter_id: 'A', first_slide: 10, last_slide: 20 }, { chapter_id: 'B', first_slide: 30, last_slide: 40 }];
  const list = [
    { qid: 'q1', chapter_ids: ['A'], slides: [35], in_script: true },
    { qid: 'q2', chapter_ids: ['A'], slides: [3, 4], in_script: true },
    { qid: 'q3', chapter_ids: ['B'], slides: [], in_script: true },
    { qid: 'q4', chapter_ids: ['A'], slides: [15, 32], in_script: true },
  ];
  const out = S.fitAssignments(list, chapters, { partial: true });
  assert.deepEqual(out[0].chapter_ids, ['B']);
  assert.deepEqual(out[1].chapter_ids, []);
  assert.equal(out[1].in_script, false);
  assert.deepEqual(out[2].chapter_ids, [], 'a partial run leaves out questions without slides');
  assert.deepEqual(S.fitAssignments(list, chapters)[2].chapter_ids, ['B']);
  assert.deepEqual(out[3].chapter_ids, ['A'], 'one chapter on a tie');
  assert.deepEqual(S.fitAssignments([{ qid: 'q5', slides: [15, 32, 33] }], chapters)[0].chapter_ids, ['B'], 'the chapter with most slides');
  assert.deepEqual(S.fitAssignments(list, chapters)[1].chapter_ids, ['A'], 'a full run keeps the choice of the AI');
});

test('a question only brings slides of its own chapter', () => {
  const chapters = [{ chapter_id: 'A', first_slide: 10, last_slide: 20 }];
  const by = S.questionsByChapter([{ qid: 'q', text: 't' }], [{ qid: 'q', chapter_ids: ['A'], slides: [5, 12] }], chapters);
  assert.deepEqual(by.get('A')[0].slides, [12]);
  assert.deepEqual(S.keepSlides([{ slide: 11, decision: 'karte' }], [{ slides: [5, 12] }], 10, 20), [11, 12]);
});

test('cards that answer the same question are a duplicate pair', () => {
  const cards = [{ card_key: 'a', question: 'Warum x?', back: 'eins', question_ids: ['q1'] }, { card_key: 'b', question: 'Wieso y?', back: 'zwei', question_ids: ['q1'] }];
  assert.equal(S.duplicatePairs(cards, 0.6).length, 1);
});

test('a marked slide left out only for not being asked counts as missing', () => {
  const r = S.checkChapterCards([{ card_key: 'a', question: 'q', back: 'b', source_slides: [1] }], { keep: [1, 2, 3], from: 1, to: 3, notCovered: [{ slide: 2, reason: 'Im Fragenkatalog nicht abgefragt.' }, { slide: 3, reason: 'Unternehmensbeispiel' }] });
  assert.deepEqual(r.missingSlides, [2]);
  assert.ok(r.problems.some((p) => p.startsWith('Slide 2')));
});

test('cards that talk about the slides are flagged, and "no exam relevance" counts as missing', () => {
  const r = S.checkChapterCards([{ card_key: 'a', question: 'q', back: '- Schadenzahlungen werden in den bereitgestellten Folien nicht in dieser Form definiert.', source_slides: [1] }], { keep: [1, 2], from: 1, to: 2, notCovered: [{ slide: 2, reason: 'Lagebericht Regelungen und Gliederung ohne eigenständige Prüfungsrelevanz' }] });
  assert.ok(r.problems.some((p) => p.includes('talks about the slides')));
  assert.deepEqual(r.missingSlides, [2]);
});

test('"already on another card" is no reason to leave a marked slide out', () => {
  const r = S.checkChapterCards([{ card_key: 'a', question: 'q', back: 'b', source_slides: [1] }], { keep: [1, 2, 3], from: 1, to: 3, notCovered: [{ slide: 2, reason: 'in Karte a abgedeckt' }, { slide: 3, reason: 'Historie des Projekts' }] });
  assert.deepEqual(r.missingSlides, [2]);
});

test('too many cards and calculation cards are flagged', () => {
  assert.equal(S.maxCards(32, 'vorlesungsreihe_praxis'), 11);
  assert.equal(S.maxCards(32, 'hauptvorlesung_theorie'), 16);
  const cards = Array.from({ length: 5 }, (_, i) => ({ card_key: `k${i}`, question: i ? `Was ist ${i}?` : 'Ermitteln Sie die Schadenquote.', back: 'b', source_slides: [1] }));
  const r = S.checkChapterCards(cards, { keep: [1], from: 1, to: 6, max: 3, noCalc: true });
  assert.ok(r.problems.some((p) => p.startsWith('There are 5 cards')));
  assert.ok(r.problems.some((p) => p.includes('k0 is a calculation card')));
  assert.ok(!S.checkChapterCards(cards, { keep: [1], from: 1, to: 6 }).problems.some((p) => /There are|calculation/.test(p)));
});
