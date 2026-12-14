// The script-to-cards pipeline: lecture scripts and exam material in, cards in the style of pipeline/regeln out.
// Steps and prompts are described in pipeline/BAUANLEITUNG.md. The AI writes, scriptcards.js checks:
// after every step the code makes sure every slide and every exam question is accounted for, and asks again for what is missing.
// AI calls go through the app's chain of AIs (ai.js complete), so limits, resting and switching work as everywhere else.
import * as AI from './ai.js';
import * as S from './scriptcards.js';

const BASE = new URL('../pipeline/', import.meta.url);
const STEPS = ['01_gliederung', '02_fragen_extrahieren', '03_fragen_zuordnen', '04_folien_klassifizieren', '05_karten_generieren', '06_luecken_fuellen', '07_faktencheck', '08_abdeckungstest', '09_zusammenfuehren'];
const MAX_TRIES = 3;          // one call plus up to 3 corrections
const MAX_IMAGES = 24;        // slide pictures per call, to keep requests small
const FILL_ROUNDS = 2;        // gap-fill rounds after generating
const GAP_MS = 1200;          // pause between calls, to be gentle with free limits

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- assets ----------
let assets = null;
export async function loadAssets() {
  if (assets) return assets;
  const text = async (p) => { const r = await fetch(new URL(p, BASE), { cache: 'no-cache' }); if (!r.ok) throw new Error(`Could not load pipeline/${p}`); return r.text(); };
  const [regelwerk, beispiele, common, ...rest] = await Promise.all([
    text('regeln/regelwerk.md'), text('regeln/beispielkarten.json'), text('prompts/00_gemeinsam.md'),
    ...STEPS.map((s) => text(`prompts/${s}.md`)), ...STEPS.map((s) => text(`schemas/${s}.json`)),
  ]);
  assets = {
    regelwerk, beispiele, common,
    prompts: Object.fromEntries(STEPS.map((s, i) => [s, rest[i]])),
    schemas: Object.fromEntries(STEPS.map((s, i) => [s, JSON.parse(rest[STEPS.length + i])])),
  };
  return assets;
}

// ---------- reading PDFs: text of every page, pictures on demand ----------
let pdfjs = null;
async function lib() {
  if (!pdfjs) {
    pdfjs = await import('../vendor/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href;
  }
  return pdfjs;
}

/**
 * Keeps the PDFs of one run open, numbers all script pages globally (1..N) and renders a page as a JPEG when asked.
 * Exam documents are only read as text.
 */
export class Library {
  constructor() { this.docs = []; this.slides = []; this.cache = new Map(); }

  async addScript(file, kind = 'skript', onProgress) {
    const L = await lib();
    const doc = await L.getDocument({ data: await file.arrayBuffer(), isEvalSupported: false, disableFontFace: true }).promise;
    const d = this.docs.push({ doc, name: file.name, kind }) - 1;
    for (let p = 1; p <= doc.numPages; p++) {
      const lines = await pageLines(doc, p);
      const n = this.slides.length + 1;
      const text = lines.slice(1).join('\n');
      this.slides.push({ n, doc: d, page: p, source: file.name, kind, title: (lines[0] || '').slice(0, 160), text, heavy: S.isImageHeavy(lines.join('\n')) });
      onProgress?.(p, doc.numPages);
    }
  }

  async readExam(file) {
    const L = await lib();
    const doc = await L.getDocument({ data: await file.arrayBuffer(), isEvalSupported: false, disableFontFace: true }).promise;
    const pages = [];
    for (let p = 1; p <= doc.numPages; p++) pages.push((await pageLines(doc, p)).join('\n'));
    doc.destroy?.();
    return pages.join('\n\n');
  }

  /** The page of global slide n as a JPEG data URL (long side at most 1280 px), or '' when the PDF is not open. */
  async image(n) {
    if (this.cache.has(n)) return this.cache.get(n);
    const s = this.slides[n - 1];
    const d = s && this.docs[s.doc];
    if (!d) return '';
    const page = await d.doc.getPage(s.page);
    const v1 = page.getViewport({ scale: 1 });
    const scale = 1280 / Math.max(v1.width, v1.height);
    const v = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(v.width); canvas.height = Math.round(v.height);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport: v }).promise;
    const url = canvas.toDataURL('image/jpeg', 0.7);
    this.cache.set(n, url);
    return url;
  }
}

async function pageLines(doc, p) {
  const content = await (await doc.getPage(p)).getTextContent();
  let t = '';
  for (const it of content.items) t += (it.str || '') + (it.hasEOL ? '\n' : '');
  return t.replace(/[ \t ]+/g, ' ').split('\n').map((l) => l.trim()).filter(Boolean);
}

// ---------- one step: ask, read, check, ask again with the problems ----------

/**
 * Returns { data, problems }. problems is empty when the answer passed the schema and the step's own check.
 * When every try fails, data is the last answer that at least passed the schema (or null), and problems says why.
 * AI errors of kind limit, busy and auth are thrown, so the run can pause and resume.
 */
async function step(name, vars, { images = [], appendText = '', check = () => [], maxTokens = 8000, log = () => {} } = {}) {
  const a = await loadAssets();
  const schema = a.schemas[name];
  const prompt = `${S.fill(a.prompts[name], vars)}\n\n## Antwortformat\nJSON nach diesem Schema:\n${JSON.stringify(schema)}`;
  const parts = [{ type: 'text', text: prompt }];
  if (appendText) parts.push({ type: 'text', text: appendText });
  for (const im of images) { parts.push({ type: 'text', text: `Folie ${im.n} (Bild)` }); parts.push({ type: 'image', dataUrl: im.url }); }
  let extra = null, best = null, problems = [];
  for (let t = 0; t <= MAX_TRIES; t++) {
    if (t) await sleep(GAP_MS);
    const raw = await AI.complete({ system: a.common, parts: extra ? [...parts, { type: 'text', text: extra }] : parts, maxTokens, json: true });
    let data = null;
    try { data = AI.parseJson(raw); } catch { problems = ['Die Antwort war kein gültiges JSON.']; }
    if (data) {
      problems = S.validate(data, schema);
      if (!problems.length) { best = data; problems = check(data); }
    }
    if (!problems.length) { log(`${name}: ok${t ? ` nach ${t} Korrektur${t > 1 ? 'en' : ''}` : ''}`); return { data, problems: [] }; }
    log(`${name}: ${problems.length} Problem(e), ${t < MAX_TRIES ? 'frage erneut' : 'gebe auf'}: ${problems.slice(0, 3).join(' | ')}`);
    extra = `--- Deine vorherige Antwort ---\n${String(raw).slice(0, 24000)}\n\n--- Gefundene Probleme ---\n${problems.map((p) => `- ${p}`).join('\n')}\n\nBehebe jedes Problem. Gib die vollständige Antwort erneut als JSON nach dem Schema zurück, nicht nur die Änderungen.`;
  }
  return { data: best, problems };
}

// ---------- the run ----------

export const STAGES = ['chapters', 'questions', 'assign', 'chapterwork', 'dedupe', 'done'];

/**
 * A new job. slides come from Library.slides (without the PDF handles), exams: [{ name, type, text }].
 * meta: { kurstyp, klausurtyp, name }
 */
export function newJob({ slides, exams = [], meta }) {
  return {
    v: 1, createdAt: new Date().toISOString(), stage: 'chapters', meta: { ...meta, sprache: S.guessLanguage(slides.map((s) => s.text).join('\n')) },
    slides: slides.map(({ n, title, text, heavy, source, page, kind }) => ({ n, title, text, heavy, source, page, kind })),
    exams, chapters: [], questions: [], assignments: [], work: {}, merges: [], log: [],
  };
}

/** Run the job from where it stopped. save(job) is called after every step. Throws AI errors of kind limit/busy/auth. */
export async function run(job, { library = null, save = async () => {}, onLog = () => {} } = {}) {
  const log = (m) => { job.log.push(`${new Date().toLocaleTimeString()} ${m}`); onLog(m); };
  const n = job.slides.length;
  const pics = async (nums) => {
    if (!library) return [];
    const out = [];
    for (const k of nums.slice(0, MAX_IMAGES)) { const url = await library.image(k); if (url) out.push({ n: k, url }); }
    return out;
  };
  const kurstyp = job.meta.kurstyp || 'hauptvorlesung_theorie';
  const a = await loadAssets();

  // B outline
  if (job.stage === 'chapters') {
    const r = await step('01_gliederung', { FOLIENTITEL: S.titleBlock(job.slides), ANZAHL_FOLIEN: n }, { check: (d) => S.checkChapters(d.chapters, n), maxTokens: 3000, log });
    let ch = r.data && !r.problems.length ? r.data.chapters : null;
    if (!ch) { log('Gliederung unvollständig, nehme feste Teile zu 40 Folien.'); ch = S.fallbackChapters(n, 40); }
    job.chapters = S.splitChapters([...ch].sort((x, y) => x.first_slide - y.first_slide), 60);
    job.stage = 'questions';
    await save(job);
  }

  // C exam questions
  if (job.stage === 'questions') {
    job.questions = job.questions || [];
    for (let i = 0; i < job.exams.length; i++) {
      const ex = job.exams[i];
      if (ex.done) continue;
      const markers = S.countMarkers(ex.text);
      const check = (d) => {
        if (!d.questions.length) return ['Es wurde keine Frage erfasst.'];
        if (markers >= 3 && d.questions.length < Math.floor(markers * 0.85)) return [`Im Dokument stehen etwa ${markers} Teilfragen (a), b), c) …), erfasst sind nur ${d.questions.length}. Erfasse jede Teilfrage einzeln.`];
        return [];
      };
      const r = await step('02_fragen_extrahieren', { DOKUMENTTYP: ex.type }, { appendText: `--- Dokument: ${ex.name} ---\n${ex.text.slice(0, 60000)}`, check, maxTokens: 8000, log });
      const got = r.data?.questions || [];
      job.questions.push(...S.questionIds(i + 1, got).map((q) => ({ ...q, doc: ex.name })));
      ex.done = true;
      if (r.problems.length) log(`Fragen aus ${ex.name}: ${r.problems.join(' ')}`);
      await save(job);
      await sleep(GAP_MS);
    }
    job.stage = 'assign';
    await save(job);
  }

  // D questions to chapters
  if (job.stage === 'assign') {
    if (job.questions.length) {
      const qids = job.questions.map((q) => q.qid);
      const r = await step('03_fragen_zuordnen', {
        KAPITEL: JSON.stringify(job.chapters.map(({ chapter_id, title, first_slide, last_slide }) => ({ chapter_id, title, first_slide, last_slide }))),
        FOLIENTITEL: S.titleBlock(job.slides),
        FRAGEN: JSON.stringify(job.questions.map(({ qid, text, kind }) => ({ qid, text, kind }))),
      }, {
        appendText: job.meta.partial ? 'Hinweis: In diesem Lauf werden nur die oben genannten Kapitel bearbeitet. Liegt die Antwort einer Frage außerhalb dieser Kapitel, setze chapter_ids auf [], in_script auf false und note auf "außerhalb der bearbeiteten Folien".' : '',
        check: (d) => S.checkAssignments(d.assignments, qids, job.chapters, n), maxTokens: 8000, log,
      });
      job.assignments = S.fitAssignments((r.data?.assignments || []).filter((x) => qids.includes(x.qid)), job.chapters, { partial: !!job.meta.partial });
      for (const q of qids) if (!job.assignments.some((x) => x.qid === q)) job.assignments.push({ qid: q, chapter_ids: [], slides: [], in_script: false, note: 'Keine Zuordnung gefunden.' });
    }
    job.stage = 'chapterwork';
    await save(job);
  }

  // E to I per chapter
  if (job.stage === 'chapterwork') {
    const byCh = S.questionsByChapter(job.questions, job.assignments, job.chapters);
    for (const ch of job.chapters) {
      const w = job.work[ch.chapter_id] || (job.work[ch.chapter_id] = { stage: 'classify' });
      if (w.stage === 'done') continue;
      const from = ch.first_slide, to = ch.last_slide;
      const qs = byCh.get(ch.chapter_id) || [];
      const qids = qs.map((q) => q.qid);
      const chSlides = job.slides.filter((s) => s.n >= from && s.n <= to);
      const qBlock = qs.length ? JSON.stringify(qs.map(({ qid, text, kind, slides }) => ({ qid, text, kind, slides }))) : '(keine)';
      log(`Kapitel ${ch.chapter_id} ${ch.title} (Folien ${from}–${to}, ${qs.length} Fragen)`);

      if (w.stage === 'classify') {
        const r = await step('04_folien_klassifizieren', {
          REGELWERK: a.regelwerk, KURSTYP: kurstyp, QUELLENART: chSlides.some((s) => s.kind === 'gastvortrag') ? 'gastvortrag' : 'skript',
          PRUEFUNGSMATERIAL_JA_NEIN: job.questions.length ? 'ja' : 'nein', KAPITEL_TITEL: ch.title, VON: from, BIS: to, ANZAHL: to - from + 1,
          FRAGEN_DES_KAPITELS: qBlock, FOLIEN: S.slideBlock(chSlides),
        }, { images: await pics(chSlides.filter((s) => s.heavy).map((s) => s.n)), check: (d) => S.checkClassification(d.slides, from, to, qs), maxTokens: 8000, log });
        const list = r.data?.slides || [];
        // a slide without an entry is kept: losing nothing beats a short deck
        for (let s = from; s <= to; s++) if (!list.some((x) => x.slide === s)) list.push({ slide: s, decision: 'karte', topic: '', question_ids: [] });
        w.classification = list;
        w.keep = S.keepSlides(list, qs, from, to);
        w.stage = 'generate';
        await save(job);
        await sleep(GAP_MS);
      }

      const chapterVars = () => ({ REGELWERK: a.regelwerk, BEISPIELE: a.beispiele, KAPITEL_TITEL: ch.title });
      const cardCheck = (cards, notCovered, strict = false) => S.checkChapterCards(cards, { keep: w.keep, qids, from, to, notCovered, ...(strict ? { max: S.maxCards(to - from + 1, kurstyp), noCalc: (job.meta.klausurtyp || 'wissen') === 'wissen' } : {}) });

      if (w.stage === 'generate') {
        const r = await step('05_karten_generieren', {
          ...chapterVars(), KURSTYP: kurstyp, KLAUSURTYP: job.meta.klausurtyp || 'wissen', SPRACHE: job.meta.sprache,
          KAPITEL_ID: ch.chapter_id, FRAGEN_DES_KAPITELS: qBlock, KONZEPTE: '(keine)', FOLIEN_KARTE: S.slideBlock(chSlides, w.keep),
        }, {
          images: await pics(w.keep.filter((k) => job.slides[k - 1]?.heavy)),
          // only structural problems block; missing slides and questions are filled in the next step
          check: (d) => cardCheck(d.cards, d.not_covered, true).problems.filter((p) => !/^These (slides|questions)/.test(p)),
          maxTokens: 14000, log,
        });
        w.cards = r.data?.cards || [];
        w.notCovered = r.data?.not_covered || [];
        w.fillRound = 0;
        w.stage = 'fill';
        await save(job);
        await sleep(GAP_MS);
      }

      const fill = async (points = []) => {
        const c = cardCheck(w.cards, w.notCovered);
        if (!c.missingSlides.length && !c.missingQids.length && !points.length) return false;
        const need = new Set([...c.missingSlides, ...qs.filter((q) => c.missingQids.includes(q.qid)).flatMap((q) => q.slides || [])]);
        const r = await step('06_luecken_fuellen', {
          ...chapterVars(), KARTEN: JSON.stringify(w.cards),
          FEHLENDE_FOLIEN: c.missingSlides.join(', ') || '(keine)',
          FEHLENDE_FRAGEN: qs.filter((q) => c.missingQids.includes(q.qid)).map((q) => `${q.qid}: ${q.text}`).join('\n') || '(keine)',
          FEHLENDE_PUNKTE: points.join('\n') || '(keine)',
          KARTENZAHL: `${w.cards.filter((x) => !x.struck).length} Karten, Obergrenze ${S.maxCards(to - from + 1, kurstyp)}`,
          FOLIEN: S.slideBlock(chSlides, need.size ? [...need] : w.keep),
        }, { images: await pics([...need].filter((k) => job.slides[k - 1]?.heavy)), maxTokens: 10000, log });
        if (r.data) {
          w.cards = S.applyGapFill(w.cards, r.data);
          w.notCovered = [...w.notCovered, ...(r.data.not_covered || []).map((x) => ({ slide: Number(x.ref) || x.ref, reason: x.reason }))];
        }
        return true;
      };

      if (w.stage === 'fill') {
        while (w.fillRound < FILL_ROUNDS && await fill()) { w.fillRound++; await save(job); await sleep(GAP_MS); }
        w.stage = 'factcheck';
        await save(job);
      }

      const factcheck = async (only = null) => {
        const target = w.cards.filter((c) => !c.struck && (!only || only.has(c.card_key)));
        if (!target.length) return;
        const src = [...new Set(target.flatMap((c) => c.source_slides || []))].sort((x, y) => x - y);
        const shown = target.map(({ card_key, chapter_label, question, back, image_slide, source_slides, derived }) => ({ card_key, chapter_label, question, back, image_slide, source_slides, derived }));
        const r = await step('07_faktencheck', { KARTEN: JSON.stringify(shown), FOLIEN: S.slideBlock(chSlides, src) }, {
          images: await pics([...new Set([...target.map((c) => c.image_slide).filter(Boolean), ...src.filter((k) => job.slides[k - 1]?.heavy)])]),
          check: (d) => S.checkFactcheck(d.checks, target), maxTokens: 5000, log,
        });
        if (r.data) w.cards = S.applyFactcheck(w.cards, r.data.checks);
      };

      if (w.stage === 'factcheck') {
        await factcheck();
        w.stage = qs.length ? 'coverage' : 'done';
        await save(job);
        await sleep(GAP_MS);
      }

      if (w.stage === 'coverage') {
        const ans = [...new Set(qs.flatMap((q) => q.slides || []))];
        const live = w.cards.filter((c) => !c.struck).map(({ card_key, question, back, image_slide }) => ({ card_key, question, back, image_slide }));
        const r = await step('08_abdeckungstest', {
          FRAGEN_DES_KAPITELS: qBlock, FOLIEN: S.slideBlock(chSlides, ans.length ? ans : w.keep), KARTEN: JSON.stringify(live),
        }, { images: await pics(ans.filter((k) => job.slides[k - 1]?.heavy)), check: (d) => S.checkCoverage(d.results, qids), maxTokens: 3000, log });
        w.coverage = r.data?.results || [];
        w.missingPoints = S.missingPoints(w.coverage);
        if (w.missingPoints.length) {
          const before = new Map(w.cards.map((c) => [c.card_key, c.back]));
          await fill(w.missingPoints);
          const changed = new Set(w.cards.filter((c) => before.get(c.card_key) !== c.back).map((c) => c.card_key));
          if (changed.size) await factcheck(changed);
        }
        w.stage = 'done';
        await save(job);
        await sleep(GAP_MS);
      }
      const final = cardCheck(w.cards, w.notCovered);
      w.missingSlides = final.missingSlides;
      w.missingQids = final.missingQids;
      await save(job);
    }
    job.stage = 'dedupe';
    await save(job);
  }

  // J duplicates over the whole subject
  if (job.stage === 'dedupe') {
    let cards = Object.values(job.work).flatMap((w) => w.cards || []);
    const pairs = S.duplicatePairs(cards, 0.6).slice(0, 15);
    for (const p of pairs) {
      const A = cards.find((c) => c.card_key === p.a), B = cards.find((c) => c.card_key === p.b);
      if (!A || !B) continue;
      const r = await step('09_zusammenfuehren', { KARTE_A: JSON.stringify(A), KARTE_B: JSON.stringify(B), AEHNLICHKEIT: p.s }, { maxTokens: 4000, log });
      if (r.data?.decision === 'zusammenfuehren' && r.data.merged_card) {
        cards = S.applyMerge(cards, p.a, p.b, r.data.merged_card);
        job.merges.push({ a: p.a, b: p.b });
        for (const w of Object.values(job.work)) w.cards = S.applyMerge(w.cards || [], p.a, p.b, r.data.merged_card);
      }
      await sleep(GAP_MS);
    }
    job.stage = 'done';
    await save(job);
    log('Fertig.');
  }
  return job;
}

/** Everything for the review: cards per chapter and the open points. */
export function result(job) {
  const chapters = job.chapters.map((ch) => ({ ...ch, ...(job.work[ch.chapter_id] || {}) }));
  return {
    chapters,
    cards: chapters.flatMap((c) => c.cards || []),
    open: S.openPoints({ questions: job.questions, assignments: job.assignments, chapters }),
  };
}


// =====================================================================
// Used by the app's card queue: exam questions once per topic, then one section at a time
// =====================================================================

/** The kind of an exam document from its name, for the extraction prompt. */
export const examType = (name) => (/(katalog|catalog|lernfragen|fragen|questions)/i.test(name) ? 'fragenkatalog' : /(übung|uebung|probe|practice|mock|muster)/i.test(name) ? 'uebungsklausur' : 'altklausur');

/**
 * Read the questions of all exam documents of a topic and assign them to its modules.
 * exams: [{ name, text }], modules: [{ key, title, from?, to? }], slides: [{ n, title, text }] (may be empty when the
 * material has no page numbers). Returns [{ qid, text, kind, doc, moduleKeys, slides, inScript }].
 */
export async function examQuestions({ exams, modules, slides = [], log = () => {} }) {
  const questions = [];
  for (let i = 0; i < exams.length; i++) {
    const ex = exams[i];
    if (!String(ex.text || '').trim()) continue;
    const markers = S.countMarkers(ex.text);
    const check = (d) => {
      if (!d.questions.length) return ['Es wurde keine Frage erfasst.'];
      if (markers >= 3 && d.questions.length < Math.floor(markers * 0.85)) return [`Im Dokument stehen etwa ${markers} Teilfragen (a), b), c) …), erfasst sind nur ${d.questions.length}. Erfasse jede Teilfrage einzeln.`];
      return [];
    };
    const r = await step('02_fragen_extrahieren', { DOKUMENTTYP: examType(ex.name) }, { appendText: `--- Dokument: ${ex.name} ---\n${ex.text.slice(0, 60000)}`, check, maxTokens: 8000, log });
    questions.push(...S.questionIds(i + 1, r.data?.questions || []).map((q) => ({ ...q, doc: ex.name })));
    await sleep(GAP_MS);
  }
  if (!questions.length) return [];
  const qids = questions.map((q) => q.qid);
  const chapters = modules.map((m) => ({ chapter_id: m.key, title: m.title, ...(m.from ? { first_slide: m.from, last_slide: m.to } : {}) }));
  const n = slides.length ? Math.max(...slides.map((x) => x.n)) : 1e9;
  const r = await step('03_fragen_zuordnen', {
    KAPITEL: JSON.stringify(chapters),
    FOLIENTITEL: slides.length ? S.titleBlock(slides) : '(Das Material hat keine Foliennummern. Lass slides leer.)',
    FRAGEN: JSON.stringify(questions.map(({ qid, text, kind }) => ({ qid, text, kind }))),
  }, { check: (d) => S.checkAssignments(d.assignments, qids, chapters, n), maxTokens: 8000, log });
  const by = new Map(S.fitAssignments(r.data?.assignments || [], chapters).map((a) => [a.qid, a]));
  return questions.map((q) => {
    const a = by.get(q.qid);
    return { qid: q.qid, text: q.text, kind: q.kind, doc: q.doc, moduleKeys: a?.chapter_ids || [], slides: a?.slides || [], inScript: a ? !!a.in_script : false, note: a?.note || '' };
  });
}

/**
 * Write the cards of one section the way the pipeline does: generate, fill gaps until every slide and question is
 * accounted for, fact check, and test the cards against the exam questions of the section.
 * slides: [{ n, title, text }] with the page numbers of the script (or 1..k). questions: [{ qid, text, kind, slides }].
 * Returns { cards: [app cards], open: [sentences], calls }. Throws AI errors of kind limit/busy/auth.
 */
export async function writeSection({ label, key = 'A', slides, questions = [], concepts = [], course = 'hauptvorlesung_theorie', examKind = 'wissen', image = null, log = () => {}, onStep = () => {} }) {
  const a = await loadAssets();
  // slide pictures go along when a model that can read them is in the chain; the text always goes
  const seeing = !!image && AI.canSeeImages();
  const pics = async (nums) => {
    if (!seeing) return [];
    const out = [];
    for (const n of nums.slice(0, 16)) { const url = await image(n); if (url) out.push({ n, url }); }
    return out;
  };
  const heavy = slides.filter((x) => S.isImageHeavy(`${x.title}\n${x.text}`)).map((x) => x.n);
  const sprache = S.guessLanguage(slides.map((x) => x.text).join('\n'));
  const all = slides.map((x) => x.n);
  const from = Math.min(...all), to = Math.max(...all);
  const qids = questions.map((q) => q.qid);
  const qBlock = questions.length ? JSON.stringify(questions.map(({ qid, text, kind, slides: sl }) => ({ qid, text, kind, slides: sl || [] }))) : '(keine)';
  const conceptBlock = concepts.length ? concepts.map((c) => `- ${c.title || c}`).join('\n') : '(keine)';
  const base = { REGELWERK: a.regelwerk, BEISPIELE: a.beispiele, KAPITEL_TITEL: label };
  const check = (cards, nc, strict = false) => S.checkChapterCards(cards, { keep: all, qids, from, to, notCovered: nc, ...(strict ? { max: S.maxCards(slides.length, course), noCalc: examKind === 'wissen' } : {}) });
  let calls = 0;

  onStep('Writing cards');
  const gen = await step('05_karten_generieren', {
    ...base, KURSTYP: course, KLAUSURTYP: examKind, SPRACHE: sprache, KAPITEL_ID: key,
    FRAGEN_DES_KAPITELS: qBlock, KONZEPTE: conceptBlock, FOLIEN_KARTE: S.slideBlock(slides),
  }, { images: await pics(heavy), check: (d) => check(d.cards, d.not_covered, true).problems.filter((p) => !/^These (slides|questions)/.test(p)), maxTokens: 14000, log });
  calls++;
  let cards = gen.data?.cards || [];
  let notCovered = gen.data?.not_covered || [];
  if (!cards.length) {
    // a section of only examples, statistics or organisation has nothing to learn: that is an answer, not a failure
    if (gen.data && notCovered.length && !questions.length) return { cards: [], open: notCovered.slice(0, 8).map((x) => `Page ${x.slide}: ${x.reason}`), calls, skipped: notCovered };
    throw new AI.AIError('No card came back for this section.', 'other');
  }

  const fill = async (points = []) => {
    const c = check(cards, notCovered);
    if (!c.missingSlides.length && !c.missingQids.length && !points.length) return false;
    const need = new Set([...c.missingSlides, ...questions.filter((q) => c.missingQids.includes(q.qid)).flatMap((q) => q.slides || [])].filter((x) => all.includes(x)));
    await sleep(GAP_MS);
    onStep('Filling gaps');
    const r = await step('06_luecken_fuellen', {
      ...base, KARTEN: JSON.stringify(cards),
      FEHLENDE_FOLIEN: c.missingSlides.join(', ') || '(keine)',
      FEHLENDE_FRAGEN: questions.filter((q) => c.missingQids.includes(q.qid)).map((q) => `${q.qid}: ${q.text}`).join('\n') || '(keine)',
      FEHLENDE_PUNKTE: points.join('\n') || '(keine)',
      KARTENZAHL: `${cards.filter((x) => !x.struck).length} Karten, Obergrenze ${S.maxCards(slides.length, course)}`,
      FOLIEN: S.slideBlock(slides, need.size ? [...need] : null),
    }, { images: await pics([...need].filter((n) => heavy.includes(n))), maxTokens: 10000, log });
    calls++;
    if (r.data) {
      cards = S.applyGapFill(cards, r.data);
      notCovered = [...notCovered, ...(r.data.not_covered || []).map((x) => ({ slide: Number(x.ref) || x.ref, reason: x.reason }))];
    }
    return true;
  };
  for (let round = 0; round < FILL_ROUNDS; round++) if (!(await fill())) break;

  const factcheck = async (only = null) => {
    const target = cards.filter((c) => !c.struck && (!only || only.has(c.card_key)));
    if (!target.length) return;
    const src = [...new Set(target.flatMap((c) => c.source_slides || []))];
    await sleep(GAP_MS);
    onStep('Checking facts');
    const r = await step('07_faktencheck', {
      KARTEN: JSON.stringify(target.map(({ card_key, chapter_label, question, back, source_slides, derived }) => ({ card_key, chapter_label, question, back, source_slides, derived }))),
      FOLIEN: S.slideBlock(slides, src),
    }, { images: await pics([...new Set([...target.map((c) => c.image_slide).filter(Boolean), ...src.filter((n) => heavy.includes(n))])]), check: (d) => S.checkFactcheck(d.checks, target), maxTokens: 5000, log });
    calls++;
    if (r.data) cards = S.applyFactcheck(cards, r.data.checks);
  };
  await factcheck();

  let gaps = [];
  if (questions.length) {
    await sleep(GAP_MS);
    onStep('Testing against exam questions');
    const ans = [...new Set(questions.flatMap((q) => q.slides || []))].filter((x) => all.includes(x));
    const r = await step('08_abdeckungstest', {
      FRAGEN_DES_KAPITELS: qBlock, FOLIEN: S.slideBlock(slides, ans.length ? ans : null),
      KARTEN: JSON.stringify(cards.filter((c) => !c.struck).map(({ card_key, question, back }) => ({ card_key, question, back }))),
    }, { check: (d) => S.checkCoverage(d.results, qids), maxTokens: 3000, log });
    calls++;
    gaps = S.missingPoints(r.data?.results || []);
    if (gaps.length) {
      const before = new Map(cards.map((c) => [c.card_key, c.back]));
      await fill(gaps);
      const changed = new Set(cards.filter((c) => before.get(c.card_key) !== c.back).map((c) => c.card_key));
      if (changed.size) await factcheck(changed);
    }
  }

  const final = check(cards, notCovered);
  const names = concepts.map((c) => String(c.title || c).toLowerCase());
  const out = S.toAppCards(cards).map((c) => ({ ...c, front: c.front.replace(/^[^\n]*:\n/, '') })).map((c) => ({ ...c, concept: names.includes(String(c.concept || '').toLowerCase()) ? concepts[names.indexOf(String(c.concept).toLowerCase())].title || c.concept : '' }));
  // a card whose answer is a table or diagram carries the slide picture on its answer side
  if (image) for (const c of out) if (c.imageSlide) { const url = await image(c.imageSlide); if (url) { c.image = url; c.imageOnBack = true; } }
  const open = [
    ...final.missingSlides.map((x) => `Page ${x} has no card.`),
    ...final.missingQids.map((q) => `Exam question ${q} has no card: ${questions.find((x) => x.qid === q)?.text || ''}`),
  ];
  return { cards: out, open, calls, skipped: notCovered };
}
