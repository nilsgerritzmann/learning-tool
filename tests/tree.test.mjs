import test from 'node:test';
import assert from 'node:assert/strict';
import { pageIndex, readTree, checkTree, treeText } from '../js/tree.js';

const slide = (title, text) => ({ title, text });
const pages = [
  slide('Sustainability Accounting and Reporting', 'Lehrstuhl IUR'),
  slide('Examinations', 'The examination will be a final written exam.'),
  slide('Outline', '1. Foundations\n1.1 Key concepts\n© Prof 3'),
  slide('Key concepts', 'Accountability\nmore text'),
  slide('Key concepts', 'Stakeholders\nmore text'),
  slide('Key concepts', 'Stakeholders\nsame headline again'),
  slide('Outline', '1. Foundations\n1.1 Key concepts\n© Prof 7'),
  slide('Climate reporting', 'Scope 3 emissions'),
];

test('page index groups pages under one header and keeps each headline once', () => {
  const { index } = pageIndex(pages);
  assert.match(index, /p\. 4–6 Key concepts: Accountability \| Stakeholders$/m);
  assert.match(index, /p\. 8 Climate reporting: Scope 3 emissions/);
});

test('organisational pages are left out and repeated outline slides are kept once', () => {
  const { index, outline } = pageIndex(pages);
  assert.doesNotMatch(index, /Examinations/);
  assert.doesNotMatch(index, /Outline/);
  assert.equal(outline.length, 1);
  assert.equal(outline[0].page, 3);
  assert.doesNotMatch(outline[0].text, /©/);
});

test('readTree accepts the asked format and common variants', () => {
  const t = readTree({ tree: [{ title: 'Foundations', sections: [{ title: 'Key concepts', from: 4, to: 6, concepts: [{ title: 'Accountability', page: 4 }, 'Stakeholders'] }] }] });
  assert.equal(t[0].sections[0].concepts.length, 2);
  const v = readTree({ chapters: [{ name: 'A', children: [{ name: 'S', pages: [2, 5], children: [{ name: 'C', page: '3' }] }] }] });
  assert.deepEqual(v[0].sections[0], { title: 'S', from: 2, to: 5, concepts: [{ title: 'C', page: 3 }] });
});

test('checkTree flags bad ranges, examples, duplicates and empty chapters', () => {
  const tree = readTree({ tree: [
    { title: 'A', sections: [{ title: 'S1', from: 10, to: 400, concepts: [{ title: 'Example: RWE', page: 11 }, { title: 'Scope 3', page: 12 }] }] },
    { title: 'B', sections: [{ title: 'S2', from: 5, to: 8, concepts: [{ title: 'Scope 3', page: 9 }] }] },
    { title: 'C', sections: [] },
  ] });
  const issues = checkTree(tree, 291).map((p) => p.issue).join('\n');
  assert.match(issues, /not a valid range/);
  assert.match(issues, /example or exercise/);
  assert.match(issues, /before the section above/);
  assert.match(issues, /appears twice/);
  assert.match(issues, /outside its section/);
  assert.ok(checkTree(tree, 291).some((p) => p.i === 2 && p.hard));
});

test('a clean tree has no problems and prints as indented text', () => {
  const tree = readTree({ tree: [{ title: 'Foundations', sections: [{ title: 'Key concepts', from: 4, to: 6, concepts: [{ title: 'Accountability', page: 4 }, { title: 'Stakeholders', page: 5 }] }] }] });
  assert.deepEqual(checkTree(tree, 8), []);
  assert.equal(treeText(tree), '# Foundations\n## Key concepts (p. 4–6)\n- Accountability (p. 4)\n- Stakeholders (p. 5)');
});

import { parseTreeText } from '../js/tree.js';

test('edited tree text is read back with pages taken out of the titles', () => {
  const tree = [{ title: 'Foundations', sections: [{ title: 'Key concepts', from: 4, to: 6, concepts: [{ title: 'Accountability', page: 4 }, { title: 'Stakeholders', page: 5 }] }] },
    { title: 'Climate', sections: [{ title: 'Scope 3', from: 8, to: 8, concepts: [{ title: 'GHG Protocol', page: 0 }] }] }];
  assert.deepEqual(parseTreeText(treeText(tree)), tree);
  const edited = parseTreeText('## Lonely section (S. 10–12)\n- Idea (p. 11)\n# Chapter two\n- Loose concept\n\n## Real (pp. 20-21)');
  assert.equal(edited.length, 2);
  assert.deepEqual(edited[0], { title: 'Lonely section', sections: [{ title: 'Lonely section', from: 10, to: 12, concepts: [{ title: 'Idea', page: 11 }] }] });
  assert.equal(edited[1].sections[0].title, 'Chapter two');
  assert.deepEqual(edited[1].sections[0].concepts, [{ title: 'Loose concept', page: 0 }]);
  assert.deepEqual(edited[1].sections[1], { title: 'Real', from: 20, to: 21, concepts: [] });
});

test('pages with only a page number are left out of the index', () => {
  const { index } = pageIndex([slide('Intro', 'Text'), slide('26', ''), slide('Chart', '')]);
  assert.doesNotMatch(index, /p\. 2 26/);
  assert.match(index, /p\. 3 Chart/);
});
