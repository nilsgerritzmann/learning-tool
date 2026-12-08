// Spaced repetition with FSRS (the algorithm modern Anki uses), via the ts-fsrs library.
import { fsrs, generatorParameters, createEmptyCard, Rating, State } from '../vendor/ts-fsrs.mjs';
import { settings } from './store.js';

export { Rating, State };
export const GRADES = [
  { grade: Rating.Again, key: '1', label: 'Again' },
  { grade: Rating.Hard, key: '2', label: 'Hard' },
  { grade: Rating.Good, key: '3', label: 'Good' },
  { grade: Rating.Easy, key: '4', label: 'Easy' },
];

let cached = { retention: null, f: null };
function scheduler() {
  const r = settings().targetRetention;
  if (cached.retention !== r) cached = { retention: r, f: fsrs(generatorParameters({ request_retention: r, enable_fuzz: true })) };
  return cached.f;
}

const toPlain = (card) => JSON.parse(JSON.stringify(card)); // Dates become ISO strings

export function newSrs(now = new Date()) {
  return toPlain(createEmptyCard(now));
}

export const isNew = (card) => !card.srs || card.srs.state === State.New;

/** Rate a card. Returns { srs, log } with the next schedule. */
export function rate(srs, grade, now = new Date()) {
  const item = scheduler().next(srs || newSrs(now), now, grade);
  return { srs: toPlain(item.card), log: toPlain(item.log) };
}

/** Preview the next interval for every grade, for the buttons in a study session. */
export function preview(srs, now = new Date()) {
  const p = scheduler().repeat(srs || newSrs(now), now);
  const out = {};
  for (const { grade } of GRADES) out[grade] = new Date(p[grade].card.due);
  return out;
}

/** Predicted chance of recalling the card right now (0..1). Never-seen cards count as 0. */
export function recall(srs, now = new Date()) {
  if (!srs || srs.state === State.New) return 0;
  const r = scheduler().get_retrievability(srs, now, false);
  return Number.isFinite(r) ? r : 0;
}

export function humanInterval(from, to) {
  const mins = Math.max(1, Math.round((to - from) / 60000));
  if (mins < 60) return `${mins} min`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h`;
  const days = Math.round(hours / 24);
  if (days < 31) return `${days} d`;
  const months = days / 30;
  if (months < 12) return `${months.toFixed(months < 3 ? 1 : 0)} mo`;
  return `${(days / 365).toFixed(1)} y`;
}
