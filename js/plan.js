// Skill tree helpers, mastery and the deadline-based study plan.
import { all, get, settings } from './store.js';
import { recall, isNew, State } from './srs.js';

const DAY = 86400000;
export const startOfDay = (d = new Date()) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
export const endOfDay = (d = new Date()) => new Date(startOfDay(d).getTime() + DAY - 1);

// ---------- tree ----------
export function childrenOf(topicId, parentId = null) {
  return all('concepts')
    .filter((c) => c.topicId === topicId && (c.parentId || null) === parentId)
    .sort((a, b) => a.order - b.order);
}

/** Depth-first list of all nodes of a topic, in course order. */
export function flatTree(topicId) {
  const out = [];
  const walk = (parentId, depth) => {
    for (const c of childrenOf(topicId, parentId)) {
      out.push({ node: c, depth });
      walk(c.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

export const isLeaf = (c) => !all('concepts').some((x) => x.parentId === c.id);

export function leaves(topicId) {
  const kids = new Set(all('concepts').filter((c) => c.topicId === topicId && c.parentId).map((c) => c.parentId));
  return flatTree(topicId).map((x) => x.node).filter((c) => !kids.has(c.id));
}

export function pathOf(concept) {
  const out = [];
  let c = concept;
  while (c) { out.unshift(c.title); c = c.parentId ? get('concepts', c.parentId) : null; }
  return out;
}

export function descendantLeaves(node) {
  const kids = all('concepts').filter((c) => c.parentId === node.id);
  if (!kids.length) return [node];
  return kids.flatMap(descendantLeaves);
}

// ---------- cards & mastery ----------
// Knowledge cards (flashcards) drive mastery and the plan.
// Scenario questions (multiple choice) join the daily session once a concept is known,
// and make up the mock exam.
export const isQuiz = (c) => c.type === 'mc';
export const isKnowledge = (c) => !isQuiz(c);
export const activeCards = (filter) => all('cards').filter((c) => c.status === 'active' && isKnowledge(c) && filter(c));
export const cardsOfConcept = (id) => all('cards').filter((c) => c.conceptId === id);

// Mastery looks one week ahead: a card counts as mastered when you would still recall it
// in 7 days without reviewing it again. Right after learning a card this is low; it grows
// as the card's memory gets more stable through spaced reviews.
export const MASTERY_HORIZON_DAYS = 7;

/** Mastery of one leaf concept: average predicted recall of its active cards and questions in 7 days (unseen = 0). */
export function conceptMastery(conceptId, now = new Date()) {
  // flashcards and quiz questions both count: a module learned only with questions is not "without cards"
  const cards = all('cards').filter((c) => c.conceptId === conceptId && c.status === 'active');
  if (!cards.length) return { value: 0, cards: 0, seen: 0, mastered: false, empty: true };
  const at = new Date(now.getTime() + MASTERY_HORIZON_DAYS * DAY);
  const values = cards.map((c) => recall(c.srs, at));
  const value = values.reduce((a, b) => a + b, 0) / cards.length;
  const seen = cards.filter((c) => !isNew(c)).length;
  return { value, cards: cards.length, seen, mastered: seen === cards.length && value >= settings().masteryThreshold, empty: false };
}

/** Mastery of any node: average over its leaf concepts (concepts without cards count as 0). */
export function nodeMastery(node, now = new Date()) {
  const ls = descendantLeaves(node);
  const ms = ls.map((l) => conceptMastery(l.id, now));
  const value = ms.reduce((a, m) => a + m.value, 0) / (ms.length || 1);
  return { value, leaves: ls.length, mastered: ms.filter((m) => m.mastered).length, empty: ms.filter((m) => m.empty).length };
}

export function topicMastery(topicId, now = new Date()) {
  const ls = leaves(topicId);
  const ms = ls.map((l) => conceptMastery(l.id, now));
  const value = ms.reduce((a, m) => a + m.value, 0) / (ms.length || 1);
  return { value, leaves: ls.length, mastered: ms.filter((m) => m.mastered).length, withoutCards: ms.filter((m) => m.empty).length };
}

// ---------- plan ----------
function measuredSeconds() {
  // Use your own pace once there is enough history; fall back to the defaults from Settings.
  const s = settings();
  const revs = all('reviews').filter((r) => r.durationMs > 0 && r.durationMs < 5 * 60000);
  const avg = (list) => list.reduce((a, r) => a + r.durationMs, 0) / list.length / 1000;
  const newOnes = revs.filter((r) => r.wasNew);
  const old = revs.filter((r) => !r.wasNew);
  return {
    secNew: newOnes.length >= 20 ? Math.max(10, avg(newOnes) * 1.6) : s.secondsNew, // new cards come back the same day, hence x1.6
    secReview: old.length >= 30 ? Math.max(4, avg(old)) : s.secondsReview,
  };
}

export function newIntroducedToday(topicId) {
  const t0 = startOfDay().getTime();
  return all('reviews').filter((r) => r.topicId === topicId && r.wasNew && new Date(r.at).getTime() >= t0).length;
}

/** How many new items (flashcards and questions together) may still start today under the daily limit. Reviews have no limit. */
export function newLeftToday(topicId) {
  const limit = Math.max(0, Math.round(Number(settings().newPerDay ?? 20)));
  return Math.max(0, limit - newIntroducedToday(topicId));
}

export function topicPlan(topic, now = new Date()) {
  const s = settings();
  const cards = all('cards').filter((c) => c.topicId === topic.id && isKnowledge(c));
  const active = cards.filter((c) => c.status === 'active');
  const newCards = active.filter(isNew);
  const eod = endOfDay(now).getTime();
  const dueToday = active.filter((c) => !isNew(c) && new Date(c.srs.due).getTime() <= eod);
  const drafts = cards.filter((c) => c.status === 'draft').length;

  // reviews already scheduled for the next 7 days (excluding today)
  let future = 0;
  for (const c of active) {
    if (isNew(c)) continue;
    const d = new Date(c.srs.due).getTime();
    if (d > eod && d <= eod + 7 * DAY) future++;
  }
  const avgFuture = future / 7;

  const deadline = topic.deadline ? startOfDay(new Date(topic.deadline + 'T00:00:00')) : null;
  const daysLeft = deadline ? Math.max(1, Math.round((deadline - startOfDay(now)) / DAY)) : null;
  // keep the last days before the exam for revision only
  const reserve = daysLeft ? Math.min(3, Math.floor(daysLeft * 0.1)) : 0;
  const learningDays = daysLeft ? Math.max(1, daysLeft - reserve) : 14;

  const { secNew, secReview } = measuredSeconds();
  // Concepts without cards will still need cards. Estimate them from the concepts that have some (default 6).
  const ls = leaves(topic.id);
  // a module counts as started with flashcards or with quiz questions; the per-module estimate comes from flashcard modules only
  const started = new Set(all('cards').filter((c) => c.topicId === topic.id && c.status !== 'suspended').map((c) => c.conceptId));
  const withCards = ls.filter((l) => cards.some((c) => c.conceptId === l.id && c.status !== 'suspended'));
  const missing = ls.filter((l) => !started.has(l.id));
  const measured = withCards.length >= 3 ? cards.filter((c) => c.status !== 'suspended').length / withCards.length : null;
  // without history: a section of a script about one card per 2.5 pages (or one per concept), a PL-300 module one per unit, at least 2
  const guess = (l) => Math.max(2, l.units?.length || 0, (l.concepts || []).length, Array.isArray(l.pages) ? Math.round((l.pages[1] - l.pages[0] + 1) / 2.5) : 0);
  const perConcept = measured ?? (missing.length ? missing.reduce((a, l) => a + guess(l), 0) / missing.length : 2);
  const missingConcepts = missing.length;
  const estimatedMissing = Math.round(measured != null ? missingConcepts * measured : missing.reduce((a, l) => a + guess(l), 0));
  const projectedNew = newCards.length + drafts + estimatedMissing;
  const newPerDay = projectedNew ? Math.ceil(projectedNew / learningDays) : 0;
  const introduced = newIntroducedToday(topic.id);
  const left = newLeftToday(topic.id);
  const scQueue = scenarioQueue(topic, now, left);
  const newQuestionsToday = scQueue.filter((id) => isNew(get('cards', id))).length;
  const newToday = Math.max(0, Math.min(newCards.length, newPerDay - introduced, left - newQuestionsToday));
  const reviewsPerDay = Math.max(dueToday.length, avgFuture) + newPerDay * 1.5; // young cards return a few times in week 1
  const minutesPerDay = Math.ceil((newPerDay * secNew + reviewsPerDay * secReview) / 60);
  const scenariosToday = scQueue.length;
  const minutesToday = Math.ceil((newToday * secNew + dueToday.length * secReview + scenariosToday * 45) / 60);

  let realistic = true, earliest = null, maxNewPerDay = null;
  if (deadline && minutesPerDay > s.dailyMaxMinutes) {
    realistic = false;
    const budget = s.dailyMaxMinutes * 60 - avgFuture * secReview;
    maxNewPerDay = Math.floor(budget / (secNew + 1.5 * secReview));
    if (maxNewPerDay > 0) {
      const days = Math.ceil(projectedNew / maxNewPerDay) + reserve;
      earliest = new Date(startOfDay(now).getTime() + days * DAY);
    }
  }

  const tm = topicMastery(topic.id, now);
  return {
    total: cards.length, active: active.length, drafts,
    newLeft: newCards.length, dueToday: dueToday.length, newToday, scenariosToday, projectedNew, missingConcepts, estimatedMissing, perConcept,
    daysLeft, newPerDay, minutesPerDay, minutesToday, realistic, earliest, maxNewPerDay,
    mastery: tm, secNew, secReview,
  };
}

/**
 * A concept is ready for scenario questions once every knowledge card of it has left the
 * short learning phase (you have recalled it correctly on a later day).
 */
export function scenarioReady(conceptId) {
  const cards = activeCards((c) => c.conceptId === conceptId);
  return cards.length > 0 && cards.every((c) => c.srs && c.srs.state === State.Review);
}

export const NEW_SCENARIOS_PER_DAY = 5;

/** Questions for today's session: due ones, every new question written from a module, and a few new scenario questions of ready concepts. */
export function scenarioQueue(topic, now = new Date(), budget = newLeftToday(topic.id)) {
  const eod = endOfDay(now).getTime();
  const qs = all('cards').filter((c) => c.topicId === topic.id && c.status === 'active' && isQuiz(c));
  const due = qs.filter((c) => !isNew(c) && new Date(c.srs.due).getTime() <= eod).sort((a, b) => new Date(a.srs.due) - new Date(b.srs.due));
  const t0 = startOfDay(now).getTime();
  const qIds = new Set(qs.map((c) => c.id));
  const introduced = all('reviews').filter((r) => qIds.has(r.cardId) && r.wasNew && new Date(r.at).getTime() >= t0).length;
  const ready = new Map();
  // questions written from a module you read are your main way of learning it: all of them come, no daily cap
  const fromModule = qs.filter((c) => isNew(c) && c.fromModule).sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  const fresh = qs.filter((c) => isNew(c) && !c.fromModule && (c.retry || (ready.has(c.conceptId) ? ready.get(c.conceptId) : ready.set(c.conceptId, scenarioReady(c.conceptId)).get(c.conceptId))))
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
    .slice(0, Math.max(0, NEW_SCENARIOS_PER_DAY - introduced));
  // due questions always come; new ones only as far as the daily limit for new items allows
  return [...due, ...[...fromModule, ...fresh].slice(0, Math.max(0, budget))].map((c) => c.id);
}

/** Concepts that are ready for scenario questions but have fewer than `min` of them. */
export function needScenarios(topicId, min = 3) {
  return leaves(topicId).filter((l) => scenarioReady(l.id) && all('cards').filter((c) => c.conceptId === l.id && isQuiz(c) && c.status === 'active').length < min);
}

/** Build today's study queue for a topic: due reviews first by due date, new cards mixed in, in course order,
 *  and scenario questions woven in for concepts you already know. */
export function buildQueue(topic, now = new Date(), extraNew = 0) {
  const plan = topicPlan(topic, now);
  const order = new Map(flatTree(topic.id).map((x, i) => [x.node.id, i]));
  const eod = endOfDay(now).getTime();
  const active = all('cards').filter((c) => c.topicId === topic.id && c.status === 'active' && isKnowledge(c));
  const due = active
    .filter((c) => !isNew(c) && new Date(c.srs.due).getTime() <= eod)
    .sort((a, b) => new Date(a.srs.due) - new Date(b.srs.due));
  const fresh = active
    .filter(isNew)
    .sort((a, b) => (order.get(a.conceptId) ?? 1e9) - (order.get(b.conceptId) ?? 1e9) || String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
    .slice(0, plan.newToday + extraNew);
  // mix: after every 3 reviews, one new card
  const base = [];
  let i = 0, j = 0;
  while (i < due.length || j < fresh.length) {
    for (let k = 0; k < 3 && i < due.length; k++) base.push(due[i++].id);
    if (j < fresh.length) base.push(fresh[j++].id);
  }
  // one scenario question after every 3 cards, the rest at the end
  const sc = scenarioQueue(topic, now, newLeftToday(topic.id));
  const q = [];
  let k = 0;
  base.forEach((id, n) => { q.push(id); if ((n + 1) % 3 === 0 && k < sc.length) q.push(sc[k++]); });
  return q.concat(sc.slice(k));
}

/** Only new cards beyond today's quota, in course order ("study ahead"). */
export function aheadQueue(topic, n = 10) {
  const order = new Map(flatTree(topic.id).map((x, i) => [x.node.id, i]));
  return all('cards')
    .filter((c) => c.topicId === topic.id && c.status === 'active' && isKnowledge(c) && isNew(c))
    .sort((a, b) => (order.get(a.conceptId) ?? 1e9) - (order.get(b.conceptId) ?? 1e9) || String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
    .slice(0, n)
    .map((c) => c.id);
}

/** Cards of selected concepts, for a focused drill (weak concepts). */
export function drillQueue(conceptIds) {
  const set = new Set(conceptIds);
  return all('cards')
    .filter((c) => c.status === 'active' && isKnowledge(c) && set.has(c.conceptId))
    .sort((a, b) => recall(a.srs) - recall(b.srs))
    .map((c) => c.id);
}

export function weakestConcepts(topicId, n = 8, now = new Date()) {
  return leaves(topicId)
    .map((c) => ({ c, m: conceptMastery(c.id, now) }))
    .filter((x) => !x.m.empty && x.m.seen > 0)
    .sort((a, b) => a.m.value - b.m.value)
    .slice(0, n);
}

export { State };

// ---------- quiz ----------
/** Quiz state of a set of concepts (a module or a whole topic). */
export function quizStats(conceptIds) {
  const set = new Set(conceptIds);
  const knowledge = all('cards').filter((c) => set.has(c.conceptId) && c.status === 'active' && isKnowledge(c));
  const seen = knowledge.filter((c) => !isNew(c)).length;
  const questions = all('cards').filter((c) => set.has(c.conceptId) && c.status === 'active' && isQuiz(c));
  const answered = questions.filter((q) => q.quiz?.n);
  const lastRight = answered.filter((q) => q.quiz.last).length;
  return {
    knowledge: knowledge.length, seen, questions: questions.length,
    answered: answered.length, score: answered.length ? lastRight / answered.length : null,
    ready: knowledge.length >= 3 && seen / Math.max(1, knowledge.length) >= 0.6,
  };
}

/** Pick questions for a quiz round: never answered first, then last answered wrong, then oldest. */
export function quizQueue(conceptIds, n = 10) {
  const set = new Set(conceptIds);
  const qs = all('cards').filter((c) => set.has(c.conceptId) && c.status === 'active' && isQuiz(c));
  const rank = (q) => (!q.quiz?.n ? 0 : !q.quiz.last ? 1 : 2);
  return qs
    .map((q) => ({ q, r: rank(q), t: q.quiz?.at || '', x: Math.random() }))
    .sort((a, b) => a.r - b.r || a.t.localeCompare(b.t) || a.x - b.x)
    .slice(0, n)
    .map((o) => o.q.id)
    .sort(() => Math.random() - 0.5);
}
