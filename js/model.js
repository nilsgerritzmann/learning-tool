// Actions that change data. Views call these; they write through to the store.
import { put, putMany, del, delMany, all, get, uid } from './store.js';
import { newSrs, rate, isNew } from './srs.js';
import { PL300, UNIT_BASE } from './data/pl300.js';
import { childrenOf } from './plan.js';

const now = () => new Date().toISOString();

// ---------- topics ----------
export async function createTopic({ name, goal = '', deadline = '' }) {
  const t = { id: uid(), name, goal, deadline, createdAt: now() };
  await put('topics', t);
  return t;
}

export async function updateTopic(id, patch) {
  return put('topics', { ...get('topics', id), ...patch });
}

export async function deleteTopic(id) {
  for (const s of ['concepts', 'snippets', 'cards', 'reviews']) {
    await delMany(s, all(s).filter((x) => x.topicId === id).map((x) => x.id));
  }
  await del('topics', id);
}

function conceptRecord(topicId, parentId, title, order, extra = {}) {
  return { id: uid(), topicId, parentId, title, order, note: '', url: '', createdAt: now(), ...extra };
}

export async function createPl300Topic(deadline) {
  const t = await createTopic({ name: PL300.name, goal: PL300.goal, deadline });
  const rows = [];
  PL300.paths.forEach((p, i) => {
    const pathNode = conceptRecord(t.id, null, p.t, i, { url: p.u });
    rows.push(pathNode);
    p.m.forEach((m, j) => {
      const modNode = conceptRecord(t.id, pathNode.id, m.t, j, { url: m.u });
      rows.push(modNode);
      m.c.forEach(([title, slug], k) => rows.push(conceptRecord(t.id, modNode.id, title, k, { url: slug ? UNIT_BASE + slug : '' })));
    });
  });
  await putMany('concepts', rows);
  return t;
}

/**
 * Parse an outline into a tree. Accepts indented lines (spaces or tabs),
 * Markdown bullets ("- ", "* ", "1. ") and Markdown headings (#, ##, ###).
 */
export function parseOutline(text) {
  const lines = text.replace(/\r/g, '').split('\n').filter((l) => l.trim());
  const items = lines.map((raw) => {
    const heading = raw.match(/^\s*(#{1,6})\s+(.*)$/);
    if (heading) return { level: heading[1].length - 1, title: heading[2].trim(), heading: true };
    const indent = raw.match(/^[\t ]*/)[0].replace(/\t/g, '    ').length;
    const title = raw.trim().replace(/^([-*+•]|\d+[.)])\s+/, '').trim();
    return { indent, title };
  });
  // headings set the base level, bullet indentation adds to it
  const indents = [...new Set(items.filter((i) => !i.heading).map((i) => i.indent))].sort((a, b) => a - b);
  const maxHeading = Math.max(-1, ...items.filter((i) => i.heading).map((i) => i.level));
  let currentHeading = -1;
  return items.map((i) => {
    if (i.heading) { currentHeading = i.level; return { level: i.level, title: i.title }; }
    const base = maxHeading >= 0 ? currentHeading + 1 : 0;
    return { level: base + indents.indexOf(i.indent), title: i.title };
  });
}

export async function createTopicFromOutline({ name, goal, deadline, outline }) {
  const t = await createTopic({ name, goal, deadline });
  const items = parseOutline(outline || '');
  const stack = []; // stack[level] = node
  const counters = new Map();
  const rows = [];
  for (const it of items) {
    let level = Math.min(it.level, stack.length); // never skip levels
    const parent = level > 0 ? stack[level - 1] : null;
    const key = parent ? parent.id : 'root';
    const order = counters.get(key) || 0;
    counters.set(key, order + 1);
    const node = conceptRecord(t.id, parent ? parent.id : null, it.title, order);
    rows.push(node);
    stack[level] = node;
    stack.length = level + 1;
  }
  await putMany('concepts', rows);
  return t;
}

// ---------- concepts (manual tree editing) ----------
export async function addConcept(topicId, parentId, title) {
  const order = childrenOf(topicId, parentId).length;
  return put('concepts', conceptRecord(topicId, parentId, title, order));
}

export async function renameConcept(id, title) {
  return put('concepts', { ...get('concepts', id), title });
}

export async function saveNote(id, note) {
  return put('concepts', { ...get('concepts', id), note, noteUpdatedAt: now() });
}

export async function moveConcept(id, dir) {
  const c = get('concepts', id);
  const sibs = childrenOf(c.topicId, c.parentId || null);
  const i = sibs.findIndex((s) => s.id === id);
  const j = i + dir;
  if (j < 0 || j >= sibs.length) return;
  [sibs[i], sibs[j]] = [sibs[j], sibs[i]];
  await putMany('concepts', sibs.map((s, k) => ({ ...s, order: k })));
}

export async function deleteConcept(id) {
  const ids = [];
  const walk = (cid) => { ids.push(cid); all('concepts').filter((c) => c.parentId === cid).forEach((c) => walk(c.id)); };
  walk(id);
  const set = new Set(ids);
  const cardIds = all('cards').filter((c) => set.has(c.conceptId)).map((c) => c.id);
  const cardSet = new Set(cardIds);
  await delMany('reviews', all('reviews').filter((r) => cardSet.has(r.cardId)).map((r) => r.id));
  await delMany('cards', cardIds);
  await delMany('snippets', all('snippets').filter((s) => set.has(s.conceptId)).map((s) => s.id));
  await delMany('concepts', ids);
}

// ---------- snippets (captured material) ----------
export async function addSnippet({ topicId, conceptId, kind = 'text', title = '', text = '', images = [], url = '' }) {
  return put('snippets', { id: uid(), topicId, conceptId, kind, title, text, images, url, createdAt: now() });
}

export async function moveSnippet(id, conceptId) {
  return put('snippets', { ...get('snippets', id), conceptId });
}

export async function deleteSnippet(id) { return del('snippets', id); }

// ---------- cards ----------
function cardRecord(concept, c, status, origin) {
  return {
    id: uid(), topicId: concept.topicId, conceptId: concept.id,
    type: c.type === 'mc' ? 'mc' : 'flashcard',
    front: c.front || '', back: c.back || '',
    options: c.type === 'mc' ? c.options : [], correct: c.type === 'mc' ? c.correct : 0,
    explanation: c.explanation || '', image: c.image || '',
    sourceIds: c.sourceIds || [], status, origin, srs: newSrs(), createdAt: now(),
  };
}

export async function addDrafts(concept, cards) {
  const rows = cards.map((c) => cardRecord(concept, c, 'draft', 'ai'));
  await putMany('cards', rows);
  return rows;
}

export async function addManualCard(concept, c) {
  return put('cards', cardRecord(concept, c, 'active', 'manual'));
}

/** Save cards the person picked from a preview: active right away, linked to the material they came from. */
export async function addCards(concept, cards, { origin = 'ai', sourceIds = [] } = {}) {
  const rows = cards.map((c) => ({ ...cardRecord(concept, { ...c, sourceIds }, 'active', origin) }));
  await putMany('cards', rows);
  return rows;
}

export async function updateCard(id, patch) {
  return put('cards', { ...get('cards', id), ...patch });
}

export async function recordQuizAnswer(cardId, right) {
  const c = get('cards', cardId);
  const q = c.quiz || { n: 0, right: 0 };
  return put('cards', { ...c, quiz: { n: q.n + 1, right: q.right + (right ? 1 : 0), last: !!right, at: now() } });
}

export async function addQuizQuestions(topicId, questions) {
  const rows = questions.map((q) => ({
    id: uid(), topicId, conceptId: q.conceptId, type: 'mc', front: q.front, back: '',
    options: q.options, correct: q.correct, explanation: q.explanation || '', image: '',
    sourceIds: [], status: 'active', origin: 'ai', srs: null, createdAt: now(),
  }));
  await putMany('cards', rows);
  return rows;
}

export async function setDepth(conceptId, depth) {
  return put('concepts', { ...get('concepts', conceptId), depth });
}

export async function acceptCards(ids) {
  await putMany('cards', ids.map((id) => ({ ...get('cards', id), status: 'active', srs: newSrs() })));
}

export async function deleteCards(ids) {
  const set = new Set(ids);
  await delMany('reviews', all('reviews').filter((r) => set.has(r.cardId)).map((r) => r.id));
  await delMany('cards', ids);
}

/** Reset a card's learning history: it becomes new again (quiz questions lose their score). */
export async function resetCard(id) {
  const c = get('cards', id);
  await delMany('reviews', all('reviews').filter((r) => r.cardId === id).map((r) => r.id));
  return put('cards', { ...c, srs: c.type === 'mc' ? null : newSrs(), quiz: null });
}

/** Record an answer. Returns an undo function. */
export async function answerCard(cardId, grade, durationMs) {
  const card = get('cards', cardId);
  const before = card.srs;
  const wasNew = isNew(card);
  const { srs } = rate(card.srs, grade);
  const review = { id: uid(), topicId: card.topicId, conceptId: card.conceptId, cardId, grade, at: now(), durationMs: Math.round(durationMs), wasNew };
  await put('cards', { ...card, srs });
  await put('reviews', review);
  return async () => {
    await put('cards', { ...get('cards', cardId), srs: before });
    await del('reviews', review.id);
  };
}
