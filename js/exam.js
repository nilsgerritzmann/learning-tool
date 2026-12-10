// Exam profile and answer checking. Pure functions with no browser dependencies, so they can be tested in Node.

export const PROFILE_MAX = 3000;

/**
 * The profile as a block for an AI prompt. Empty when the topic has no profile.
 * for: 'questions' (scenario and mock questions) or 'cards' (knowledge cards).
 */
export function profileBlock(topic, kind = 'questions') {
  const text = (topic?.examProfile?.text || '').trim();
  if (!text) return '';
  const head = 'Exam profile of the real exam, written from sample exams:';
  const use = kind === 'cards'
    ? 'Use it to decide what is worth a card and how deep to go, so the cards prepare for the kind of knowledge this exam asks for. The card rules above stay as they are.'
    : 'Follow it for question types, how long the setup is, wording style, depth and the topics that come up most. Where it differs from the defaults above, the profile wins. The JSON format stays as it is.';
  return `${head}\n${text.slice(0, PROFILE_MAX)}\n${use}`;
}

// ---------- multiple-answer questions ----------
// A question has one correct option (card.correct) or, when it asks for several, card.correctSet (2 or more indexes).

export const correctSet = (card) => (Array.isArray(card.correctSet) && card.correctSet.length > 1 ? card.correctSet : [card.correct ?? 0]);
export const isMulti = (card) => correctSet(card).length > 1;

/** picked: an option index or an array of them. Right only when exactly the correct options are picked. */
export function isRight(card, picked) {
  const want = correctSet(card);
  const got = [...new Set([].concat(picked ?? []))];
  return got.length === want.length && want.every((i) => got.includes(i));
}

/** Turn what the AI returned into question records. cards: the cards the questions were built from. */
export function normalizeQuestions(list, cards) {
  return (Array.isArray(list) ? list : [])
    .filter((q) => q && q.question && Array.isArray(q.options) && q.options.length >= 3)
    .map((q) => {
      const src = cards[(Number(q.card) || 1) - 1] || cards[0];
      const options = q.options.slice(0, 6).map(String);
      const set = [...new Set([].concat(q.correct ?? 0).map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n < options.length))].sort((a, b) => a - b);
      const out = { conceptId: src.conceptId, front: String(q.question), options, correct: set[0] ?? 0, explanation: String(q.explanation || '') };
      if (set.length > 1 && set.length < options.length) out.correctSet = set;
      if (q.beyond === true) out.beyond = true;
      return out;
    });
}

/** Tidy the AI's profile text: no code fences, no extra blank lines. */
export function cleanProfile(text) {
  return String(text || '').replace(/^```[a-z]*\s*/i, '').replace(/```\s*$/, '').replace(/\n{3,}/g, '\n\n').trim();
}
