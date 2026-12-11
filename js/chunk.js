// Pure helpers for the card queue: sort document sections into modules and cut them into pieces.
// No imports on purpose, so node can test this file on its own.

export const CAP = 12;          // cards per module, at most
export const MAX_PIECES = 4;    // calls per module, at most

const STOP = new Set(['und', 'der', 'die', 'das', 'the', 'and', 'for', 'with', 'von', 'mit', 'ein', 'eine', 'that', 'this', 'from', 'into', 'your', 'about', 'what', 'how', 'introduction', 'overview', 'einführung', 'übersicht']);

export const tokens = (s) => String(s || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 4 && !STOP.has(w));

/**
 * Sort the sections of the documents into modules.
 * modules: [{ id, title, units?: [{title}] }] in course order
 * sources: [{ id, title, sections: [{title, text}] }] in reading order
 * A section goes to the module whose title and units share the most words with it. A section that matches nothing
 * stays with the module before it, because documents follow the order of the course. Returns Map(moduleId -> [{ sourceId, source, title, text }]).
 */
export function assignSections(modules, sources) {
  const out = new Map(modules.map((m) => [m.id, []]));
  if (!modules.length) return out;
  const vocab = modules.map((m) => ({ id: m.id, t: new Set(tokens(m.title)), u: new Set(tokens((m.units || []).map((u) => u.title).join(' '))) }));
  for (const src of sources) {
    let prev = null;
    for (const sec of src.sections || []) {
      if (!(sec.text || '').trim() && !(sec.title || '').trim()) continue;
      const head = tokens(sec.title);
      const body = new Set(tokens((sec.text || '').slice(0, 400)));
      let best = null, bestScore = 0;
      for (const v of vocab) {
        let s = 0;
        for (const w of head) { if (v.t.has(w)) s += 4; else if (v.u.has(w)) s += 3; }
        for (const w of body) { if (v.t.has(w)) s += 1.5; else if (v.u.has(w)) s += 1; }
        if (v.id === prev) s += 0.75; // ties go to the module we are already in
        if (s > bestScore) { bestScore = s; best = v.id; }
      }
      const target = bestScore >= 1.5 ? best : (prev || vocab[0].id);
      prev = target;
      out.get(target).push({ sourceId: src.id, source: src.title, title: sec.title || '', text: sec.text || '' });
    }
  }
  return out;
}

/**
 * Sort the pages of one script into modules by their page ranges, for topics built with buildTree.
 * modules: [{ id, pages: [from, to] }], source: { id, title, sections } with one section per page (page = index + 1).
 * Pages outside every range go to the module before them, so nothing is lost. Same return shape as assignSections.
 */
export function assignByPages(modules, source) {
  const out = new Map(modules.map((m) => [m.id, []]));
  const ranged = modules.filter((m) => Array.isArray(m.pages) && m.pages[0] > 0).sort((a, b) => a.pages[0] - b.pages[0]);
  if (!ranged.length || !source) return out;
  (source.sections || []).forEach((sec, i) => {
    const page = i + 1;
    if (!(sec.text || '').trim() && !(sec.title || '').trim()) return;
    let target = ranged.find((m) => page >= m.pages[0] && page <= (m.pages[1] || m.pages[0]));
    if (!target) target = [...ranged].reverse().find((m) => m.pages[0] <= page);
    if (!target) return; // before the first range: title page, outline, organisation
    out.get(target.id).push({ sourceId: source.id, source: source.title, title: sec.title || '', text: sec.text || '', page });
  });
  return out;
}

const block = (s) => [s.title ? `## ${s.title}` : '', s.text].filter(Boolean).join('\n');

/** Cut the sections of one module into at most `maxPieces` pieces of about `max` characters, at section borders. */
export function piecesOf(secs, { max = 14000, maxPieces = MAX_PIECES } = {}) {
  const blocks = secs.map((s) => ({ sourceId: s.sourceId, text: block(s) })).filter((b) => b.text.trim());
  const total = blocks.reduce((a, b) => a + b.text.length, 0);
  if (!total) return [];
  const size = Math.max(max, Math.ceil(total / maxPieces));
  const out = [];
  let cur = { text: '', sourceIds: new Set() };
  const flush = () => { if (cur.text) out.push({ text: cur.text, sourceIds: [...cur.sourceIds] }); cur = { text: '', sourceIds: new Set() }; };
  for (const b of blocks) {
    let t = b.text;
    while (t.length > size) { // one huge section: cut it
      if (cur.text) flush();
      out.push({ text: t.slice(0, size), sourceIds: [b.sourceId] });
      t = t.slice(size);
    }
    if (cur.text && cur.text.length + t.length > size) flush();
    cur.text += (cur.text ? '\n\n' : '') + t;
    if (b.sourceId) cur.sourceIds.add(b.sourceId);
  }
  flush();
  return out.slice(0, maxPieces);
}

/** Share the card budget over the pieces by length. Every piece gets at least 2, the sum never passes `cap`. */
export function allot(lens, cap = CAP) {
  if (!lens.length) return [];
  const total = lens.reduce((a, b) => a + b, 0) || 1;
  const n = lens.map((l) => Math.max(2, Math.round((cap * l) / total)));
  while (n.reduce((a, b) => a + b, 0) > cap) {
    const i = n.indexOf(Math.max(...n));
    if (n[i] <= 2) break;
    n[i]--;
  }
  return n;
}

/** How many cards a module's material deserves: about one per 350 characters, between 3 and the cap. */
export const budgetFor = (chars, cap = CAP) => Math.min(cap, Math.max(3, Math.round(chars / 350)));
