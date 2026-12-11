// The card queue. Cards are written per module, one module at a time, and only when the plan needs them.
// The state of each module sits on the module itself (concept.gen), so it survives a reload and syncs.
//   gen.state: queued | running | paused | review | done | nomaterial | failed
// New cards are stored as drafts. They only go live after the person checked them (see model.reviewCards).
import { all, get } from './store.js';
import * as P from './plan.js';
import * as M from './model.js';
import * as AI from './ai.js';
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
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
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
  await M.addDrafts(concept, cards);
  await M.setGen(concept.id, { state: 'review', n: cards.length, at: nowIso() });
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
