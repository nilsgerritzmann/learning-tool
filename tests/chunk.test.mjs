import test from 'node:test';
import assert from 'node:assert/strict';
import { assignSections, piecesOf, allot, budgetFor, CAP } from '../js/chunk.js';

const modules = [
  { id: 'm1', title: 'Get data from sources', units: [{ title: 'Connect to a database' }] },
  { id: 'm2', title: 'Clean and transform data', units: [{ title: 'Power Query editor' }] },
  { id: 'm3', title: 'Design a data model', units: [{ title: 'Star schema relationships' }] },
];

test('sections go to the module with the most shared words', () => {
  const src = { id: 's', title: 'deck', sections: [
    { title: 'Get data from sources', text: 'Connectors' },
    { title: 'Slide 2', text: 'nothing special here' },
    { title: 'Power Query editor', text: 'Clean steps' },
    { title: 'Star schema relationships', text: 'Fact and dimension tables' },
  ] };
  const r = assignSections(modules, [src]);
  assert.equal(r.get('m1').length, 2); // the untitled slide stays with the module before
  assert.equal(r.get('m2').length, 1);
  assert.equal(r.get('m3').length, 1);
});

test('leading sections without a match go to the first module', () => {
  const r = assignSections(modules, [{ id: 's', title: 'x', sections: [{ title: 'Welcome', text: 'hi' }] }]);
  assert.equal(r.get('m1').length, 1);
});

test('no modules gives an empty result', () => {
  assert.equal(assignSections([], [{ id: 's', sections: [{ title: 'a', text: 'b' }] }]).size, 0);
});

test('pieces: small module is one piece, big module is at most four', () => {
  const small = [{ sourceId: 'a', title: 't', text: 'x'.repeat(500) }];
  assert.equal(piecesOf(small).length, 1);
  const big = Array.from({ length: 40 }, (_, i) => ({ sourceId: 'a', title: `s${i}`, text: 'y'.repeat(5000) }));
  const p = piecesOf(big);
  assert.ok(p.length <= 4 && p.length >= 2);
  assert.ok(p.every((x) => x.text.length > 0));
});

test('pieces: one huge section is cut', () => {
  const p = piecesOf([{ sourceId: 'a', title: 'big', text: 'z'.repeat(40000) }]);
  assert.ok(p.length >= 2 && p.length <= 4);
});

test('allot never passes the cap and gives each piece at least two', () => {
  for (const lens of [[100], [100, 100], [10, 1000, 10, 10], [5000, 5000, 5000, 5000]]) {
    const n = allot(lens);
    assert.ok(n.reduce((a, b) => a + b, 0) <= CAP, JSON.stringify(n));
    assert.ok(n.every((x) => x >= 2));
  }
});

test('budget grows with the material and stops at the cap', () => {
  assert.equal(budgetFor(100), 3);
  assert.equal(budgetFor(2100), 6);
  assert.equal(budgetFor(100000), CAP);
});

import { assignByPages } from '../js/chunk.js';

test('pages go to the module whose range holds them', () => {
  const src = { id: 's1', title: 'Script', sections: [{ title: 'Title', text: '' }, { title: 'Outline', text: 'x' }, { title: 'A', text: 'a' }, { title: 'B', text: 'b' }, { title: 'Gap', text: 'g' }, { title: 'C', text: 'c' }] };
  const map = assignByPages([{ id: 'm1', pages: [3, 4] }, { id: 'm2', pages: [6, 6] }], src);
  assert.deepEqual(map.get('m1').map((x) => x.title), ['A', 'B', 'Gap']);
  assert.deepEqual(map.get('m2').map((x) => x.title), ['C']);
  assert.equal(map.get('m1')[0].sourceId, 's1');
});
