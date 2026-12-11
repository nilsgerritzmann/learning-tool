// The card queue. Cards are written per module, one module at a time, and only when the plan needs them.
// The state of each module sits on the module itself (concept.gen), so it survives a reload and syncs.
//   gen.state: queued | running | paused | review | done | nomaterial | failed
// New cards are stored as drafts. They only go live after the person checked them (see model.reviewCards).
import { all, get } from './store.js';
import * as P from './plan.js';
import * as M from './model.js';
import * as AI from './ai.js';
import * as PL from './pipeline.js';
import { pageImage } from './localfiles.js';
import { similarity } from './scriptcards.js';
import { assignSections, assignByPages, piecesOf, allot, budgetFor, CAP } from './chunk.js';

export { CAP };
const GAP_MS = 1500;           // pause between two requests, to be gentle with free limits
const STALE_MS = 10 * 60000;   // a "running" mark of another device older than this is dead

const DEVICE = (() => { try { let d = localStorage.getItem('lt-device'); if (!d) { d = Math.random().toString(36).slice(2, 10); localStorage.setItem('lt-device', d); } return d; } catch { return 'x'; } })();

const listeners = new Set();
export const onQueue = (fn) => listeners.add(fn);
const emit = () => listeners.forEach((fn) => { try { fn(); } catch (e) { console.error(e); } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();

export const genOf = (c) => c?.gen || null;
const orderedLeaves = (topicId) => P.leaves(topicId);

// ---------- material ----------
function sourcesOf(topicId) {
  return all('snippets')
    .filter((s) => s.topicId === topicId && s.conceptId === '' && (s.bucket === 'material' || s.bucket === 'other') && (s.sections || []).length)
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
    .map((s) => ({ id: s.id, title: s.title, sections: s.sections }));
}

/** Sections of the uploaded documents that belong to each module of a topic: Map(moduleId -> sections). */
export function materialMap(topicId) {
  const leaves = orderedLeaves(topicId);
  const sources = sourcesOf(topicId);
  // a topic built from one script with buildTree knows the pages of each section
  const material = sources.filter((s) => get('snippets', s.id)?.bucket === 'material');
  if (material.length === 1 && leaves.length && leaves.every((l) => Array.isArray(l.pages) && l.pages[0] > 0)) {
    return assignByPages(leaves.map((l) => ({ id: l.id, pages: l.pages })), material[0]);
  }
  const mods = leaves.map((l) => ({ id: l.id, title: l.title, units: l.units }));
  return assignSections(mods, sources);
}

export function hasMaterial(topicId) { return sourcesOf(topicId).length > 0; }

/** The text a module's cards are written from: sections of the documents plus material added to the module by hand. */
function moduleSections(concept) {
  const mine = materialMap(concept.topicId).get(concept.id) || [];
  const added = all('snippets').filter((s) => s.conceptId === concept.id && (s.text || '').trim())
    .map((s) => ({ sourceId: s.id, source: s.title, title: s.title || '', text: s.text }));
  return [...mine, ...added];
}

// ---------- state ----------
const stateOf = (c) => c.gen?.state || '';

export function summary(topicId) {
  const ls = orderedLeaves(topicId);
  const by = (s) => ls.filter((l) => stateOf(l) === s);
  return { queued: by('queued'), running: by('running'), paused: by('paused'), review: by('review'), failed: by('failed'), nomaterial: by('nomaterial'), done: by('done') };
}

export const draftsOf = (conceptId) => all('cards').filter((c) => c.conceptId === conceptId && c.status === 'draft');
export const reviewCount = (topicId) => all('cards').filter((c) => c.topicId === topicId && c.status === 'draft').length;

export async function enqueue(conceptId) {
  const c = get('concepts', conceptId);
  if (!c || ['queued', 'running', 'review'].includes(stateOf(c))) return;
  await M.setGen(conceptId, { state: 'queued', at: nowIso() });
  emit();
  pump();
}

export async function cancel(conceptId) {
  const c = get('concepts', conceptId);
  if (!c || stateOf(c) === 'running') return;
  await M.setGen(conceptId, null);
  emit();
}

/** Modules that have no cards yet and no queue state, in course order. */
function candidates(topicId) {
  const hasCards = new Set(all('cards').filter((c) => c.topicId === topicId && c.status !== 'suspended').map((c) => c.conceptId));
  return orderedLeaves(topicId).filter((l) => !l.gen && !hasCards.has(l.id));
}

/**
 * Put as many modules in the queue as the plan needs: enough new cards for the next three days.
 * Cards waiting for a check count as available. Returns how many modules were added.
 */
export async function planQueue(topic, { extra = 0 } = {}) {
  if (!AI.aiReady() || !hasMaterial(topic.id)) return 0;
  const p = P.topicPlan(topic);
  const waiting = all('concepts').filter((c) => c.topicId === topic.id && ['queued', 'running'].includes(stateOf(c))).length;
  let buffer = p.newLeft + p.drafts + waiting * Math.round(CAP * 0.8);
  const need = Math.max(p.newPerDay, 5) * 3;
  const map = materialMap(topic.id);
  let added = 0;
  for (const l of candidates(topic.id)) {
    if (!(map.get(l.id) || []).length && !all('snippets').some((s) => s.conceptId === l.id)) continue; // nothing to write from
    if (added >= extra && buffer >= need) break;
    await M.setGen(l.id, { state: 'queued', at: nowIso() });
    buffer += Math.round(CAP * 0.8);
    added++;
  }
  if (added) { emit(); pump(); }
  return added;
}

// ---------- the worker ----------
let pumping = false;
let timer = null;

function earliestRetry() {
  const rest = AI.restingList().map((r) => r.until);
  return rest.length ? Math.min(...rest) : Date.now() + 10 * 60000;
}

async function writeModule(concept) {
  const topic = get('topics', concept.topicId);
  if (topic?.course) return writeWithPipeline(topic, concept);
  const pieces = piecesOf(moduleSections(concept));
  if (!pieces.length) { await M.setGen(concept.id, { state: 'nomaterial', at: nowIso() }); return; }
  const lens = pieces.map((p) => p.text.length);
  const counts = allot(lens, budgetFor(lens.reduce((a, b) => a + b, 0)));
  const existing = all('cards').filter((c) => c.conceptId === concept.id && c.status === 'active' && P.isKnowledge(c)).map((c) => c.front);
  const out = [];
  for (let i = 0; i < pieces.length; i++) {
    if (i) await sleep(GAP_MS);
    const cards = await AI.makeCards({ topic, path: P.pathOf(concept), concept, concepts: concept.concepts || [], text: pieces[i].text, depth: concept.depth || 'core', exactly: counts[i], existing: [...existing, ...out.map((c) => c.front)] });
    out.push(...cards.map((c) => ({ ...c, sourceIds: pieces[i].sourceIds })));
  }
  const cards = out.slice(0, CAP);
  if (!cards.length) throw new AI.AIError('No card came back for this module.', 'other');
  if (!get('concepts', concept.id)) return; // the module was deleted while its cards were written
  await M.addDrafts(concept, cards);
  await M.setGen(concept.id, { state: 'review', n: cards.length, at: nowIso() });
}

// ---------- topics made with New topic: the script pipeline (pipeline/BAUANLEITUNG.md) ----------
const MAX_SLIDES = 45; // pages per call; a longer section is written in parts

/** The pages of a section as numbered slides: script page numbers when known, else 1..k. */
function slidesOf(concept) {
  const secs = moduleSections(concept);
  let next = Math.max(0, ...secs.map((x) => x.page || 0));
  return secs.map((x) => ({ n: x.page || ++next, page: x.page || 0, title: x.title || '', text: x.text || '', sourceId: x.sourceId }));
}

/** Exam questions of a topic, read once from its exam documents and assigned to its sections. */
async function ensureExamQuestions(topic) {
  if (Array.isArray(topic.examQuestions)) return topic.examQuestions;
  const exams = all('snippets').filter((s) => s.topicId === topic.id && s.bucket === 'exam' && (s.text || '').trim());
  if (!exams.length) { await M.updateTopic(topic.id, { examQuestions: [] }); return []; }
  const leaves = orderedLeaves(topic.id);
  const keyOf = new Map(leaves.map((l, i) => [l.id, `M${i + 1}`]));
  const modules = leaves.map((l) => ({ key: keyOf.get(l.id), title: P.pathOf(l).join(' - '), from: l.pages?.[0], to: l.pages?.[1] }));
  const paged = leaves.every((l) => Array.isArray(l.pages));
  const slides = paged ? [...new Map(leaves.flatMap((l) => slidesOf(l)).map((x) => [x.n, x])).values()].sort((a, b) => a.n - b.n) : [];
  let qs = [];
  try {
    qs = await PL.examQuestions({ exams: exams.map((e) => ({ name: e.title, text: e.text })), modules, slides });
  } catch (err) {
    if (['limit', 'busy', 'auth'].includes(err?.kind)) throw err; // try again when the AI is back
    console.error(err); // the exams could not be read: write the cards without them rather than not at all
  }
  const idOf = new Map([...keyOf].map(([id, k]) => [k, id]));
  const list = qs.map((q) => ({ ...q, moduleIds: q.moduleKeys.map((k) => idOf.get(k)).filter(Boolean) }));
  await M.updateTopic(topic.id, { examQuestions: list });
  await autoProfile(topic.id, exams);
  return list;
}

/** A topic with exams but no exam profile gets one written once, so mock exams and questions follow the real exam. */
async function autoProfile(topicId, exams) {
  const t = get('topics', topicId);
  if (!t || (t.examProfile?.text || '').trim() || t.profileTried) return;
  try {
    const text = exams.map((e) => `--- ${e.title} ---\n${e.text}`).join('\n\n');
    const prof = await AI.makeExamProfile({ topic: t, text });
    await M.setExamProfile(topicId, { text: prof, sources: exams.map((e) => e.title) });
    await M.updateTopic(topicId, { profileTried: true });
  } catch (err) {
    if (!['limit', 'busy'].includes(err?.kind)) await M.updateTopic(topicId, { profileTried: true });
  }
}

async function writeWithPipeline(topic, concept) {
  if (!get('topics', topic.id) || !get('concepts', concept.id)) return; // deleted meanwhile
  const slides = slidesOf(concept);
  if (!slides.length) { await M.setGen(concept.id, { state: 'nomaterial', at: nowIso() }); return; }
  const g0 = get('concepts', concept.id)?.gen;
  if (g0?.state === 'running' && !Array.isArray(get('topics', topic.id)?.examQuestions)) await M.setGen(concept.id, { ...g0, step: 'Reading the exam questions' }).then(emit);
  const questions = (await ensureExamQuestions(topic)).filter((q) => (q.moduleIds || []).includes(concept.id));
  const label = P.pathOf(concept).join(' - ');
  const parts = [];
  for (let i = 0; i < slides.length; i += MAX_SLIDES) parts.push(slides.slice(i, i + MAX_SLIDES));
  const cards = [], open = [];
  for (let i = 0; i < parts.length; i++) {
    if (i) await sleep(GAP_MS);
    const nums = new Set(parts[i].map((x) => x.n));
    // a question goes to the part that holds its pages, or to the first part
    const qs = questions.filter((q) => (q.slides || []).some((n) => nums.has(n)) || (i === 0 && !(q.slides || []).some((n) => slides.some((x) => x.n === n))));
    let res;
    try {
      const byN = new Map(parts[i].map((x) => [x.n, x]));
      const image = async (n) => {
        const x = byN.get(n);
        if (!x?.page || !x.sourceId) return '';
        // a script made of several files: find the file of this page and its page inside that file
        const parts = get('snippets', x.sourceId)?.parts;
        const k = parts ? parts.findIndex((p) => x.page >= p.from && x.page <= p.to) : -1;
        return k >= 0 ? pageImage(`${x.sourceId}#${k}`, x.page - parts[k].from + 1) : pageImage(x.sourceId, x.page);
      };
      const onStep = (what) => { const g = get('concepts', concept.id)?.gen; if (g?.state === 'running') M.setGen(concept.id, { ...g, step: parts.length > 1 ? `${what} (part ${i + 1} of ${parts.length})` : what }).then(emit).catch(() => {}); };
      res = await PL.writeSection({ label, key: `P${i + 1}`, slides: parts[i], questions: qs, concepts: concept.concepts || [], course: topic.course, examKind: topic.examKind || 'wissen', image, onStep });
    } catch (err) {
      if (['limit', 'busy', 'auth'].includes(err?.kind)) throw err;
      // the pipeline could not finish: fall back to the simple cards, so the section is not left empty
      const text = parts[i].map((x) => `## ${x.title}\n${x.text}`).join('\n\n');
      const simple = await AI.makeCards({ topic, path: P.pathOf(concept), concept, concepts: concept.concepts || [], text, depth: 'exam' });
      res = { cards: simple, open: [`Written the simple way: ${err.message}`] };
    }
    const src = [...new Set(parts[i].map((x) => x.sourceId).filter(Boolean))];
    cards.push(...res.cards.map((c) => ({ ...c, sourceIds: src })));
    open.push(...res.open);
  }
  if (!get('concepts', concept.id)) return; // the section was deleted while its cards were written
  if (!cards.length) { await M.setGen(concept.id, { state: 'done', n: 0, open, at: nowIso() }); return; }
  // a card that says about the same as one the topic already has (from another section) is marked for the check
  const others = all('cards').filter((x) => x.topicId === topic.id && x.conceptId !== concept.id && x.status !== 'suspended' && P.isKnowledge(x))
    .map((x) => ({ question: x.front, back: x.back, front: x.front }));
  for (const c of cards) {
    let best = null, bs = 0;
    for (const o of others) { const v = similarity({ question: c.front, back: c.back }, o); if (v > bs) { bs = v; best = o; } }
    if (best && bs >= 0.6) { c.similarTo = best.front.slice(0, 140); c.flags = [...(c.flags || []), 'similar']; }
  }
  await M.addDrafts(concept, cards);
  await M.setGen(concept.id, { state: 'review', n: cards.length, open, at: nowIso() });
}

export async function pump() {
  if (pumping) return;
  pumping = true;
  try {
    for (;;) {
      const order = new Map();
      all('topics').forEach((t) => P.flatTree(t.id).forEach((x, i) => order.set(x.node.id, i)));
      const next = all('concepts').filter((c) => stateOf(c) === 'queued')
        .sort((a, b) => (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9))[0]; // course order
      if (!next) break;
      if (!AI.aiReady()) { await M.setGen(next.id, { state: 'paused', error: 'No AI set up. Add a key in Settings.', until: 0, at: nowIso() }); emit(); break; }
      await M.setGen(next.id, { state: 'running', dev: DEVICE, at: nowIso() });
      emit();
      try {
        await writeModule(get('concepts', next.id));
      } catch (err) {
        const kind = err?.kind;
        if (kind === 'limit' || kind === 'busy' || kind === 'auth') {
          const until = kind === 'busy' ? Date.now() + 90000 : earliestRetry();
          await M.setGen(next.id, { state: 'paused', error: err.message, until, at: nowIso() });
          emit();
          scheduleResume();
          break; // the other modules wait for the same AIs
        }
        await M.setGen(next.id, { state: 'failed', error: err?.message || 'Could not write the cards.', at: nowIso() });
      }
      emit();
      await sleep(GAP_MS);
    }
  } finally { pumping = false; emit(); }
}

function scheduleResume() {
  clearTimeout(timer);
  const paused = all('concepts').filter((c) => stateOf(c) === 'paused' && c.gen.until);
  if (!paused.length) return;
  const at = Math.min(...paused.map((c) => c.gen.until));
  timer = setTimeout(() => resume(), Math.max(2000, at - Date.now() + 500));
}

/** Put paused modules whose wait is over back in the line, and start. force: also the ones still waiting. */
export async function resume({ force = false } = {}) {
  if (force) AI.forgetRests();
  const t = Date.now();
  for (const c of all('concepts')) {
    const g = c.gen;
    if (!g) continue;
    const stale = g.state === 'running' && !pumping && (g.dev === DEVICE || t - new Date(g.at).getTime() > STALE_MS);
    const ready = g.state === 'paused' && (force || !g.until || g.until <= t);
    const retry = force && g.state === 'failed';
    if (stale || ready || retry) await M.setGen(c.id, { state: 'queued', at: nowIso() });
  }
  emit();
  scheduleResume();
  pump();
}

/** On start of the app: take up the queue where it stopped, and add what the plan needs. */
export async function boot() {
  await resume();
  for (const t of all('topics')) await planQueue(t);
}

/** Text for the person: when the AIs are back. */
export function restNote() {
  const r = AI.restingList();
  if (!r.length) return '';
  const at = (u) => new Date(u).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return r.map((x) => `${x.label} rests until ${at(x.until)}`).join(' · ');
}
