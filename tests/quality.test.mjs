// Run with: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkCards, checkQuestions, keepGood, problemList } from '../js/quality.js';

test('good cards pass', () => {
  assert.deepEqual(checkCards([{ front: 'What is WACC?', back: 'The weighted average cost of debt and equity.' }]), []);
});

test('card problems: empty, duplicate, echo, material, length', () => {
  const cards = [
    { front: '', back: 'x' },
    { front: 'What is WACC?', back: 'Cost of capital.' },
    { front: 'what is wacc', back: 'Again.' },
    { front: 'Define beta?', back: 'define beta' },
    { front: 'What does the text say about risk?', back: 'Risk matters.' },
    { front: 'What is leverage?', back: Array(40).fill('word').join(' ') },
  ];
  const p = checkCards(cards, { maxWords: 20 });
  const hard = new Set(p.filter((x) => x.hard).map((x) => x.i));
  assert.deepEqual([...hard].sort(), [0, 2, 3]);
  assert.ok(p.some((x) => x.i === 4 && !x.hard && /stand alone/.test(x.issue)));
  assert.ok(p.some((x) => x.i === 5 && !x.hard && /40 words/.test(x.issue)));
  assert.equal(keepGood(cards, p).length, 3);
  assert.match(problemList(p), /Item 1: front or back is empty/);
});

test('cards that repeat existing ones are dropped', () => {
  const p = checkCards([{ front: 'What is WACC?', back: 'b' }], { existing: ['What is WACC ?'] });
  assert.equal(p[0].hard, true);
});

const good = { front: 'You need X. What should you use?', options: ['Alpha tool here', 'Beta tool here', 'Gamma tool here', 'Delta tool here'], correct: 2, explanation: 'Because.' };

test('a good question passes', () => {
  assert.deepEqual(checkQuestions([good]), []);
});

test('question problems', () => {
  const qs = [
    { ...good, options: ['a', 'a', 'b', 'c'] },
    { ...good, options: ['x', 'y', 'z', 'All of the above'] },
    { ...good, correct: 7 },
    { ...good, options: ['short option one', 'tiny option two', 'small option three', 'a very long and detailed correct answer that clearly stands out from all the rest'], correct: 3 },
    { ...good, explanation: '' },
    { ...good, options: ['one', 'two', 'three', 'four', 'five'] },
    { ...good, front: 'Use the Gamma tool here. What should you use?' },
  ];
  const p = checkQuestions(qs);
  const issues = (i) => p.filter((x) => x.i === i);
  assert.ok(issues(0).some((x) => x.hard));
  assert.ok(issues(1).some((x) => x.hard));
  assert.ok(issues(2).some((x) => x.hard));
  assert.ok(issues(3).some((x) => /gives it away/.test(x.issue)), 'long correct option');
  assert.ok(issues(4).some((x) => /explanation/.test(x.issue)));
  assert.ok(issues(5).some((x) => /exactly 4/.test(x.issue)));
  assert.ok(issues(6).some((x) => /already written in the question/.test(x.issue)));
});

test('multiple-answer questions may have 5 or 6 options', () => {
  const q = { ...good, options: ['a one', 'b two', 'c three', 'd four', 'e five'], correct: 0, correctSet: [0, 3] };
  assert.deepEqual(checkQuestions([q]), []);
});
