// Sync between devices through Supabase (web app).
// Local data stays the source of truth on each device; every change is queued in an outbox
// and pushed, and changes from other devices are pulled by their server timestamp.
// Conflicts: the last write wins, per record.
import { state, all, onLocalChange, applyRemote, STORES } from './store.js';
import { CONFIG } from './config.js';

const OUT_KEY = 'lt-outbox';
const CFG_KEY = 'lt-sync-config';
const TABLE = 'records';

let sb = null;
let userId = null;
let timer = null;
let running = null;
const listeners = new Set();
const remoteListeners = new Set();

export const sync = { configured: false, signedIn: false, email: '', lastSync: null, busy: false, error: '', pending: 0 };

// outbox: key "store|id" -> version (bumped on every local change)
const outbox = new Map(load(OUT_KEY, []));
sync.pending = outbox.size;

function load(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } }
function save(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full or blocked */ } }
const persistOutbox = () => save(OUT_KEY, [...outbox.entries()]);
const emit = () => { sync.pending = outbox.size; listeners.forEach((fn) => { try { fn(sync); } catch { /* ignore */ } }); };
export const onSync = (fn) => listeners.add(fn);
export const onRemoteChange = (fn) => remoteListeners.add(fn);

export function syncConfig() {
  if (CONFIG.supabaseUrl && CONFIG.supabaseAnonKey) return { url: CONFIG.supabaseUrl, key: CONFIG.supabaseAnonKey, fixed: true };
  const c = load(CFG_KEY, null);
  return c && c.url && c.key ? { ...c, fixed: false } : null;
}

export function saveSyncConfig(url, key) { save(CFG_KEY, { url: url.trim().replace(/\/$/, ''), key: key.trim() }); }

function loadLibrary() {
  if (window.supabase?.createClient) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'vendor/supabase.js';
    s.onload = resolve;
    s.onerror = () => reject(new Error('The sync library could not be loaded.'));
    document.head.append(s);
  });
}

const lastKey = () => `lt-lastpull-${userId}`;
const firstKey = () => `lt-uploaded-${userId}`;

function setSession(session) {
  const was = userId;
  userId = session?.user?.id || null;
  sync.signedIn = !!userId;
  sync.email = session?.user?.email || '';
  sync.lastSync = userId ? load(`lt-lastsync-${userId}`, null) : null;
  emit();
  if (userId && userId !== was) {
    // first sign-in on this device: upload everything that is already here
    if (!load(firstKey(), false)) {
      for (const s of STORES) for (const r of all(s)) queueKey(s, r.id);
      persistOutbox();
      save(firstKey(), true);
    }
    syncNow();
  }
}

function queueKey(store, id) { outbox.set(`${store}|${id}`, (outbox.get(`${store}|${id}`) || 0) + 1); }

export async function initSync() {
  onLocalChange((store, recs) => {
    for (const r of recs) queueKey(store, r.id);
    persistOutbox();
    emit();
    schedulePush();
  });
  const cfg = syncConfig();
  sync.configured = !!cfg;
  if (!cfg) { emit(); return; }
  try {
    await loadLibrary();
    sb = window.supabase.createClient(cfg.url, cfg.key, { auth: { persistSession: true, autoRefreshToken: true, storageKey: 'lt-auth' } });
    const { data } = await sb.auth.getSession();
    setSession(data.session);
    sb.auth.onAuthStateChange((_e, s) => setSession(s));
  } catch (e) {
    sync.error = e.message || 'Sync could not start.';
    emit();
    return;
  }
  addEventListener('online', () => syncNow());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncNow(); else pushNow(); });
  setInterval(() => { if (document.visibilityState === 'visible') syncNow(); }, 60000);
}

function schedulePush() {
  clearTimeout(timer);
  timer = setTimeout(() => pushNow(), 1500);
}

function rowFor(store, id) {
  const rec = state[store].get(id);
  if (!rec) return { user_id: userId, store, id, data: null, deleted: true };
  let data = rec;
  if (store === 'settings' && rec.id === 'app') data = { ...rec, value: { ...rec.value, claudeKey: '' } };
  return { user_id: userId, store, id, data, deleted: false };
}

async function pushNow() {
  if (!sb || !userId || !outbox.size || !navigator.onLine) return;
  const entries = [...outbox.entries()];
  for (let i = 0; i < entries.length; i += 100) {
    const chunk = entries.slice(i, i + 100);
    const rows = chunk.map(([k]) => { const [store, ...rest] = k.split('|'); return rowFor(store, rest.join('|')); });
    const { error } = await sb.from(TABLE).upsert(rows, { onConflict: 'user_id,store,id' });
    if (error) throw new Error(error.message);
    // drop only what did not change again while we were uploading
    for (const [k, v] of chunk) if (outbox.get(k) === v) outbox.delete(k);
    persistOutbox();
    emit();
  }
}

async function pullNow() {
  const since = load(lastKey(), '1970-01-01T00:00:00Z');
  let cursor = new Date(new Date(since).getTime() - 2000).toISOString(); // small overlap, applying twice is harmless
  let newest = since;
  let changed = 0;
  for (let page = 0; page < 50; page++) {
    const { data, error } = await sb.from(TABLE).select('store,id,data,deleted,updated_at').gt('updated_at', cursor).order('updated_at', { ascending: true }).limit(500);
    if (error) throw new Error(error.message);
    for (const row of data) {
      if (outbox.has(`${row.store}|${row.id}`)) continue; // a newer local change wins and is pushed next
      const local = state[row.store]?.get(row.id);
      if (row.deleted) { if (local) { await applyRemote(row.store, { id: row.id }, true); changed++; } }
      else if (JSON.stringify(local) !== JSON.stringify(row.store === 'settings' ? { ...row.data, value: { ...row.data.value, claudeKey: local?.value?.claudeKey || '' } } : row.data)) {
        await applyRemote(row.store, row.data, false); changed++;
      }
      if (row.updated_at > newest) newest = row.updated_at;
    }
    if (data.length < 500) break;
    cursor = data[data.length - 1].updated_at;
  }
  save(lastKey(), newest);
  if (changed) remoteListeners.forEach((fn) => { try { fn(changed); } catch { /* ignore */ } });
}

export function syncNow() {
  if (!sb || !userId) return Promise.resolve();
  if (running) return running;
  running = (async () => {
    sync.busy = true; emit();
    try {
      await pushNow();
      await pullNow();
      await pushNow();
      sync.error = '';
      sync.lastSync = new Date().toISOString();
      save(`lt-lastsync-${userId}`, sync.lastSync);
    } catch (e) {
      sync.error = navigator.onLine ? (e.message || 'Sync failed') : 'Offline. Changes are saved and sync later.';
    } finally {
      sync.busy = false; running = null; emit();
    }
  })();
  return running;
}

export async function signIn(email, password) {
  if (!sb) throw new Error('Sync is not set up yet.');
  const { error } = await sb.auth.signInWithPassword({ email, password });
  if (error) throw new Error(error.message);
}

export async function signUp(email, password) {
  if (!sb) throw new Error('Sync is not set up yet.');
  const { data, error } = await sb.auth.signUp({ email, password });
  if (error) throw new Error(error.message);
  if (!data.session) throw new Error('Account created. Confirm the email Supabase sent you, then sign in. (Or turn off "Confirm email" in Supabase.)');
}

export async function signOut() {
  if (!sb) return;
  await pushNow().catch(() => {});
  await sb.auth.signOut();
}
