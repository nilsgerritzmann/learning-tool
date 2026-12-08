// Quality checks for AI-written cards and questions. Pure functions, testable in Node.
// Every problem is "hard" (the item is dropped if it is not fixed) or "soft" (worth a fix, kept if the fix fails).
// The AI layer sends the problems back once for a fix, so a small free model gets a second chance.

const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const words = (s) => norm(s).split(' ').filter(Boolean).length;
const REFERS_TO_MATERIAL = /\b(according to the (text|material|passage|article|source)|the (text|material|passage|article) (says|states|mentions|describes)|(does|did) the (text|material|passage|article) (say|state|mention|describe)|in (this|the) (text|passage|material|article)|as mentioned (above|in))\b/i;
const CATCH_ALL = /\b(all|none|both) of the (above|these|options)\b/i;

/**
 * cards: [{front, back}]. opts: { maxWords, existing: [front strings] }
 * Returns [{ i, hard: bool, issue }]
 */
export function checkCards(cards, { maxWords = 20, existing = [] } = {}) {
  const out = [];
  const seen = new Set(existing.map(norm));
  cards.forEach((c, i) => {
    const add = (hard, issue) => out.push({ i, hard, issue });
    const f = String(c?.front || '').trim(), b = String(c?.back || '').trim();
    if (!f || !b) return add(true, 'front or back is empty');
    const nf = norm(f);
    if (seen.has(nf)) add(true, 'repeats an existing card');
    seen.add(nf);
    if (norm(b) === nf) add(true, 'the back only repeats the front');
    if (REFERS_TO_MATERIAL.test(f) || REFERS_TO_MATERIAL.test(b)) add(false, 'refers to "the text" or "the material"; a card must stand alone');
    if (words(b) > Math.round(maxWords * 1.5)) add(false, `the back has ${words(b)} words; keep it under ${maxWords}`);
    if (words(f) > 35) add(false, 'the front is too long; ask one short, specific question');
    if (words(b) >= 4 && nf.includes(norm(b))) add(false, 'the answer is already in the question');
  });
  return out;
}

/**
 * questions: [{front, options, correct, correctSet?, explanation}]. opts: { existing: [question strings] }
 * Returns [{ i, hard, issue }]
 */
export function checkQuestions(questions, { existing = [] } = {}) {
  const out = [];
  const seen = new Set(existing.map(norm));
  questions.forEach((q, i) => {
    const add = (hard, issue) => out.push({ i, hard, issue });
    const opts = (q?.options || []).map((o) => String(o || '').trim());
    if (!q?.front || opts.length < 3) return add(true, 'needs a question and at least 3 options');
    if (opts.some((o) => !o)) add(true, 'an option is empty');
    if (new Set(opts.map(norm)).size < opts.length) add(true, 'two options say the same thing');
    if (opts.some((o) => CATCH_ALL.test(o))) add(true, 'uses "all/none of the above"');
    const nq = norm(q.front);
    if (seen.has(nq)) add(true, 'repeats an existing question');
    seen.add(nq);
    const right = Array.isArray(q.correctSet) && q.correctSet.length > 1 ? q.correctSet : [q.correct ?? 0];
    if (right.some((r) => !Number.isInteger(r) || r < 0 || r >= opts.length)) add(true, 'the correct answer points to no option');
    const multi = right.length > 1;
    if (!multi && opts.length !== 4) add(false, `a single-answer question needs exactly 4 options, it has ${opts.length}`);
    // the correct option should not stand out by length
    const lens = opts.map(words);
    const wrong = lens.filter((_, k) => !right.includes(k));
    const avgWrong = wrong.reduce((a, b) => a + b, 0) / Math.max(1, wrong.length);
    if (!multi && avgWrong >= 2 && lens[right[0]] > avgWrong * 2) add(false, 'the correct option is much longer than the others, which gives it away');
    for (const r of right) if (lens[r] >= 3 && nq.includes(norm(opts[r]))) { add(false, 'the correct option is already written in the question'); break; }
    if (!String(q.explanation || '').trim()) add(false, 'the explanation is missing');
  });
  return out;
}

/** Keep items without hard problems. */
export function keepGood(items, problems) {
  const bad = new Set(problems.filter((p) => p.hard).map((p) => p.i));
  return items.filter((_, i) => !bad.has(i));
}

/** The problems as a list for a fix-up prompt. */
export function problemList(problems) {
  return problems.map((p) => `- Item ${p.i + 1}: ${p.issue}`).join('\n');
}
