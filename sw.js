// Offline app shell. The version changes with every build, so a new deploy replaces the old cache.
const CACHE = 'lt-0ee7aa329584';
const SHELL = ["./", "favicon.png", "icons/apple-touch-icon.png", "icons/icon-192.png", "icons/icon-512.png", "icons/maskable-512.png", "index.html", "js/ai.js", "js/app.js", "js/chunk.js", "js/config.js", "js/data/pl300.js", "js/exam.js", "js/files.js", "js/localfiles.js", "js/model.js", "js/pipeline.js", "js/scriptcards.js", "js/plan.js", "js/platform.js", "js/quality.js", "js/queue.js", "js/srs.js", "js/store.js", "js/sync.js", "js/tree.js", "js/ui.js", "js/version.js", "manifest.webmanifest", "pipeline/regeln/regelwerk.md", "pipeline/regeln/beispielkarten.json", "pipeline/prompts/00_gemeinsam.md", "pipeline/prompts/01_gliederung.md", "pipeline/prompts/02_fragen_extrahieren.md", "pipeline/prompts/03_fragen_zuordnen.md", "pipeline/prompts/04_folien_klassifizieren.md", "pipeline/prompts/05_karten_generieren.md", "pipeline/prompts/06_luecken_fuellen.md", "pipeline/prompts/07_faktencheck.md", "pipeline/prompts/08_abdeckungstest.md", "pipeline/prompts/09_zusammenfuehren.md", "pipeline/schemas/01_gliederung.json", "pipeline/schemas/02_fragen_extrahieren.json", "pipeline/schemas/03_fragen_zuordnen.json", "pipeline/schemas/04_folien_klassifizieren.json", "pipeline/schemas/05_karten_generieren.json", "pipeline/schemas/06_luecken_fuellen.json", "pipeline/schemas/07_faktencheck.json", "pipeline/schemas/08_abdeckungstest.json", "pipeline/schemas/09_zusammenfuehren.json", "styles.css", "vendor/marked.esm.js", "vendor/purify.es.mjs", "vendor/supabase.js", "vendor/ts-fsrs.mjs"];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('lt-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === location.origin) {
    // own files and page loads: network first, cache when offline
    if (req.mode === 'navigate') {
      // past the browser cache (GitHub Pages lets pages sit there for 10 minutes); only the app page is the offline shell
      const isApp = /\/(index\.html)?$/.test(url.pathname);
      e.respondWith(fetch(url.href, { cache: 'no-cache', credentials: 'same-origin' }).then((r) => { if (isApp && r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put('./', copy)); } return r; }).catch(() => (isApp ? caches.match('./') : caches.match(req, { ignoreSearch: true }))));
      return;
    }
    // network first, so an update shows up on the next start; the cache is only the offline fallback
    e.respondWith(fetch(req, { cache: 'no-cache' }).then((r) => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); } return r; }).catch(() => caches.match(req, { ignoreSearch: true })));
    return;
  }
  if (url.hostname.endsWith('fonts.googleapis.com') || url.hostname.endsWith('fonts.gstatic.com')) {
    e.respondWith(caches.open(CACHE + '-fonts').then(async (c) => {
      const hit = await c.match(req);
      if (hit) return hit;
      const r = await fetch(req);
      if (r.ok || r.type === 'opaque') c.put(req, r.clone());
      return r;
    }));
  }
});
