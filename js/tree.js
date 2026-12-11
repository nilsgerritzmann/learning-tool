// Pure helpers for the knowledge tree: a compact page index of a script for the AI, and reading and checking its answer.
// No imports on purpose, so node can test this file on its own.

const TOC = /^((module |course )?outline|agenda|contents|table of contents|overview of the course|gliederung|inhalt|inhaltsverzeichnis|agenda und gliederung)\b/i;
const ORGA = /^(about|course design|learning objectives|examinations?|exam|literature|literatur|useful links|abbreviations|abkürzungen|organisation|organisatorisches|kontakt|contact|klausur|prüfung|lernziele)\b/i;

const short = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const firstLine = (t) => String(t || '').split('\n').map((l) => l.trim()).find(Boolean) || '';

/**
 * Turn the pages of a script into a short index the AI can read in one call, even on free limits.
 * pages: [{ title, text }] in page order, as files.js reads a PDF (title = first line of the page).
 * Pages in a row with the same running header become one line: "p. 158–187 Climate reporting: TCFD | ESRS E1 … ".
 * Outline pages are kept whole as a separate block, organisational pages are dropped.
 */
export function pageIndex(pages, { maxHeadline = 70, maxLine = 900 } = {}) {
  const outline = [];
  const groups = [];
  pages.forEach((p, i) => {
    const page = i + 1;
    const head = short(p.title, 90);
    if (TOC.test(head)) {
      // Outline slides repeat between chapters; only the footer (page number) differs, so compare without it.
      const body = String(p.text || '').split('\n').filter((l) => !/©|^\s*\d+\s*$/.test(l)).join('\n').trim();
      const key = body.replace(/\s+/g, ' ').toLowerCase();
      if (body && !outline.some((o) => o.key === key)) outline.push({ page, key, text: body.slice(0, 3000) });
      return;
    }
    const line = short(firstLine(p.text), maxHeadline);
    const last = groups[groups.length - 1];
    if (last && last.head.toLowerCase() === head.toLowerCase() && last.to === page - 1) {
      last.to = page;
      if (line && !last.lines.includes(line)) last.lines.push(line);
    } else {
      groups.push({ head, from: page, to: page, lines: line ? [line] : [] });
    }
  });
  // pages that are only a picture leave nothing but their page number as headline: no use to the AI
  const kept = groups.filter((g) => !ORGA.test(g.head) && !(/^\d{1,4}$/.test(g.head.trim()) && !g.lines.length) && g.head.trim());
  const index = kept.map((g) => {
    const range = g.from === g.to ? `p. ${g.from}` : `p. ${g.from}–${g.to}`;
    return short(`${range} ${g.head}${g.lines.length ? ': ' + g.lines.join(' | ') : ''}`, maxLine);
  }).join('\n');
  return { outline: outline.map(({ page, text }) => ({ page, text })), index, pages: pages.length };
}

/** Read the AI answer into [{ title, sections:[{ title, from, to, concepts:[{ title, page }] }] }]. */
export function readTree(data) {
  const list = data?.tree || data?.chapters || (Array.isArray(data) ? data : []);
  const num = (x) => { const n = parseInt(x, 10); return Number.isFinite(n) ? n : 0; };
  const str = (x) => String(x?.title ?? x?.name ?? x ?? '').trim();
  return list.map((c) => ({
    title: str(c),
    sections: (c.sections || c.children || []).map((s) => {
      const pg = s.pages || [];
      return {
        title: str(s),
        from: num(s.from ?? pg[0]),
        to: num(s.to ?? pg[1] ?? pg[0]),
        concepts: (s.concepts || s.children || []).map((k) => ({ title: str(k), page: num(k.page) })).filter((k) => k.title),
      };
    }).filter((s) => s.title),
  })).filter((c) => c.title);
}

/** Problems in the shape quality.js uses: [{ i, hard, issue }]. i is the chapter. */
export function checkTree(tree, pageCount) {
  const p = [];
  if (!tree.length) return [{ i: 0, hard: true, issue: 'The tree is empty.' }];
  if (tree.length > 12) p.push({ i: 0, hard: false, issue: `There are ${tree.length} chapters. Use the chapters of the script, at most 12.` });
  let lastFrom = 0;
  const seen = new Map();
  tree.forEach((c, i) => {
    if (c.title.length > 80) p.push({ i, hard: false, issue: `Chapter "${c.title.slice(0, 40)}…" has a title far too long for a heading.` });
    if (!c.sections.length) p.push({ i, hard: true, issue: `Chapter "${c.title}" has no sections.` });
    if (c.sections.length > 10) p.push({ i, hard: false, issue: `Chapter "${c.title}" has ${c.sections.length} sections. Merge them into at most 10.` });
    c.sections.forEach((s) => {
      if (!s.from || !s.to || s.from > s.to || s.to > pageCount) p.push({ i, hard: false, issue: `Section "${s.title}" has the page range ${s.from}–${s.to}, which is not a valid range inside the ${pageCount} pages.` });
      else if (s.from < lastFrom) p.push({ i, hard: false, issue: `Section "${s.title}" starts on page ${s.from}, before the section above it. Keep the order of the script.` });
      if (s.from) lastFrom = s.from;
      if (!s.concepts.length) p.push({ i, hard: false, issue: `Section "${s.title}" has no concepts.` });
      if (s.concepts.length > 9) p.push({ i, hard: false, issue: `Section "${s.title}" has ${s.concepts.length} concepts. Merge them into at most 8.` });
      s.concepts.forEach((k) => {
        if (k.title.length > 48) p.push({ i, hard: false, issue: `Concept "${k.title.slice(0, 40)}…" is too long. Name it in at most 5 words.` });
        if (/^(example|beispiel|exercise|übung|case|fallstudie)\b/i.test(k.title)) p.push({ i, hard: false, issue: `"${k.title}" is an example or exercise, not a concept. Name the idea it illustrates instead, or leave it out.` });
        if (k.page && s.from && s.to && (k.page < s.from || k.page > s.to)) p.push({ i, hard: false, issue: `Concept "${k.title}" points to page ${k.page}, outside its section (${s.from}–${s.to}).` });
        const key = k.title.toLowerCase();
        if (seen.has(key)) p.push({ i, hard: false, issue: `Concept "${k.title}" appears twice (also in "${seen.get(key)}"). Keep it in one place.` });
        else seen.set(key, s.title);
      });
    });
  });
  return p;
}

/** The tree as indented text: "# chapter", "## section (p. a–b)", "- concept (p. n)". */
export const treeText = (tree) => tree.map((c) => [`# ${c.title}`, ...c.sections.flatMap((s) => [
  `## ${s.title} (p. ${s.from === s.to ? s.from : `${s.from}–${s.to}`})`,
  ...s.concepts.map((k) => `- ${k.title}${k.page ? ` (p. ${k.page})` : ''}`),
])].join('\n')).join('\n');

const PAGES = /\s*\((?:p|pp|s|seite|page)\.?\s*(\d+)(?:\s*[–-]\s*(\d+))?\)\s*$/i;

/**
 * Read the tree back from the text the person edited: "# chapter", "## section (p. a–b)", "- concept (p. n)".
 * Page notes in brackets are taken out of the titles again. A section without a chapter goes into a chapter of the
 * same name, a concept without a section into a section named like its chapter. Returns the shape of readTree.
 */
export function parseTreeText(text) {
  const out = [];
  let ch = null, sec = null;
  const pages = (s) => { const m = s.match(PAGES); return m ? { title: s.replace(PAGES, '').trim(), a: Number(m[1]), b: Number(m[2] || m[1]) } : { title: s.trim(), a: 0, b: 0 }; };
  for (const raw of String(text || '').replace(/\r/g, '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    let m;
    if ((m = line.match(/^##+\s+(.*)$/))) {
      const p = pages(m[1]);
      if (!p.title) continue;
      if (!ch) { ch = { title: p.title, sections: [] }; out.push(ch); }
      sec = { title: p.title, from: p.a, to: p.b, concepts: [] };
      ch.sections.push(sec);
    } else if ((m = line.match(/^#\s+(.*)$/))) {
      const t = pages(m[1]).title;
      if (!t) continue;
      ch = { title: t, sections: [] }; out.push(ch); sec = null;
    } else {
      const p = pages(line.replace(/^([-*+•]|\d+[.)])\s+/, ''));
      if (!p.title) continue;
      if (!ch) { ch = { title: p.title, sections: [] }; out.push(ch); }
      if (!sec) { sec = { title: ch.title, from: 0, to: 0, concepts: [] }; ch.sections.push(sec); }
      sec.concepts.push({ title: p.title, page: p.a });
    }
  }
  return out.filter((c) => c.sections.length);
}
