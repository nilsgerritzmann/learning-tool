// Offline app shell. The version changes with every build, so a new deploy replaces the old cache.
const CACHE = 'lt-24e1b405467c';
const SHELL = ["./", "favicon.png", "icons/apple-touch-icon.png", "icons/icon-192.png", "icons/icon-512.png", "icons/maskable-512.png", "index.html", "js/ai.js", "js/app.js", "js/chunk.js", "js/config.js", "js/data/pl300.js", "js/exam.js", "js/files.js", "js/model.js", "js/plan.js", "js/platform.js", "js/quality.js", "js/queue.js", "js/srs.js", "js/store.js", "js/sync.js", "js/tree.js", "js/ui.js", "js/version.js", "manifest.webmanifest", "styles.css", "vendor/marked.esm.js", "vendor/purify.es.mjs", "vendor/supabase.js", "vendor/ts-fsrs.mjs"];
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
      e.respondWith(fetch(req).then((r) => { const copy = r.clone(); caches.open(CACHE).then((c) => c.put('./', copy)); return r; }).catch(() => caches.match('./')));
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
