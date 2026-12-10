// Run with: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { profileBlock, correctSet, isMulti, isRight, normalizeQuestions, cleanProfile } from '../js/exam.js';
import { PL300_EXAM_PROFILE } from '../js/data/pl300.js';

test('profileBlock is empty without a profile and differs for cards and questions', () => {
  assert.equal(profileBlock({}), '');
  assert.equal(profileBlock({ examProfile: { text: '   ' } }), '');
  const t = { examProfile: { text: 'Question types\n- single answer' } };
  assert.match(profileBlock(t, 'questions'), /single answer/);
  assert.match(profileBlock(t, 'questions'), /profile wins/);
  assert.match(profileBlock(t, 'cards'), /worth a card/);
  assert.doesNotMatch(profileBlock(t, 'cards'), /profile wins/);
});

test('profileBlock cuts very long profiles', () => {
  const t = { examProfile: { text: 'x'.repeat(10000) } };
  assert.ok(profileBlock(t).length < 3500);
});

test('single answer: correctSet, isMulti, isRight', () => {
  const c = { correct: 2 };
  assert.deepEqual(correctSet(c), [2]);
  assert.equal(isMulti(c), false);
  assert.equal(isRight(c, 2), true);
  assert.equal(isRight(c, [2]), true);
  assert.equal(isRight(c, 1), false);
  assert.equal(isRight(c, [2, 1]), false);
  assert.equal(isRight(c, undefined), false);
  assert.equal(isRight({ correct: 0 }, 0), true, 'index 0 counts');
});

test('multiple answer is right only with exactly the correct options', () => {
  const c = { correct: 1, correctSet: [1, 3] };
  assert.equal(isMulti(c), true);
  assert.equal(isRight(c, [3, 1]), true);
  assert.equal(isRight(c, [1]), false);
  assert.equal(isRight(c, [1, 3, 0]), false);
  assert.equal(isRight(c, [1, 1, 3]), true, 'duplicates do not matter');
  assert.equal(isRight(c, []), false);
});

test('a correctSet with one entry counts as a single answer', () => {
  const c = { correct: 0, correctSet: [0] };
  assert.equal(isMulti(c), false);
});

const cards = [{ conceptId: 'a' }, { conceptId: 'b' }];

test('normalizeQuestions keeps single-answer questions as before', () => {
  const [q] = normalizeQuestions([{ card: 2, question: 'Q?', options: ['a', 'b', 'c', 'd'], correct: 2, explanation: 'why' }], cards);
  assert.equal(q.conceptId, 'b');
  assert.equal(q.correct, 2);
  assert.equal(q.correctSet, undefined);
  assert.equal(q.options.length, 4);
});

test('normalizeQuestions reads multiple-answer questions with 5 or 6 options', () => {
  const [q] = normalizeQuestions([{ card: 1, question: 'Select two.', options: ['a', 'b', 'c', 'd', 'e', 'f', 'g'], correct: [3, 1], explanation: '' }], cards);
  assert.equal(q.options.length, 6);
  assert.deepEqual(q.correctSet, [1, 3]);
  assert.equal(q.correct, 1);
});

test('normalizeQuestions repairs bad answers and drops broken questions', () => {
  const out = normalizeQuestions([
    { question: 'one', options: ['a', 'b', 'c', 'd'], correct: 9 },
    { question: 'two', options: ['a', 'b', 'c', 'd'], correct: [0, 1, 2, 3] },
    { question: 'three', options: ['a', 'b'], correct: 0 },
    { options: ['a', 'b', 'c'] },
    null,
  ], cards);
  assert.equal(out.length, 2);
  assert.equal(out[0].correct, 0);
  assert.equal(out[0].correctSet, undefined);
  assert.equal(out[1].correctSet, undefined, 'all options correct is not a real question');
  assert.deepEqual(normalizeQuestions(undefined, cards), []);
});

test('cleanProfile strips code fences and blank runs', () => {
  assert.equal(cleanProfile('```\nA\n\n\n\nB\n```'), 'A\n\nB');
  assert.equal(cleanProfile(null), '');
});

test('PL-300 starter profile has the four parts, no colons or dashes in prose', () => {
  const t = PL300_EXAM_PROFILE.text;
  for (const part of ['Question types', 'Depth', 'Wording style', 'Frequent topics']) assert.match(t, new RegExp(`^${part}$`, 'm'));
  assert.match(t, /70%/);
  assert.match(t, /row-level security/);
  assert.doesNotMatch(t, /[:;]|—|–/);
});

test('normalizeQuestions keeps the beyond flag only when it is true', () => {
  const cards = [{ conceptId: 'c1' }];
  const [a, b] = normalizeQuestions([
    { question: 'Q1', options: ['a', 'b', 'c', 'd'], correct: 1, beyond: true },
    { question: 'Q2', options: ['a', 'b', 'c', 'd'], correct: 0, beyond: 'yes' },
  ], cards);
  assert.equal(a.beyond, true);
  assert.equal(b.beyond, undefined);
});
