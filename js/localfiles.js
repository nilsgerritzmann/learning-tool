// Original files of a topic, kept on this device only (never synced, never in a backup).
// The script PDF stays here so slide pictures can be cut out when cards are written: tables and diagrams
// are learned from the slide itself. Another device has the text only and writes cards without pictures.

const DB = 'lt-files', STORE = 'files';
let dbp = null;

function db() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') { reject(new Error('no storage')); return; }
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    }).catch((e) => { dbp = null; throw e; });
  }
  return dbp;
}

const tx = async (mode, fn) => {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(req?.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
};

/** Keep a file under the id of its source (snippet). Fails quietly: pictures are a bonus, not a must. */
export async function putFile(id, blob) {
  try { await tx('readwrite', (s) => s.put(blob, id)); return true; } catch { return false; }
}

export async function getFile(id) {
  try { return (await tx('readonly', (s) => s.get(id))) || null; } catch { return null; }
}

export async function deleteFiles(ids) {
  try { await tx('readwrite', (s) => { ids.forEach((id) => s.delete(id)); return null; }); } catch { /* nothing kept */ }
}

// ---------- pictures of PDF pages ----------
let pdfjs = null;
const open = new Map(); // source id -> pdf document promise
const pics = new Map(); // `${id}:${page}` -> data url

async function lib() {
  if (!pdfjs) {
    pdfjs = await import('../vendor/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href;
  }
  return pdfjs;
}

/**
 * A page of a kept PDF as a JPEG data URL (long side `max` px), or '' when the file is not on this device.
 * Small enough to sit on a card and sync: about 60 to 150 KB.
 */
export async function pageImage(sourceId, page, { max = 1000, quality = 0.62 } = {}) {
  const key = `${sourceId}:${page}:${max}`;
  if (pics.has(key)) return pics.get(key);
  try {
    if (!open.has(sourceId)) {
      open.set(sourceId, (async () => {
        const blob = await getFile(sourceId);
        if (!blob) return null;
        const L = await lib();
        return L.getDocument({ data: await blob.arrayBuffer(), isEvalSupported: false, disableFontFace: true }).promise;
      })());
    }
    const doc = await open.get(sourceId);
    if (!doc || page < 1 || page > doc.numPages) return '';
    const p = await doc.getPage(page);
    const v1 = p.getViewport({ scale: 1 });
    const v = p.getViewport({ scale: max / Math.max(v1.width, v1.height) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(v.width); canvas.height = Math.round(v.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    await p.render({ canvasContext: ctx, viewport: v }).promise;
    const url = canvas.toDataURL('image/jpeg', quality);
    pics.set(key, url);
    return url;
  } catch { return ''; }
}
