// Data store. All records live in memory (state) so the UI reads them synchronously.
// Every change is written through right away:
//  - in the installed app: to the artifact's private per-user database (data/users/<you>/…),
//    grouped into a few documents per kind so writes stay small and fast;
//  - locally: to the browser's IndexedDB.
import { platform } from './platform.js';

export const STORES = ['topics', 'concepts', 'snippets', 'cards', 'reviews', 'settings'];

export const state = Object.fromEntries(STORES.map((s) => [s, new Map()]));

const listeners = new Set();
export const status = { mode: 'memory', pending: 0, error: '', readOnly: false };
export function onStatus(fn) { listeners.add(fn); }
function emit() { listeners.forEach((fn) => { try { fn(status); } catch { /* ignore */ } }); }

let backend = null;

// Sync hooks: the sync layer listens to local changes and writes remote changes back in.
const changeHooks = new Set();
export function onLocalChange(fn) { changeHooks.add(fn); }
function notify(store, recs, deleted) { if (recs.length) changeHooks.forEach((fn) => { try { fn(store, recs, deleted); } catch (e) { console.error(e); } }); }

/** Apply a record that came from another device. Does not trigger a sync of its own. */
export async function applyRemote(store, rec, deleted) {
  if (!state[store]) return;
  if (deleted) {
    const old = state[store].get(rec.id);
    if (!old) return;
    state[store].delete(rec.id);
    await backend?.del(store, [old]);
    return;
  }
  let r = rec;
  // API keys never leave this device
  if (store === 'settings' && rec.id === 'app') r = keepSecrets(rec, state.settings.get('app'));
  state[store].set(r.id, r);
  await backend?.put(store, [r]);
}

// ---------------------------------------------------------------- IndexedDB backend
function idbBackend() {
  let db;
  const open = () => new Promise((resolve, reject) => {
    const req = indexedDB.open('learning-tool', 1);
    req.onupgradeneeded = () => { for (const s of STORES) if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s, { keyPath: 'id' }); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const tx = (store, mode, fn) => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const r = fn(t.objectStore(store));
    t.oncomplete = () => resolve(r && r.result);
    t.onerror = () => reject(t.error);
  });
  return {
    mode: 'browser',
    async load() {
      db = await open();
      for (const s of STORES) for (const row of (await tx(s, 'readonly', (st) => st.getAll())) || []) state[s].set(row.id, row);
    },
    async put(store, list) { await tx(store, 'readwrite', (s) => list.forEach((o) => s.put(o))); },
    async del(store, list) { await tx(store, 'readwrite', (s) => list.forEach((o) => s.delete(o.id))); },
    async wipe() { for (const s of STORES) await tx(s, 'readwrite', (st) => st.clear()); },
    async flush() {},
  };
}

// ---------------------------------------------------------------- artifact database backend
const SHARDS = { topics: 1, concepts: 16, cards: 64, settings: 1 };
function hash(s) { let h = 7; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return Math.abs(h); }
function shardKey(store, rec) {
  if (store === 'snippets') return `s_${rec.id}`;                         // one document per piece of material
  if (store === 'reviews') return `d_${String(rec.at || '').slice(0, 10)}`; // one document per study day
  return `k${hash(rec.id) % (SHARDS[store] || 8)}`;
}

function dbBackend(db, uid) {
  const root = db.doc(`data/users/${uid}/lt`);
  const dirty = new Set();
  const chains = new Map();
  let timer = null;

  const writeShard = async (store, key) => {
    const records = {};
    for (const r of state[store].values()) if (shardKey(store, r) === key) records[r.id] = r;
    const ref = root.collection(store).doc(key);
    const n = Object.keys(records).length;
    const body = { records, updatedAt: new Date().toISOString() };
    if (n && JSON.stringify(body).length > 250000) throw new Error(`A ${store} group is too large to save (${key}). Remove some material or images.`);
    let attempt = 0;
    for (;;) {
      try { if (n) await ref.set(body); else await ref.delete(); return; }
      catch (e) {
        if (e?.code === 'unavailable' && attempt++ < 2) { await new Promise((r) => setTimeout(r, 600 + Math.random() * 900)); continue; }
        throw e;
      }
    }
  };

  const flush = async () => {
    clearTimeout(timer); timer = null;
    if (status.readOnly) return;
    const keys = [...dirty]; dirty.clear();
    await Promise.all(keys.map((k) => {
      const [store, key] = k.split('|');
      const prev = chains.get(k) || Promise.resolve();
      const next = prev.then(() => writeShard(store, key)).then(
        () => { status.pending = Math.max(0, status.pending - 1); if (!status.pending) status.error = ''; emit(); },
        (e) => { status.pending = Math.max(0, status.pending - 1); status.error = e?.code === 'quota_exceeded' ? 'Storage is full. Delete material or old topics.' : (e?.message || 'Could not save'); dirty.add(k); emit(); },
      );
      chains.set(k, next);
      return next;
    }));
  };

  const mark = (store, recs) => {
    for (const r of recs) {
      const k = `${store}|${shardKey(store, r)}`;
      if (!dirty.has(k)) { dirty.add(k); status.pending++; }
    }
    emit();
    clearTimeout(timer);
    timer = setTimeout(flush, 400);
  };

  addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
  addEventListener('pagehide', () => flush());

  return {
    mode: 'cloud',
    async load() {
      const loadOne = async (s) => {
        const snap = await root.collection(s).get();
        for (const d of snap.docs) for (const r of Object.values(d.data()?.records || {})) state[s].set(r.id, r);
      };
      const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('Your data could not be reached yet.')), 15000));
      await Promise.race([Promise.all(STORES.map(loadOne)), timeout]);
    },
    async put(store, list) { mark(store, list); },
    async del(store, list) { mark(store, list); },
    async wipe() {
      for (const s of STORES) {
        const snap = await root.collection(s).get();
        for (const d of snap.docs) await root.collection(s).doc(d.id).delete();
      }
    },
    flush,
  };
}

// ---------------------------------------------------------------- public API
export async function init() {
  if (platform.db && platform.uid) {
    backend = dbBackend(platform.db, platform.uid);
    try { await backend.load(); }
    catch (e) {
      // never overwrite data we could not read
      status.readOnly = true;
      status.error = `${e.message} Changes are not saved. Reload the app in a moment.`;
    }
  } else {
    backend = idbBackend();
    try { await backend.load(); } catch { backend = null; status.error = 'This browser does not allow storage. Changes are lost when you close the app.'; }
  }
  status.mode = backend ? backend.mode : 'memory';
  emit();
}

export const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2));

export async function put(store, obj) {
  state[store].set(obj.id, obj);
  await backend?.put(store, [obj]);
  notify(store, [obj], false);
  return obj;
}

export async function putMany(store, list) {
  if (!list.length) return;
  for (const obj of list) state[store].set(obj.id, obj);
  await backend?.put(store, list);
  notify(store, list, false);
}

export async function del(store, id) {
  const rec = state[store].get(id);
  if (!rec) return;
  state[store].delete(id);
  await backend?.del(store, [rec]);
  notify(store, [rec], true);
}

export async function delMany(store, ids) {
  const recs = ids.map((id) => state[store].get(id)).filter(Boolean);
  if (!recs.length) return;
  recs.forEach((r) => state[store].delete(r.id));
  await backend?.del(store, recs);
  notify(store, recs, true);
}

export const flush = () => backend?.flush();
export const all = (store) => [...state[store].values()];
export const get = (store, id) => state[store].get(id);

// ---- settings ----
// API keys stay on the device: never synced, never in a backup.
export const SECRET_KEYS = ['claudeKey', 'geminiKey', 'oaiKey'];

// Older versions kept one Gemini key and one OpenAI-compatible key. They become the first entries of the chain.
export function legacyChain(v = {}) {
  const out = [];
  if (v.geminiKey) out.push({ id: 'gemini', preset: 'gemini', key: v.geminiKey, base: '', model: v.geminiModel || 'gemini-flash-latest', on: true });
  if (v.oaiKey) out.push({ id: 'oai', preset: v.oaiPreset || 'groq', key: v.oaiKey, base: v.oaiBase || '', model: v.oaiModel || '', on: true });
  return v.provider === 'oai' ? out.reverse() : out;
}
const chainOf = (v) => (Array.isArray(v?.chain) ? v.chain : legacyChain(v || {}));

export const stripSecrets = (rec) => ({
  ...rec,
  value: {
    ...rec.value,
    ...Object.fromEntries(SECRET_KEYS.map((k) => [k, ''])),
    ...(Array.isArray(rec.value?.chain) ? { chain: rec.value.chain.map((e) => ({ ...e, key: '' })) } : {}),
  },
});
export const keepSecrets = (rec, local) => {
  const localChain = chainOf(local?.value);
  return {
    ...rec,
    value: {
      ...rec.value,
      ...Object.fromEntries(SECRET_KEYS.map((k) => [k, local?.value?.[k] || ''])),
      ...(Array.isArray(rec.value?.chain) ? { chain: rec.value.chain.map((e) => ({ ...e, key: localChain.find((l) => l.id === e.id)?.key || '' })) } : {}),
    },
  };
};

export const DEFAULT_SETTINGS = {
  provider: '',               // 'builtin' (Claude in the app) | 'claude' | 'free' (chain of free AIs) | 'ollama' | 'none'
  chain: null,                // free AIs in the order they are tried: [{ id, preset, key, base, model, on }]. null = not set yet
  claudeKey: '',
  geminiKey: '',
  geminiModel: 'gemini-flash-latest',
  oaiPreset: 'groq',
  oaiBase: 'https://api.groq.com/openai/v1',
  oaiKey: '',
  oaiModel: 'openai/gpt-oss-120b',
  claudeModel: 'claude-sonnet-5-5',
  ollamaModel: 'llama3.1',
  look: 'classic',            // 'classic' | 'soft' | 'night'
  theme: 'auto',              // 'auto' | 'light' | 'dark'
  dailyMaxMinutes: 60,
  newPerDay: 20,              // new flashcards and questions together; reviews have no limit
  targetRetention: 0.9,
  masteryThreshold: 0.9,
  secondsNew: 40,
  secondsReview: 12,
};

export function settings() {
  const row = state.settings.get('app');
  const s = { ...DEFAULT_SETTINGS, ...(row ? row.value : {}) };
  s.chain = chainOf(s).map((e) => ({ on: true, base: '', model: '', ...e }));
  if (s.provider === 'gemini' || s.provider === 'oai') s.provider = 'free'; // older versions
  // pick a provider that works where the app runs
  if (platform.env === 'artifact') {
    if (!['builtin', 'none'].includes(s.provider)) s.provider = platform.sample ? 'builtin' : 'none';
    s.claudeKey = '';
  } else if (platform.env === 'web') {
    if (!['claude', 'free', 'none'].includes(s.provider)) s.provider = s.claudeKey ? 'claude' : s.chain.length ? 'free' : 'none';
  } else if (!['claude', 'free', 'ollama', 'none'].includes(s.provider)) s.provider = 'none';
  return s;
}

export async function saveSettings(patch) {
  const value = { ...settings(), ...patch };
  await put('settings', { id: 'app', value });
  return value;
}

// ---- export / import ----
export function exportAll() {
  const out = { app: 'learning-tool', version: 1, exportedAt: new Date().toISOString() };
  for (const s of STORES) out[s] = all(s);
  out.settings = out.settings.map((r) => (r.id === 'app' ? stripSecrets(r) : r));
  return out;
}

export async function importAll(data) {
  if (!data || data.app !== 'learning-tool') throw new Error('This file is not a backup from this app.');
  const before = settings();
  const keep = Object.fromEntries(SECRET_KEYS.map((k) => [k, before[k]]));
  await wipe();
  for (const s of STORES) if (Array.isArray(data[s]) && data[s].length) await putMany(s, data[s]);
  // keys stay on this device: put them back into whatever chain the backup brought (or keep the current chain)
  const after = settings();
  const base = after.chain.length ? after.chain : before.chain;
  const chain = base.map((e) => ({ ...e, key: before.chain.find((b) => b.id === e.id)?.key || e.key || '' }));
  if (Object.values(keep).some(Boolean) || chain.some((e) => e.key)) await saveSettings({ ...keep, chain });
  await flush();
}

export async function wipe() {
  STORES.forEach((s) => notify(s, all(s), true));
  STORES.forEach((s) => state[s].clear());
  await backend?.wipe();
}
