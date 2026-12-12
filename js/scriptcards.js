// Pure helpers for the script-to-cards pipeline (see pipeline/BAUANLEITUNG.md).
// The AI writes the content, this file checks that nothing is missing: every slide, every exam question, every card.
// No imports on purpose, so node can test this file on its own.

// ---------- slides ----------

/** A slide is "image heavy" when its text alone does not carry it: little text, or a table of short number lines. */
export function isImageHeavy(text) {
  const t = String(text || '').trim();
  const w = t ? t.split(/\s+/).length : 0;
  if (w < 40) return true;
  const lines = t.split('\n').map((l) => l.trim()).filter(Boolean);
  const numeric = lines.filter((l) => /\d/.test(l) && l.split(/\s+/).length <= 6).length;
  return lines.length >= 8 && numeric / lines.length > 0.5;
}

/** "=== Folie N ===" blocks for the given slide numbers. slides: [{ n, title, text }] (n is 1-based and global). */
export function slideBlock(slides, nums = null) {
  const want = nums ? new Set(nums) : null;
  return slides.filter((s) => !want || want.has(s.n))
    .map((s) => `=== Folie ${s.n} ===\n${[s.title, s.text].filter(Boolean).join('\n')}`.trim())
    .join('\n\n');
}

/** The first two lines of every slide, for the outline step. */
export function titleBlock(slides) {
  return slides.map((s) => {
    const lines = [s.title, ...String(s.text || '').split('\n')].map((l) => String(l || '').trim()).filter(Boolean).slice(0, 2);
    return `=== Folie ${s.n} === ${lines.join(' | ').slice(0, 160)}`;
  }).join('\n');
}

/** Fill {{NAME}} placeholders. A placeholder left over is a bug and throws. */
export function fill(template, vars) {
  const out = String(template).replace(/\{\{([A-Z_]+)\}\}/g, (m, k) => (k in vars ? String(vars[k] ?? '') : m));
  const left = out.match(/\{\{[A-Z_]+\}\}/g);
  if (left) throw new Error(`Prompt placeholder not filled: ${[...new Set(left)].join(', ')}`);
  return out;
}

// ---------- a small JSON schema check (the subset used in pipeline/schemas) ----------

/** Returns a list of problems as plain sentences; empty when the value fits the schema. */
export function validate(value, schema, path = 'answer') {
  const out = [];
  const walk = (v, s, p) => {
    if (v === null || v === undefined) {
      if (s.nullable) return;
      out.push(`${p} is missing`);
      return;
    }
    const type = s.type;
    if (type === 'object') {
      if (typeof v !== 'object' || Array.isArray(v)) { out.push(`${p} must be an object`); return; }
      for (const k of s.required || []) if (v[k] === undefined) out.push(`${p}.${k} is missing`);
      for (const [k, sub] of Object.entries(s.properties || {})) if (v[k] !== undefined) walk(v[k], sub, `${p}.${k}`);
    } else if (type === 'array') {
      if (!Array.isArray(v)) { out.push(`${p} must be a list`); return; }
      v.forEach((x, i) => walk(x, s.items || {}, `${p}[${i}]`));
    } else if (type === 'string') {
      if (typeof v !== 'string') out.push(`${p} must be text`);
      else if (s.enum && !s.enum.includes(v)) out.push(`${p} is "${v}", allowed: ${s.enum.join(', ')}`);
    } else if (type === 'integer') {
      if (!Number.isInteger(v)) out.push(`${p} must be a whole number`);
    } else if (type === 'number') {
      if (typeof v !== 'number' || !Number.isFinite(v)) out.push(`${p} must be a number`);
    } else if (type === 'boolean') {
      if (typeof v !== 'boolean') out.push(`${p} must be true or false`);
    }
  };
  walk(value, schema, path);
  return out.slice(0, 30);
}

// ---------- step B: chapters ----------

export function checkChapters(chapters, n) {
  const p = [];
  if (!chapters.length) return ['There are no chapters.'];
  const sorted = [...chapters].sort((a, b) => a.first_slide - b.first_slide);
  if (sorted[0].first_slide !== 1) p.push(`The first chapter must start at slide 1, it starts at ${sorted[0].first_slide}.`);
  if (sorted[sorted.length - 1].last_slide !== n) p.push(`The last chapter must end at slide ${n}, it ends at ${sorted[sorted.length - 1].last_slide}.`);
  sorted.forEach((c, i) => {
    if (c.first_slide > c.last_slide) p.push(`Chapter ${c.chapter_id} has the range ${c.first_slide}–${c.last_slide}.`);
    const next = sorted[i + 1];
    if (next && next.first_slide !== c.last_slide + 1) p.push(`Between ${c.chapter_id} (ends ${c.last_slide}) and ${next.chapter_id} (starts ${next.first_slide}) slides are missing or overlap.`);
    const size = c.last_slide - c.first_slide + 1;
    if (size > 80) p.push(`Chapter ${c.chapter_id} has ${size} slides. Split it at a subchapter, at most 60 slides.`);
  });
  return p;
}

/** When the outline step fails: fixed pieces of about `size` slides. */
export function fallbackChapters(n, size = 40) {
  const out = [];
  for (let a = 1, i = 1; a <= n; a += size, i++) out.push({ chapter_id: `K${i}`, title: `Teil ${i}`, first_slide: a, last_slide: Math.min(n, a + size - 1) });
  return out;
}

/** Split chapters that are too big for one call into parts of at most `max` slides. */
export function splitChapters(chapters, max = 60) {
  const out = [];
  for (const c of chapters) {
    const size = c.last_slide - c.first_slide + 1;
    if (size <= max) { out.push(c); continue; }
    const parts = Math.ceil(size / max);
    const step = Math.ceil(size / parts);
    for (let k = 0; k < parts; k++) {
      const a = c.first_slide + k * step;
      out.push({ ...c, chapter_id: `${c.chapter_id}${String.fromCharCode(97 + k)}`, first_slide: a, last_slide: Math.min(c.last_slide, a + step - 1) });
    }
  }
  return out;
}

// ---------- step C: exam questions ----------

/** A rough count of sub-questions in an exam text, to check the AI did not skip any: "a)", "b)", "7a", ... */
export function countMarkers(text) {
  const t = String(text || '');
  const letters = t.match(/(^|\n)\s*[a-z]\)\s/g) || [];
  return letters.length;
}

export function questionIds(docNo, list) {
  const seen = new Map();
  return list.map((q) => {
    let base = `E${docNo}-${String(q.local_no || '').replace(/\s+/g, '').slice(0, 40) || 'q'}`;
    const k = seen.get(base) || 0;
    seen.set(base, k + 1);
    if (k) base += `-${k + 1}`;
    return { ...q, qid: base };
  });
}

// ---------- step D: questions to chapters ----------

export function checkAssignments(list, qids, chapters, n) {
  const p = [];
  const ids = new Set(chapters.map((c) => c.chapter_id));
  const got = new Map();
  for (const a of list) {
    if (!qids.includes(a.qid)) { p.push(`qid ${a.qid} does not exist.`); continue; }
    if (got.has(a.qid)) p.push(`qid ${a.qid} is listed twice.`);
    got.set(a.qid, a);
    for (const c of a.chapter_ids || []) if (!ids.has(c)) p.push(`qid ${a.qid} points to chapter ${c}, which does not exist.`);
    if (a.in_script && !(a.chapter_ids || []).length) p.push(`qid ${a.qid} is in the script but has no chapter.`);
    for (const s of a.slides || []) if (s < 1 || s > n) p.push(`qid ${a.qid} points to slide ${s}, outside 1–${n}.`);
  }
  const missing = qids.filter((q) => !got.has(q));
  if (missing.length) p.push(`These questions are missing: ${missing.join(', ')}.`);
  return p;
}

/**
 * Trust the slide numbers over the chapter names: a question goes to the chapters its answer slides lie in.
 * partial: only some chapters are worked on, so a question whose slides all lie elsewhere is left out of this run.
 * Questions without slide numbers keep the chapters the AI named, except in a partial run, where they are left out:
 * nothing shows that they belong to the slides worked on.
 */
export function fitAssignments(list, chapters, { partial = false } = {}) {
  const ranged = chapters.filter((c) => c.first_slide && c.last_slide);
  if (!ranged.length) return list;
  return list.map((a) => {
    const slides = a.slides || [];
    if (!slides.length) return partial ? { ...a, chapter_ids: [], in_script: false, note: 'außerhalb der bearbeiteten Folien' } : a;
    // one chapter per question: the one that holds most of its slides (the first on a tie), so two chapters
    // do not write the same card
    const count = (c) => slides.filter((n) => n >= c.first_slide && n <= c.last_slide).length;
    const best = ranged.reduce((b, c) => (count(c) > (b ? count(b) : 0) ? c : b), null);
    if (best) return { ...a, chapter_ids: [best.chapter_id] };
    if (partial) return { ...a, chapter_ids: [], in_script: false, note: 'außerhalb der bearbeiteten Folien' };
    return a;
  });
}

/** Questions per chapter: Map(chapter_id -> [question]). questions carry qid and text. With chapters, a question only
 * carries the slides that lie in that chapter. */
export function questionsByChapter(questions, assignments, chapters = []) {
  const byQ = new Map(assignments.map((a) => [a.qid, a]));
  const range = new Map(chapters.filter((c) => c.first_slide && c.last_slide).map((c) => [c.chapter_id, c]));
  const out = new Map();
  for (const q of questions) {
    const a = byQ.get(q.qid);
    for (const c of a?.chapter_ids || []) {
      if (!out.has(c)) out.set(c, []);
      const r = range.get(c);
      const slides = (a.slides || []).filter((n) => !r || (n >= r.first_slide && n <= r.last_slide));
      out.get(c).push({ ...q, slides });
    }
  }
  return out;
}

// ---------- step E: classify slides ----------

export function checkClassification(list, from, to, questions = []) {
  const p = [];
  const got = new Map();
  for (const x of list) {
    if (x.slide < from || x.slide > to) { p.push(`Slide ${x.slide} is outside this chapter (${from}–${to}).`); continue; }
    if (got.has(x.slide)) p.push(`Slide ${x.slide} is listed twice.`);
    got.set(x.slide, x);
    if (x.decision === 'ueberspringen' && !x.skip_reason) p.push(`Slide ${x.slide} is skipped without skip_reason.`);
  }
  const missing = [];
  for (let s = from; s <= to; s++) if (!got.has(s)) missing.push(s);
  if (missing.length) p.push(`These slides are missing, every slide needs exactly one entry: ${missing.join(', ')}.`);
  // a slide that holds the answer to an exam question must not be skipped, unless it is a calculation example
  for (const q of questions) {
    for (const s of q.slides || []) {
      const x = got.get(s);
      if (x && x.decision === 'ueberspringen' && x.skip_reason !== 'rechenbeispiel_uebung' && x.skip_reason !== 'duplikat_folie') {
        p.push(`Slide ${s} holds the answer to ${q.qid} but is skipped as ${x.skip_reason}. Mark it "karte".`);
      }
    }
  }
  return p;
}

/** Slides marked "karte", after the check above. Slides of questions are added even if the AI skipped them. */
export function keepSlides(list, questions = [], from = -Infinity, to = Infinity) {
  const keep = new Set(list.filter((x) => x.decision === 'karte').map((x) => x.slide));
  const skip = new Map(list.map((x) => [x.slide, x]));
  for (const q of questions) for (const s of q.slides || []) {
    if (s < from || s > to) continue; // another chapter's slide
    const x = skip.get(s);
    if (!x || (x.skip_reason !== 'rechenbeispiel_uebung' && x.skip_reason !== 'duplikat_folie')) keep.add(s);
  }
  return [...keep].sort((a, b) => a - b);
}

// ---------- step F/G: cards ----------

const lines = (s) => String(s || '').split('\n').map((l) => l.trim()).filter(Boolean);

// remarks about the material on a card back ("in den Folien nicht definiert")
const META = /(bereitgestellten|vorliegenden|diesen) (folien|material|unterlagen)|in den folien (nicht|kein)|im (skript|material) (nicht|kein)|nicht in dieser form|wird nicht (näher )?(erläutert|definiert)/i;
const NOT_ASKED = /abgefragt|fragenkatalog|klausur|prüfung|pruefung|lernfrage|exam|not asked/i;
// a reason that also names a skip category of the rulebook stands on its own
// these say outright that the exam is the only reason
const NOT_ASKED_ONLY = /ohne (eigen[^ ]* )?(prüfungsfrage|pruefungsfrage)|prüfungsrelevan|pruefungsrelevan|prüfungsbezug|pruefungsbezug|nicht abgefragt|im fragenkatalog nicht|nicht im fragenkatalog|not asked/i;
const SKIP_KIND = /beispiel|gliederung|agenda|statistik|chart|rechen|literatur|organisator|orga\b|zitat|wiederhol|recap|titel|example|outline|duplikat|doppelt|übersicht|video|umfrage|danke|quelle|screenshot|fallstudie|histor|zeitleiste|überleitung|zwischenfolie/i;

/**
 * Check the cards of one chapter. keep: slide numbers that need a card. qids: questions of this chapter.
 * notCovered: [{slide, reason}] the AI gave for slides it left out on purpose.
 * Returns { problems: [sentence], missingSlides: [n], missingQids: [qid] }.
 */
/** At most this many cards for a stretch of slides: the rulebook's density, one card per 3 slides for a lecture
 * series or practical script, one per 2 for a theory-heavy main lecture. */
export function maxCards(slideCount, course = '') {
  return Math.max(3, Math.ceil(slideCount / (/hauptvorlesung|theorie/.test(course) ? 2 : 3)));
}

const CALC = /^(ermitteln|berechnen|errechnen|bestimmen) sie|rechnerische|\d[\d.]*\s?(€|euro|eur)\b/i;

export function checkChapterCards(cards, { keep = [], qids = [], from = 1, to = 1e9, notCovered = [], max = 0, noCalc = false } = {}) {
  const problems = [];
  const live = cards.filter((c) => !c.struck);
  if (max && live.length > max) problems.push(`There are ${live.length} cards for ${to - from + 1} slides. The rulebook asks for at most ${max} here. Put cards on the same concept together: the parts of one model, one balance sheet or one framework go on one card. Every slide and every exam question stays covered.`);
  if (noCalc) for (const c of live) if (CALC.test(c.question || '')) problems.push(`Card ${c.card_key} is a calculation card. The exam asks knowledge only: ask for the formula and what it says, without the numbers of an exercise.`);
  const keys = new Set();
  const covered = new Set();
  const answered = new Set();
  const fronts = new Map();
  cards.forEach((c) => {
    const name = c.card_key || '(no key)';
    if (keys.has(c.card_key)) problems.push(`card_key ${name} is used twice.`);
    keys.add(c.card_key);
    if (!String(c.question || '').trim()) problems.push(`Card ${name} has no question.`);
    if (!String(c.back || '').trim() && !c.image_slide) problems.push(`Card ${name} has neither a back nor an image_slide.`);
    if (!(c.source_slides || []).length) problems.push(`Card ${name} has no source_slides.`);
    for (const s of c.source_slides || []) {
      if (s < from || s > to) problems.push(`Card ${name} names slide ${s}, outside this chapter (${from}–${to}).`);
      covered.add(s);
    }
    if (c.image_slide && (c.image_slide < from || c.image_slide > to)) problems.push(`Card ${name} uses image_slide ${c.image_slide}, outside this chapter.`);
    if (lines(c.back).length > 22) problems.push(`Card ${name} has ${lines(c.back).length} lines on the back. Split it or shorten it to the core.`);
    if (META.test(c.back || '')) problems.push(`Card ${name} talks about the slides or the material instead of teaching. Write only the content on the back.`);
    if (/\(abgeleitet\)/.test(c.back || '') && !c.derived) problems.push(`Card ${name} has a line marked "(abgeleitet)" but derived is false.`);
    for (const q of c.question_ids || []) answered.add(q);
    const f = String(c.question || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    if (f && fronts.has(f)) problems.push(`Cards ${fronts.get(f)} and ${name} ask the same question.`);
    fronts.set(f, name);
  });
  // A slide marked for a card may only be left out for a reason the rulebook names (example, outline, statistics,
  // calculation …). "Not asked in the exam" or "already on card X" are no reasons: the slide then counts as missing,
  // and if its content is on another card, that card has to name it in source_slides.
  const keepSet = new Set(keep);
  const badReason = (r) => NOT_ASKED_ONLY.test(r) || !SKIP_KIND.test(r);
  const refused = notCovered.filter((x) => keepSet.has(x.slide) && badReason(String(x.reason || '')));
  for (const x of refused) {
    problems.push(NOT_ASKED.test(x.reason || '')
      ? `Slide ${x.slide} was left out because it is not asked in the exam material. That is no reason here: the slide was marked for a card. Put it on a card.`
      : `Slide ${x.slide} was left out as "${String(x.reason || '').slice(0, 80)}". That is no skip reason of the rulebook. Put its content on a card and name the slide in that card's source_slides.`);
  }
  const left = new Set(notCovered.filter((x) => !refused.includes(x)).map((x) => x.slide));
  const missingSlides = keep.filter((s) => !covered.has(s) && !left.has(s));
  const missingQids = qids.filter((q) => !answered.has(q));
  if (missingSlides.length) problems.push(`These slides are in no card's source_slides and not in not_covered: ${missingSlides.join(', ')}.`);
  if (missingQids.length) problems.push(`These questions are in no card's question_ids: ${missingQids.join(', ')}.`);
  return { problems, missingSlides, missingQids };
}

/** Apply a gap-fill answer: extended cards replace their old version, new cards are added. */
export function applyGapFill(cards, { new_cards = [], extended_cards = [] } = {}) {
  const byKey = new Map(cards.map((c) => [c.card_key, c]));
  for (const c of extended_cards) {
    if (byKey.has(c.card_key)) byKey.set(c.card_key, { ...byKey.get(c.card_key), ...c, filled: true });
  }
  const out = [...byKey.values()];
  for (const c of new_cards) {
    let key = c.card_key;
    while (byKey.has(key)) key += '+';
    byKey.set(key, c);
    out.push({ ...c, card_key: key, filled: true });
  }
  return out;
}

// ---------- step H: fact check ----------

export function checkFactcheck(checks, cards) {
  const want = new Set(cards.map((c) => c.card_key));
  const got = new Set(checks.map((c) => c.card_key));
  const p = [];
  const missing = [...want].filter((k) => !got.has(k));
  if (missing.length) p.push(`These cards have no check: ${missing.join(', ')}.`);
  for (const c of checks) if (c.verdict === 'korrigiert' && !c.corrected_back && !c.corrected_question) p.push(`Card ${c.card_key} is "korrigiert" without corrected_back or corrected_question.`);
  return p;
}

/** Corrections replace the text, "streichen" marks the card as struck (it stays visible in the review). */
export function applyFactcheck(cards, checks) {
  const by = new Map(checks.map((c) => [c.card_key, c]));
  return cards.map((c) => {
    const k = by.get(c.card_key);
    if (!k || k.verdict === 'ok') return { ...c, checked: true };
    if (k.verdict === 'streichen') return { ...c, checked: true, struck: true, note: k.reason };
    return {
      ...c,
      checked: true,
      corrected: true,
      question: k.corrected_question || c.question,
      back: k.corrected_back || c.back,
      note: k.reason,
      before: { question: c.question, back: c.back },
    };
  });
}

// ---------- step I: coverage ----------

export function checkCoverage(results, qids) {
  const got = new Set(results.map((r) => r.qid));
  const missing = qids.filter((q) => !got.has(q));
  return missing.length ? [`These questions have no result: ${missing.join(', ')}.`] : [];
}

export const missingPoints = (results) => results.flatMap((r) => (r.missing_points || []).map((m) => `${r.qid}: ${m}`));

// ---------- step J: possible duplicates ----------

const STOP = new Set(['und', 'der', 'die', 'das', 'ist', 'sind', 'was', 'wie', 'welche', 'the', 'and', 'what', 'are', 'is', 'how', 'of', 'to', 'in', 'a', 'an', 'von', 'für', 'mit', 'ein', 'eine']);
const tokenSet = (s) => new Set(String(s || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3 && !STOP.has(w)));

/** Similarity of two cards by shared words in question and back (0..1). */
export function similarity(a, b) {
  const x = tokenSet(`${a.question} ${a.question} ${a.back}`), y = tokenSet(`${b.question} ${b.question} ${b.back}`);
  if (!x.size || !y.size) return 0;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / Math.min(x.size, y.size);
}

/** Pairs of live cards that may say the same, most similar first. Two cards that answer the same exam question
 * are always a pair, however different their words. */
export function duplicatePairs(cards, threshold = 0.6) {
  const live = cards.filter((c) => !c.struck);
  const out = [];
  for (let i = 0; i < live.length; i++) {
    for (let j = i + 1; j < live.length; j++) {
      const s = similarity(live[i], live[j]);
      const sameQ = (live[i].question_ids || []).some((q) => (live[j].question_ids || []).includes(q));
      if (s >= threshold || sameQ) out.push({ a: live[i].card_key, b: live[j].card_key, s: Math.round(Math.max(s, sameQ ? threshold : 0) * 100) / 100 });
    }
  }
  return out.sort((p, q) => q.s - p.s);
}

export function applyMerge(cards, a, b, merged) {
  return cards.flatMap((c) => {
    if (c.card_key === a) return [{ ...c, ...merged, card_key: a, merged: [a, b] }];
    if (c.card_key === b) return [];
    return [c];
  });
}

// ---------- summary for the review ----------

/** Everything the person should look at before the cards go into the deck. */
export function openPoints({ questions = [], assignments = [], chapters = [] }) {
  const out = [];
  for (const a of assignments) if (!a.in_script && a.note !== 'außerhalb der bearbeiteten Folien') out.push({ kind: 'not_in_script', ref: a.qid, text: a.note });
  for (const ch of chapters) {
    for (const s of ch.missingSlides || []) out.push({ kind: 'slide_without_card', ref: `${ch.chapter_id} Folie ${s}`, text: '' });
    for (const q of ch.missingQids || []) out.push({ kind: 'question_without_card', ref: q, text: questions.find((x) => x.qid === q)?.text || '' });
    for (const n of ch.notCovered || []) out.push({ kind: 'not_covered', ref: `${ch.chapter_id} ${n.slide ?? n.ref}`, text: n.reason });
    for (const m of ch.missingPoints || []) out.push({ kind: 'coverage_gap', ref: ch.chapter_id, text: m });
  }
  return out;
}

/** The cards in the app's format: front = chapter line + question, back = back text. Struck cards are left out. */
export function toAppCards(cards) {
  return cards.filter((c) => !c.struck).map((c) => ({
    type: 'flashcard',
    front: `${c.chapter_label}:\n${c.question}`,
    back: String(c.back || '').trim(),
    concept: c.concept || '',
    imageSlide: c.image_slide || null,
    sourceSlides: c.source_slides || [],
    questionIds: c.question_ids || [],
    flags: ['derived', 'corrected', 'filled', 'merged'].filter((f) => c[f]),
  }));
}

// ---------- language ----------

const DE = /\b(und|der|die|das|nicht|ist|sind|wird|werden|für|mit|von|auf|bei|einer|eines|oder)\b/gi;
const EN = /\b(and|the|of|is|are|for|with|from|on|by|which|that|this|or|be)\b/gi;
/** 'de' or 'en' from the words of the slides. */
export function guessLanguage(text) {
  const t = String(text || '').slice(0, 60000);
  return (t.match(DE) || []).length >= (t.match(EN) || []).length ? 'de' : 'en';
}
