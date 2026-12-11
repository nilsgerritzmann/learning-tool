// Reading study files in the browser: PDF, PowerPoint, Word, text and images become plain text here.
// No AI and no server is involved, so dropping a whole lecture in costs nothing. Only making cards
// from the text later costs anything.

const dec = new TextDecoder();

export const ACCEPT = '.pdf,.pptx,.docx,.txt,.md,.markdown,.csv,.png,.jpg,.jpeg,.webp,.gif';

const EXT = (name) => (name.split('.').pop() || '').toLowerCase();
const IMAGES = ['png', 'jpg', 'jpeg', 'webp', 'gif'];
const TEXTS = ['txt', 'md', 'markdown', 'csv', 'json'];

export const words = (s) => (s.trim() ? s.trim().split(/\s+/).length : 0);

// ---------- zip, because pptx and docx are zip files ----------
async function inflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Read the entries of a zip whose name passes `want`. Office files always store sizes, so no streaming case. */
async function unzip(buf, want) {
  const u8 = new Uint8Array(buf);
  const dv = new DataView(buf);
  let eocd = -1;
  for (let i = u8.length - 22; i >= 0 && i > u8.length - 66000; i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('This file is not a readable Office file.');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out = new Map();
  for (let i = 0; i < count && p + 46 < u8.length; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const cmtLen = dv.getUint16(p + 32, true);
    const off = dv.getUint32(p + 42, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + cmtLen;
    if (!want(name)) continue;
    const start = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true);
    const raw = u8.subarray(start, start + csize);
    out.set(name, method === 0 ? raw : await inflateRaw(raw));
  }
  return out;
}

const xml = (bytes) => new DOMParser().parseFromString(dec.decode(bytes), 'application/xml');
const tags = (node, local) => [...node.getElementsByTagName('*')].filter((e) => e.localName === local);
const clean = (s) => s.replace(/[ \t ]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

// ---------- PowerPoint ----------
async function readPptx(buf) {
  const files = await unzip(buf, (n) => /^ppt\/slides\/slide\d+\.xml$/.test(n) || /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(n));
  const num = (n) => Number(n.match(/(\d+)\.xml$/)[1]);
  const slides = [...files.keys()].filter((n) => n.includes('/slides/')).sort((a, b) => num(a) - num(b));
  return slides.map((n) => {
    const doc = xml(files.get(n));
    // one line per paragraph, so a slide keeps its bullet structure
    const lines = tags(doc, 'p').map((para) => tags(para, 't').map((t) => t.textContent).join('').trim()).filter(Boolean);
    const notes = files.get(`ppt/notesSlides/notesSlide${num(n)}.xml`);
    const note = notes ? tags(xml(notes), 't').map((t) => t.textContent).join(' ').trim() : '';
    const title = lines[0] || `Slide ${num(n)}`;
    const body = lines.slice(1).join('\n');
    return { title, text: clean([body, note && `Notes: ${note}`].filter(Boolean).join('\n')) };
  }).filter((s) => s.title || s.text);
}

// ---------- Word ----------
async function readDocx(buf) {
  const files = await unzip(buf, (n) => n === 'word/document.xml');
  const doc = xml(files.get('word/document.xml'));
  if (!doc) throw new Error('This Word file has no readable text.');
  const out = [{ title: '', text: '' }];
  for (const para of tags(doc, 'p')) {
    const text = tags(para, 't').map((t) => t.textContent).join('').trim();
    if (!text) continue;
    const style = tags(para, 'pStyle')[0]?.getAttribute('w:val') || '';
    if (/^heading[1-3]$/i.test(style)) out.push({ title: text, text: '' });
    else out[out.length - 1].text += text + '\n';
  }
  return out.map((s) => ({ title: s.title, text: clean(s.text) })).filter((s) => s.title || s.text);
}

// ---------- PDF ----------
let pdfjs = null;
async function loadPdfjs() {
  if (!pdfjs) {
    pdfjs = await import('../vendor/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href;
  }
  return pdfjs;
}

async function readPdf(buf, onPage) {
  const lib = await loadPdfjs();
  const doc = await lib.getDocument({ data: buf, isEvalSupported: false, disableFontFace: true }).promise;
  const out = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const content = await (await doc.getPage(i)).getTextContent();
    let text = '';
    for (const it of content.items) text += (it.str || '') + (it.hasEOL ? '\n' : '');
    const lines = clean(text).split('\n').filter((l) => l.trim());
    out.push({ title: (lines[0] || `Page ${i}`).slice(0, 120), text: clean(lines.slice(1).join('\n')) });
    onPage?.(i, doc.numPages);
  }
  doc.destroy?.();
  return out;
}

// ---------- text and images ----------
const readText = (buf) => {
  const all = clean(dec.decode(buf));
  const parts = all.split(/\n(?=#{1,3} )/);
  return parts.map((p) => {
    const m = p.match(/^#{1,3} (.*)$/m);
    return { title: m ? m[1].trim() : '', text: clean(m ? p.replace(m[0], '') : p) };
  }).filter((s) => s.title || s.text);
};

const readImage = (file) => new Promise((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(String(r.result));
  r.onerror = () => rej(new Error('Could not read the image.'));
  r.readAsDataURL(file);
});

/**
 * One file in, one source out: { name, kind, sections:[{title,text}], text, words, images }.
 * onProgress(done, total) reports pages while a long PDF is read.
 */
export async function readFile(file, onProgress) {
  const ext = EXT(file.name);
  if (IMAGES.includes(ext)) return { name: file.name, kind: 'image', sections: [], text: '', words: 0, images: [await readImage(file)] };
  const buf = await file.arrayBuffer();
  let sections;
  if (ext === 'pdf') sections = await readPdf(buf, onProgress);
  else if (ext === 'pptx') sections = await readPptx(buf);
  else if (ext === 'docx') sections = await readDocx(buf);
  else if (TEXTS.includes(ext)) sections = readText(buf);
  else throw new Error(`${file.name} is not a kind of file I can read. Use PDF, PowerPoint, Word, text or a screenshot.`);
  const text = sections.map((s) => [s.title, s.text].filter(Boolean).join('\n')).join('\n\n');
  if (!text.trim()) throw new Error(`${file.name} has no text in it. If it is a scan, add it as screenshots instead.`);
  return { name: file.name, kind: ext, sections, text, words: words(text), images: [] };
}

const EXAM_NAME = /(klausur|exam|pr[uü]fung|probe|mock|übung|uebung|fragen|questions|katalog|catalog|quiz|test\b|aufgaben|practice)/i;
const OUTLINE_NAME = /(gliederung|syllabus|outline|inhalt|contents|toc|übersicht|uebersicht|modulbeschreibung|curriculum)/i;
const EXAM_TEXT = /(\bAufgabe\s*\d|\bPunkte\b|\bpoints\b|\bBearbeitungszeit\b|\bQuestion\s*\d)/gi;

/**
 * What a file most likely is, from its name and a look at its text: 'exam' (past exam, practice exam, question catalogue),
 * 'other' (outline, syllabus) or 'material' (slides, script). The person can change it with one tap.
 */
export function guessBucket(name, text = '', pages = 0) {
  const n = String(name || '');
  if (EXAM_NAME.test(n)) return 'exam';
  if (OUTLINE_NAME.test(n)) return 'other';
  const hits = (String(text).slice(0, 20000).match(EXAM_TEXT) || []).length;
  if (hits >= 3 && (!pages || pages <= 20)) return 'exam';
  return 'material';
}
