// Actions that change data. Views call these; they write through to the store.
import { put, putMany, del, delMany, all, get, uid } from './store.js';
import { newSrs, rate, isNew } from './srs.js';
import { PL300, PL300_EXAM_PROFILE, UNIT_BASE } from './data/pl300.js';
import { childrenOf } from './plan.js';

const now = () => new Date().toISOString();

// ---------- topics ----------
export async function createTopic({ name, goal = '', deadline = '', extra = {} }) {
  const t = { id: uid(), name, goal, deadline, createdAt: now(), ...extra };
  await put('topics', t);
  return t;
}

export async function updateTopic(id, patch) {
  const t = get('topics', id);
  if (!t) return null; // deleted meanwhile (e.g. while cards were being written): never bring back a half record
  return put('topics', { ...t, ...patch });
}

/** Save the exam profile of a topic. An empty text switches the profile off (and stops the PL-300 starter from coming back). */
export async function setExamProfile(id, { text, sources }) {
  const t = get('topics', id);
  if (!t) return null;
  const prev = t.examProfile || {};
  return put('topics', { ...t, examProfile: { text: (text || '').trim(), sources: sources ?? prev.sources ?? [], updatedAt: now() } });
}

/** Give PL-300 topics the starter profile once, if they have none. Returns true when something changed. */
export async function seedExamProfiles() {
  let changed = false;
  for (const t of all('topics')) {
    if (t.template === 'pl300' && !t.examProfile) { await setExamProfile(t.id, PL300_EXAM_PROFILE); changed = true; }
  }
  return changed;
}

export async function deleteTopic(id) {
  const files = all('snippets').filter((x) => x.topicId === id).flatMap((x) => [x.id, ...(x.parts || []).map((_, k) => `${x.id}#${k}`)]);
  import('./localfiles.js').then((L) => L.deleteFiles(files)).catch(() => {});
  for (const s of ['concepts', 'snippets', 'cards', 'reviews']) {
    await delMany(s, all(s).filter((x) => x.topicId === id).map((x) => x.id));
  }
  await del('topics', id);
}

function conceptRecord(topicId, parentId, title, order, extra = {}) {
  return { id: uid(), topicId, parentId, title, order, note: '', url: '', createdAt: now(), ...extra };
}

export async function createPl300Topic(deadline) {
  // Two levels only: learning paths, and their modules as the concepts you study.
  // A module's units are kept as reading links, not as nodes of their own.
  const t = await createTopic({ name: PL300.name, goal: PL300.goal, deadline });
  await put('topics', { ...t, template: 'pl300', treeVersion: 2, examProfile: { ...PL300_EXAM_PROFILE, updatedAt: now() } });
  const rows = [];
  PL300.paths.forEach((p, i) => {
    const pathNode = conceptRecord(t.id, null, p.t, i, { url: p.u });
    rows.push(pathNode);
    p.m.forEach((m, j) => {
      const units = m.c.map(([title, slug]) => ({ title, url: slug ? UNIT_BASE + slug : '' }));
      rows.push(conceptRecord(t.id, pathNode.id, m.t, j, { url: m.u, units }));
    });
  });
  await putMany('concepts', rows);
  return get('topics', t.id);
}

/**
 * Trim a three-level tree (path > module > unit) to two levels: every unit is folded
 * into its module. Cards, material, history and notes move to the module; the unit
 * becomes a reading link. Safe to run more than once and on several devices.
 */
export async function flattenUnits(topic) {
  if (topic.treeVersion >= 2) return false;
  const concepts = all('concepts').filter((c) => c.topicId === topic.id);
  const byParent = new Map();
  for (const c of concepts) if (c.parentId) { if (!byParent.has(c.parentId)) byParent.set(c.parentId, []); byParent.get(c.parentId).push(c); }
  const modules = concepts.filter((c) => c.parentId && byParent.has(c.id) && !concepts.find((x) => x.id === c.parentId)?.parentId);
  if (!modules.length) { await put('topics', { ...topic, treeVersion: 2 }); return false; }
  const rank = { core: 0, exam: 1, deep: 2 };
  for (const mod of modules) {
    const units = (byParent.get(mod.id) || []).sort((a, b) => a.order - b.order);
    const ids = new Set(units.map((u) => u.id));
    const move = (store) => all(store).filter((x) => ids.has(x.conceptId)).map((x) => ({ ...x, conceptId: mod.id }));
    await putMany('cards', move('cards'));
    await putMany('snippets', move('snippets'));
    await putMany('reviews', move('reviews'));
    const notes = units.filter((u) => u.note && u.note.trim()).map((u) => `## ${u.title}\n\n${u.note.trim()}`);
    const depth = units.map((u) => u.depth).filter(Boolean).sort((a, b) => rank[b] - rank[a])[0];
    await put('concepts', {
      ...mod,
      units: units.map((u) => ({ title: u.title, url: u.url || '' })),
      note: [mod.note, ...notes].filter((x) => x && x.trim()).join('\n\n'),
      depth: mod.depth || depth || undefined,
    });
    await delMany('concepts', units.map((u) => u.id));
  }
  await put('topics', { ...topic, treeVersion: 2 });
  return true;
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

export async function createTopicFromOutline({ name, goal, deadline, outline, extra = {} }) {
  const t = await createTopic({ name, goal, deadline, extra });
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

/**
 * A topic from a knowledge tree (ai.buildTree): chapters and sections become nodes as usual, cards hang at the sections.
 * Each section keeps its page range ("pages") and its concepts as a field, like the units of PL-300 modules.
 * tree: [{ title, sections: [{ title, from, to, concepts: [{ title, page }] }] }]
 */
export async function createTopicFromTree({ name, goal = '', deadline = '', tree, extra = {} }) {
  const t = await createTopic({ name, goal, deadline, extra });
  const rows = [];
  (tree || []).forEach((ch, i) => {
    const chapter = conceptRecord(t.id, null, ch.title, i);
    rows.push(chapter);
    (ch.sections || []).forEach((s, j) => {
      const extra = { concepts: (s.concepts || []).map((k) => ({ title: k.title, page: k.page || 0 })) };
      if (s.from > 0) extra.pages = [s.from, s.to >= s.from ? s.to : s.from];
      rows.push(conceptRecord(t.id, chapter.id, s.title, j, extra));
    });
  });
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

/** Documents added when a topic is created. They sit at the topic until cards are made from them. */
export async function addSources(topicId, list) {
  const rows = list.map((s) => ({
    id: uid(), topicId, conceptId: '', bucket: s.bucket || 'material', kind: s.kind || 'text',
    title: s.name || '', text: s.text || '', sections: s.sections || [], images: s.images || [], url: '', createdAt: now(),
    ...(s.parts ? { parts: s.parts.map(({ name, from, to }) => ({ name, from, to })) } : {}),
  }));
  await putMany('snippets', rows);
  return rows;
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
    explanation: c.explanation || '', image: c.image || '', concept: c.concept || '', flags: c.flags || [], ...(c.imageOnBack ? { imageOnBack: true } : {}), ...(c.similarTo ? { similarTo: c.similarTo } : {}), ...((c.questionIds || []).length ? { questionIds: c.questionIds } : {}),
    sourceIds: c.sourceIds || [], status, origin, srs: newSrs(), createdAt: now(),
  };
}

export async function addDrafts(concept, cards) {
  const rows = cards.map((c) => cardRecord(concept, c, 'draft', 'ai'));
  await delMany('cards', all('cards').filter((x) => x.conceptId === concept.id && x.status === 'draft').map((x) => x.id)); // a new batch replaces an unchecked one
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
  const c = get('cards', id);
  if (!c) return null; // deleted meanwhile
  return put('cards', { ...c, ...patch });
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
    ...(q.correctSet ? { correctSet: q.correctSet } : {}),
    ...(q.beyond ? { beyond: true } : {}),
    ...(q.retry ? { retry: true } : {}),
    ...(q.fromModule ? { fromModule: true } : {}),
    sourceIds: q.sourceIds || [], status: 'active', origin: 'ai', srs: newSrs(), createdAt: now(),
  }));
  await putMany('cards', rows);
  return rows;
}

export async function setDepth(conceptId, depth) {
  return put('concepts', { ...get('concepts', conceptId), depth });
}

/** Queue state of a module's cards (see queue.js). null removes it. */
export async function setGen(conceptId, gen) {
  const c = get('concepts', conceptId);
  if (!c) return null;
  const next = { ...c };
  if (gen) next.gen = gen; else delete next.gen;
  return put('concepts', next);
}

/** Finish the check of a module: items [{id, front, back, keep}]. Kept cards go live (edited text saved), the rest are deleted. */
export async function reviewCards(conceptId, items) {
  const keep = items.filter((i) => i.keep && i.front.trim() && i.back.trim());
  const drop = items.filter((i) => !keep.includes(i));
  await putMany('cards', keep.map((i) => ({ ...get('cards', i.id), front: i.front.trim(), back: i.back.trim(), status: 'active', srs: newSrs() })));
  await deleteCards(drop.map((i) => i.id));
  await setGen(conceptId, { state: 'done', n: keep.length, at: now() });
  return keep.length;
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
  return put('cards', { ...c, srs: newSrs(), quiz: null });
}

/** Save the result of a mock exam on the topic (last 10 kept). */
export async function saveMock(topicId, result) {
  const t = get('topics', topicId);
  return put('topics', { ...t, mocks: [...(t.mocks || []), { ...result, at: now() }].slice(-10) });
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
