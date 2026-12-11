import test from 'node:test';
import assert from 'node:assert/strict';
import { guessBucket } from '../js/files.js';

test('files are sorted by name and text', () => {
  assert.equal(guessBucket('VM_Übungsklausur.pdf'), 'exam');
  assert.equal(guessBucket('VM_Fragenkatalog.pdf'), 'exam');
  assert.equal(guessBucket('Altklausur SS24.pdf'), 'exam');
  assert.equal(guessBucket('Syllabus 2025.docx'), 'other');
  assert.equal(guessBucket('Gliederung.pdf'), 'other');
  assert.equal(guessBucket('MRB_Resourced_Based_View_of_Strategy.pdf'), 'material');
  assert.equal(guessBucket('scan.pdf', 'Aufgabe 1 (7 Punkte) ... Aufgabe 2 (10 Punkte) ... Aufgabe 3', 5), 'exam');
  assert.equal(guessBucket('script.pdf', 'Aufgabe 1 Punkte Aufgabe 2 Punkte', 300), 'material');
});
