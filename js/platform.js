// Where the app runs, and what it can use there.
//  - 'artifact': installed from Claude (desktop app or claude.ai). AI comes from your Claude
//    account, data lives in the artifact's private per-user storage, images in its file storage,
//    web pages are fetched through the Parallel Search connector.
//  - 'local': started with start.command / server.py. Data in the browser, AI via API key or Ollama.
//  - 'web': the hosted web app (GitHub Pages, installable on a phone). Data in the browser, synced
//    through Supabase when signed in; AI and page loading through your Claude API key.

export const platform = {
  env: 'local',
  db: null, uid: null, sample: null, mcp: null, assets: null, downloads: null, desktop: null,
  imagesOk: false, maxImages: 0, helperOnline: false,
};

export const FETCH_SERVER = 'Parallel Search';

export async function initPlatform() {
  const c = window.claude;
  if (c && typeof c.use === 'function') {
    platform.env = 'artifact';
    const names = ['db', 'user', 'sample', 'mcp', 'assets', 'downloads', 'desktop'];
    const got = await Promise.all(names.map((n) => c.use(n).catch(() => null)));
    const [db, user, sample, mcp, assets, downloads, desktop] = got;
    Object.assign(platform, { db, sample, mcp, assets, downloads, desktop });
    if (user) platform.uid = await user.id().catch(() => null);
    if (sample) {
      const lim = await sample.limits().catch(() => null);
      platform.imagesOk = !!lim?.images;
      platform.maxImages = lim?.images?.maxCount || 0;
    }
  } else {
    try {
      if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) && location.protocol !== 'file:') throw new Error('hosted');
      const r = await fetch('api/ping', { cache: 'no-store' });
      platform.helperOnline = r.ok && (r.headers.get('content-type') || '').includes('json');
    } catch { platform.helperOnline = false; }
    platform.env = platform.helperOnline ? 'local' : 'web';
  }
  return platform;
}

export const isArtifact = () => platform.env === 'artifact';
export const isWeb = () => platform.env === 'web';
export const canFetchPages = () => {
  if (isArtifact()) return !!platform.mcp;
  if (isWeb()) return true; // the free reader needs no key; Gemini or Claude are the fallback
  return platform.helperOnline;
};

/** Read a public page with the free Jina Reader (no key, allows calls from a web app). Returns { title, text } or throws. */
export async function fetchPageViaReader(url) {
  const res = await fetch('https://r.jina.ai/' + url, { headers: { 'X-Target-Selector': 'main', 'X-Retain-Images': 'none' } });
  const raw = await res.text();
  if (!res.ok) throw new Error(`Reader error ${res.status}`);
  if (/^Warning: Target URL returned error/m.test(raw)) throw new Error('The page was not found.');
  const title = (raw.match(/^Title:\s*(.*)$/m) || [])[1] || '';
  const body = raw.includes('Markdown Content:') ? raw.slice(raw.indexOf('Markdown Content:') + 17) : raw;
  const text = body.trim();
  if (text.length < 120) throw new Error('The page had no readable text.');
  return { title: title.replace(/ - Training$/, '').trim(), text };
}

/** Data URL or URL → Blob. */
export async function toBlob(src) {
  if (src.startsWith('data:')) {
    const [head, data] = src.split(',');
    const type = head.match(/data:(.*?);/)?.[1] || 'image/png';
    const bin = atob(data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type });
  }
  return (await fetch(src)).blob();
}

/** Blob → data URL (for the local Claude API / Ollama path). */
export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

/** Keep a pasted image. In the app it goes to the artifact's file storage; locally it stays a data URL. */
export async function saveImage(dataUrl) {
  if (!isArtifact()) return dataUrl;
  if (!platform.assets) throw new Error('Images cannot be stored here.');
  const res = await platform.assets.upload(await toBlob(dataUrl));
  return res.url || `/_blob/${res.id}`;
}

/** Strip Microsoft Learn's navigation and footer from a fetched page. */
function cleanPage(text) {
  let t = text;
  const h1 = t.search(/^# /m);
  if (h1 > 0) t = t.slice(h1);
  for (const marker of ['\n* * *\n\n## Next unit', '\n## Next unit', '\n## Feedback', '\nNeed help? See our']) {
    const i = t.indexOf(marker);
    if (i > 0) t = t.slice(0, i);
  }
  return t.replace(/^Completed \d+ XP\s*$/m, '').replace(/\n{3,}/g, '\n\n').trim();
}

const MCP_HELP = {
  server_not_connected: `The ${FETCH_SERVER} connector is not connected. Add it in claude.ai Settings → Connectors, or paste the text instead.`,
  needs_reauth: `Reconnect ${FETCH_SERVER} in claude.ai Settings → Connectors.`,
  not_in_manifest: `Fetching pages is turned off for this app. Paste the text instead.`,
  approval_required: 'Fetching the page needs your approval. Click again and allow it.',
  blocked_by_policy: 'Your organization blocks this connector. Paste the text instead.',
  selection_required: `Choose which ${FETCH_SERVER} connector to use when Claude asks, then try again.`,
};

/** Fetch a web page as readable text: { title, text, truncated }. */
export async function fetchPage(url) {
  if (isWeb()) {
    let page;
    try { page = await fetchPageViaReader(url); }
    catch (readerErr) {
      if (!platform.webFetch?.()) throw new Error(`The page could not be loaded (${readerErr.message}). Copy the text in instead.`);
      const { fetchPageVia } = await import('./ai.js');
      page = await fetchPageVia(url);
    }
    const text = cleanPage(page.text).slice(0, 60000);
    return { url, title: page.title || url, text, truncated: page.text.length > 60000 };
  }
  if (!isArtifact()) {
    if (!platform.helperOnline) throw new Error('The local helper is not running.');
    const res = await fetch(`api/fetch?url=${encodeURIComponent(url)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Fetch failed');
    return data;
  }
  if (!platform.mcp) throw new Error('Fetching pages is not available here. Paste the text instead.');
  let result;
  try {
    result = await platform.mcp.callTool(FETCH_SERVER, 'web_fetch', { urls: [url], full_content: true, objective: 'The main lesson or article text of this page' });
  } catch (e) {
    throw new Error(MCP_HELP[e?.code] || e?.message || 'The page could not be fetched.');
  }
  let p = result?.payload;
  if (typeof p === 'string') { try { p = JSON.parse(p); } catch { /* keep text */ } }
  const r = p?.results?.[0];
  const raw = r?.full_content || (r?.excerpts || []).join('\n\n') || (typeof p === 'string' ? p : '');
  if (!raw) throw new Error(p?.errors?.[0]?.message || 'The page came back empty.');
  const text = cleanPage(raw).slice(0, 60000);
  return { url, title: (r?.title || url), text, truncated: raw.length > 60000 };
}

/** Save a text file for the person (backup export). */
export async function downloadText(filename, text) {
  if (isArtifact()) {
    if (!platform.downloads) throw new Error('Downloads are not available here.');
    try { await platform.downloads.save({ filename, data: text }); return true; }
    catch (e) { if (e?.code === 'declined') return false; throw new Error(e?.message || 'The file could not be saved.'); }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  return true;
}

/** App icon for the installed desktop app: drawn on a canvas. */
export function drawIcon(size = 256) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.fillStyle = '#1D3BD1';
  g.beginPath(); g.roundRect(0, 0, size, size, size * 0.22); g.fill();
  // a stack of index cards, the front one highlighter yellow
  const card = (x, y, w, h, fill) => { g.fillStyle = fill; g.beginPath(); g.roundRect(x, y, w, h, size * 0.05); g.fill(); };
  card(size * 0.30, size * 0.24, size * 0.46, size * 0.32, 'rgba(255,255,255,.35)');
  card(size * 0.26, size * 0.31, size * 0.46, size * 0.32, 'rgba(255,255,255,.65)');
  card(size * 0.22, size * 0.38, size * 0.50, size * 0.36, '#F2E94E');
  g.strokeStyle = '#1D3BD1'; g.lineWidth = size * 0.035; g.lineCap = 'round';
  g.beginPath(); g.moveTo(size * 0.31, size * 0.50); g.lineTo(size * 0.60, size * 0.50); g.moveTo(size * 0.31, size * 0.60); g.lineTo(size * 0.52, size * 0.60); g.stroke();
  return c.toDataURL('image/png');
}
