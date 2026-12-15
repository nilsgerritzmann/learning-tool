// AI layer. One interface, several adapters: a chain of free AIs (Gemini, Groq, ...), the Claude API, a local Ollama model, and Claude inside the installed app.
// Everything AI-generated is returned to the caller as a draft; nothing is saved here.
import { settings } from './store.js';
import { platform, toBlob, blobToDataUrl } from './platform.js';
import { profileBlock, normalizeQuestions, cleanProfile } from './exam.js';
import { checkCards, checkQuestions, keepGood, problemList } from './quality.js';
import { pageIndex, readTree, checkTree } from './tree.js';

/** kind: 'limit' | 'busy' | 'auth' | 'skip' | 'other'. skip: this AI cannot take this request (too long, has pictures), another one can. The chain uses it to decide how long to leave an AI alone. */
export class AIError extends Error {
  // wait: seconds the service asked us to wait (from a 429 answer), when it said so
  constructor(message, kind = 'other', wait = null) { super(message); this.kind = kind; this.wait = wait; }
}

// ---------- the free AIs ----------
// One entry of the chain has { id, preset, key, base, model, on }. Gemini has its own request format,
// everything else speaks the OpenAI format.
export const PRESETS = {
  gemini: { label: 'Gemini', kind: 'gemini', base: '', model: 'gemini-flash-latest', keyUrl: 'https://aistudio.google.com/apikey', blurb: 'Best all-rounder. Reads screenshots and links. Free daily limit.', note: 'Reads screenshots and links.' },
  groq: { label: 'Groq', kind: 'oai', base: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-120b', keyUrl: 'https://console.groq.com/keys', blurb: 'Very fast. Text only. Free daily limit.', note: 'Text only.' },
  openrouter: { label: 'OpenRouter', kind: 'oai', base: 'https://openrouter.ai/api/v1', model: 'openrouter/free', keyUrl: 'https://openrouter.ai/settings/keys', blurb: 'Many free models behind one key. Text only, small daily limit.', note: 'Text only.' },
  mistral: { label: 'Mistral', kind: 'oai', base: 'https://api.mistral.ai/v1', model: 'mistral-medium-latest', keyUrl: 'https://console.mistral.ai/api-keys', blurb: 'Large free limits on the Experiment plan. Text only here. Your requests may be used for training.', note: 'Text only here. Free Experiment plan, requests may be used for training.' },
  cerebras: { label: 'Cerebras', kind: 'oai', base: 'https://api.cerebras.ai/v1', model: 'gpt-oss-120b', keyUrl: 'https://cloud.cerebras.ai', blurb: 'Very fast. Free trial credit with low limits.', note: 'Free trial credit with low limits. Not every service allows calls from a web app, so test it.' },
  custom: { label: 'Other', kind: 'oai', base: '', model: '', keyUrl: '', blurb: 'Any service with an OpenAI-compatible address, free or paid.', note: 'Any service with an OpenAI-compatible address.' },
};
export const presetOf = (e) => PRESETS[e?.preset] || PRESETS.custom;
const labelOf = (e) => presetOf(e).label;
const usable = (e) => !!(e && e.on !== false && e.key && (presetOf(e).kind === 'gemini' || (e.base && e.model)));

// What keys of each service look like, to explain a rejected key
const KEY_SHAPES = { groq: ['gsk_', 'console.groq.com/keys'], openrouter: ['sk-or-', 'openrouter.ai/settings/keys'], gemini: ['AIza', 'aistudio.google.com/apikey'], cerebras: ['csk-', 'cloud.cerebras.ai'] };
function keyHelp(preset, key, label) {
  const [prefix, where] = KEY_SHAPES[preset] || [];
  const k = String(key || '').trim();
  let hint = '';
  if (prefix && k && !k.startsWith(prefix)) {
    const other = Object.entries(KEY_SHAPES).find(([, [p]]) => k.startsWith(p));
    hint = other ? ` The key you entered looks like a ${PRESETS[other[0]].label} key.` : ` ${label} keys start with "${prefix}".`;
  }
  return `${label} did not accept the key.${hint} Copy it again from ${where || 'the service'} and paste it in Settings.`;
}

/** True when the AI in use can read pictures: Claude, or a Gemini in the free list that is not resting. */
export function canSeeImages() {
  const s = settings();
  if (s.provider === 'claude' || s.provider === 'builtin') return true;
  if (s.provider !== 'free') return false;
  const t = Date.now();
  return activeChain().some((e) => presetOf(e).kind === 'gemini' && !(resting.get(e.id) > t));
}

/** Free AIs that are switched on and filled in, in the order they are tried. */
export const activeChain = () => settings().chain.filter(usable);

export function aiReady() {
  const s = settings();
  if (s.provider === 'builtin') return !!platform.sample;
  if (s.provider === 'claude') return !!s.claudeKey;
  if (s.provider === 'free') return activeChain().length > 0;
  return s.provider === 'ollama';
}

export function providerLabel() {
  const s = settings();
  if (s.provider === 'builtin') return 'Claude (your account)';
  if (s.provider === 'claude') return `Claude (${s.claudeModel})`;
  if (s.provider === 'free') { const names = activeChain().map(labelOf); return names.length ? `Free AIs (${names.join(', ')})` : 'Free AIs'; }
  if (s.provider === 'ollama') return `Ollama (${s.ollamaModel})`;
  return 'no AI';
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LIMIT_MSG = (name) => `The free limit of ${name} is used up for now. Wait a minute and try again. If the daily limit is reached, it resets tomorrow.`;
const NOT_REACHED = (name) => `Could not reach ${name}. Check your internet connection and the address in Settings. Some services do not allow calls from a web app.`;

/** Seconds to wait from a 429 answer, or null. */
function retryAfter(res, body) {
  const h = Number(res.headers.get('retry-after'));
  if (Number.isFinite(h) && h > 0) return h;
  const d = (body?.error?.details || []).find((x) => String(x['@type'] || '').includes('RetryInfo'))?.retryDelay;
  const n = parseFloat(d);
  return Number.isFinite(n) ? n : null;
}

// Google Gemini (free key from aistudio.google.com)
export const GEMINI_FALLBACK = 'gemini-flash-lite-latest';
export const BUSY_WAITS = [1500, 4000]; // ms to wait before each retry when the model is overloaded

// args: { system, parts, maxTokens, json, tools, whole, patient }
// patient: false when another AI is waiting in the chain, so there is no point in waiting here
async function callGemini(e, args, attempt = 0, model = null) {
  const { system, parts, maxTokens, json, tools, whole, patient = true } = args;
  const chosen = e.model || 'gemini-flash-latest';
  model = model || chosen;
  const user = parts.map((p) => {
    if (p.type === 'image') {
      const [head, data] = p.dataUrl.split(',');
      return { inline_data: { mime_type: head.match(/data:(.*?);/)?.[1] || 'image/png', data } };
    }
    return { text: p.text };
  });
  const generationConfig = { maxOutputTokens: Math.min(32000, maxTokens + 8000), temperature: json ? 0.4 : 0.6 };
  if (json) generationConfig.responseMimeType = 'application/json';
  let res;
  try {
    res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': e.key },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: user }], generationConfig, ...(tools ? { tools } : {}) }),
    });
  } catch { throw new AIError(NOT_REACHED('Gemini'), 'busy'); }
  const body = await res.json().catch(() => ({}));
  if (res.status === 429) {
    const wait = retryAfter(res, body);
    if (patient && !attempt && wait != null && wait <= 30) { await sleep(wait * 1000 + 500); return callGemini(e, args, 1, model); }
    if (model !== GEMINI_FALLBACK) {
      // the lighter model has its own free limit
      try { return await callGemini(e, args, 0, GEMINI_FALLBACK); }
      catch (err) { if (err instanceof AIError && err.kind === 'limit' && wait != null) err.wait = Math.min(err.wait ?? wait, wait); throw err; }
    }
    throw new AIError(LIMIT_MSG('Gemini'), 'limit', wait);
  }
  if (res.status === 503 || res.status === 500 || res.status === 529) {
    // overloaded: wait and retry, then switch to the lighter model once
    if (patient && attempt < BUSY_WAITS.length) { await sleep(BUSY_WAITS[attempt]); return callGemini(e, args, attempt + 1, model); }
    if (model !== GEMINI_FALLBACK) return callGemini(e, args, 0, GEMINI_FALLBACK);
    throw new AIError('Gemini is overloaded right now. This usually passes within a few minutes. Try again soon.', 'busy');
  }
  if (res.status === 401 || res.status === 403 || (res.status === 400 && /api.?key/i.test(body?.error?.message || ''))) throw new AIError(keyHelp('gemini', e.key, 'Gemini'), 'auth');
  if (res.status === 404) throw new AIError(`Gemini does not know the model "${model}". Use gemini-flash-latest in Settings.`, 'other');
  if (!res.ok) throw new AIError(`Gemini error ${res.status}: ${body?.error?.message || res.statusText}`, 'other');
  const cand = body.candidates?.[0];
  const text = (cand?.content?.parts || []).filter((p) => p.text && !p.thought).map((p) => p.text).join('');
  if (!text) {
    if (body.promptFeedback?.blockReason || cand?.finishReason === 'SAFETY') throw new AIError('Gemini declined this request. Change the material and try again.', 'other');
    if (cand?.finishReason === 'MAX_TOKENS') throw new AIError('Gemini ran out of room for the answer. Try again with less material.', 'other');
    throw new AIError('Gemini gave no answer. Try again.', 'busy');
  }
  return whole ? { text, body } : text;
}

// Any OpenAI-compatible API: Groq, OpenRouter, Cerebras and others
async function callOai(e, { system, parts, maxTokens, json, patient = true, cap = 0 }, attempt = 0) {
  const name = labelOf(e);
  const hasImages = parts.some((p) => p.type === 'image');
  const content = hasImages
    ? parts.map((p) => (p.type === 'image' ? { type: 'image_url', image_url: { url: p.dataUrl } } : { type: 'text', text: p.text }))
    : parts.map((p) => p.text).join('\n\n');
  const payload = { model: e.model, max_tokens: cap || maxTokens + 4000, temperature: json ? 0.4 : 0.6, messages: [{ role: 'system', content: system }, { role: 'user', content }] };
  if (json) payload.response_format = { type: 'json_object' };
  const again = (over, n) => callOai(e, { system, parts, maxTokens, json, patient, cap, ...over }, n);
  let res;
  try {
    res = await fetch(`${e.base.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${e.key}` },
      body: JSON.stringify(payload),
    });
  } catch { throw new AIError(NOT_REACHED(name), 'busy'); }
  const body = await res.json().catch(() => ({}));
  const msg = body?.error?.message || res.statusText;
  // Free tiers count the answer room (max_tokens) against the tokens per minute. A long prompt can ask for more than
  // the minute allows ("Limit 8000, Requested 21000"): ask once more with less room, if what is left is still enough.
  const tpm = (res.status === 413 || res.status === 429) && /tokens per minute|TPM|too large/i.test(msg) ? msg.match(/Limit\s*:?\s*(\d+)[^\d]+Requested\s*:?\s*(\d+)/i) : null;
  if (tpm && !cap) {
    const limit = Number(tpm[1]), asked = Number(tpm[2]);
    const room = limit - (asked - payload.max_tokens) - 300;
    if (room >= Math.min(3000, maxTokens)) return again({ cap: room }, attempt);
    throw new AIError(`${name}: this request is too long for its free per-minute limit. The next AI in the list takes it.`, 'skip');
  }
  if (res.status === 429) {
    // Mistral's free plan allows one request a second and says no more: a short wait is enough
    const wait = retryAfter(res, body) ?? (e.preset === 'mistral' && !/month|monthly/i.test(msg) ? 2 : null);
    if (!attempt && wait != null && wait <= 30 && (patient || wait <= 3)) { await sleep(wait * 1000 + 500); return again({}, 1); }
    throw new AIError(LIMIT_MSG(name), 'limit', wait);
  }
  if (res.status === 413) throw new AIError(`${name}: this request is too long for it. The next AI in the list takes it.`, 'skip');
  if ((res.status === 503 || res.status === 502 || res.status === 500) && patient && attempt < 2) { await sleep(BUSY_WAITS[attempt] || 4000); return again({}, attempt + 1); }
  if (res.status === 503 || res.status === 502 || res.status === 500) throw new AIError(`${name} is overloaded right now. Try again in a few minutes.`, 'busy');
  if (res.status === 400 && !attempt && (json || hasImages)) {
    // some models refuse JSON mode or images: try once more as plain text
    if (hasImages && /image|vision|multimodal|content/i.test(msg)) throw new AIError(`${name} (${e.model}) cannot read screenshots. Paste the text instead, or use Gemini for screenshots.`, 'skip');
    return again({ json: false }, 1);
  }
  if (res.status === 401 || res.status === 403) throw new AIError(keyHelp(e.preset, e.key, name), 'auth');
  if (res.status === 402) throw new AIError(e.preset === 'mistral' ? 'Mistral wants a plan for this key. Turn on the free Experiment plan in the Mistral console (Subscription), then make a new key.' : `${name} asks for payment (402): no free use left for this key or model.`, 'auth');
  if (!res.ok) throw new AIError(`${name} error ${res.status}: ${msg}`, 'other');
  const text = body.choices?.[0]?.message?.content || '';
  if (!text) throw new AIError(`${name} gave no answer. Try again.`, 'busy');
  return text;
}

const callEntry = (e, args) => (presetOf(e).kind === 'gemini' ? callGemini(e, args) : callOai(e, args));

// ---------- the chain ----------
// The AIs are tried in the order of the list. An AI that just ran into its limit or was rejected is skipped for a while,
// so the next request does not wait for it again.
const resting = new Map(); // entry id -> time until which it is skipped
/** What the last request to each AI showed: id -> { state: 'ok' | 'limit' | 'busy' | 'auth' | 'error', msg } */
export const health = new Map();
const STATE_OF = { limit: 'limit', busy: 'busy', auth: 'auth' };
const setHealth = (e, err) => health.set(e.id, err && err.kind !== 'skip' ? { state: STATE_OF[err.kind] || 'error', msg: err.message } : { state: 'ok', msg: '' });
const REST_MS = { limit: 10 * 60 * 1000, auth: 10 * 60 * 1000, busy: 60 * 1000 };
const SHORT_WAIT_MS = 65 * 1000; // a per-minute limit: wait for it instead of giving up
/** How long to leave an AI alone after this error: as long as the service asked, else the fixed time. */
export function restMs(err) {
  if (err.kind === 'limit' && Number.isFinite(err.wait) && err.wait > 0) return err.wait * 1000 + 500;
  return REST_MS[err.kind] || 0;
}
export const lastAnswer = { label: '', fellBack: false };
export const forgetRests = () => resting.clear();
/** AIs of the chain that are being left alone right now: [{ id, label, until, why }] */
export function restingList() {
  const t = Date.now();
  return activeChain().filter((e) => resting.get(e.id) > t).map((e) => ({ id: e.id, label: labelOf(e), until: resting.get(e.id), why: health.get(e.id)?.state || '' }));
}

async function runChain(args, waited = false) {
  const all = activeChain();
  if (!all.length) throw new AIError('Add at least one free AI and its key in Settings first.');
  const now = Date.now();
  let order = all.filter((e) => !(resting.get(e.id) > now));
  if (!order.length) order = all; // all are resting: try them anyway
  if (args.parts.some((p) => p.type === 'image')) {
    // screenshots go to the AIs that can read them first
    // screenshots only go to the AIs that can read them; the others would just say no
    const sees = order.filter((e) => presetOf(e).kind === 'gemini');
    if (sees.length) order = sees;
    else {
      const any = all.filter((e) => presetOf(e).kind === 'gemini');
      if (any.length) order = any; // the one that can read them is resting: try it anyway
    }
  }
  const failures = [];
  for (let i = 0; i < order.length; i++) {
    const e = order[i];
    try {
      const text = await callEntry(e, { ...args, patient: waited || i === order.length - 1 });
      lastAnswer.label = labelOf(e); lastAnswer.fellBack = failures.length > 0;
      setHealth(e);
      return text;
    } catch (err) {
      if (!(err instanceof AIError)) throw err;
      const ms = restMs(err);
      if (ms) resting.set(e.id, Date.now() + ms);
      setHealth(e, err);
      failures.push({ e, err });
    }
  }
  // An AI that is only held back by a per-minute limit is free again soon: wait for it once instead of stopping.
  if (!waited) {
    const t = Date.now();
    const soon = all.map((e) => ({ e, until: resting.get(e.id) || 0 })).filter((x) => x.until > t && x.until - t <= SHORT_WAIT_MS).sort((a, b) => a.until - b.until)[0];
    if (soon) {
      await sleep(soon.until - t);
      resting.delete(soon.e.id);
      return runChain(args, true);
    }
  }
  // AIs that were skipped because they are still resting belong in the message too
  const skipped = all.filter((e) => !order.includes(e) && !failures.some((f) => f.e === e))
    .map((e) => ({ e, err: new AIError(health.get(e.id)?.msg || LIMIT_MSG(labelOf(e)), health.get(e.id)?.state === 'busy' ? 'busy' : health.get(e.id)?.state === 'auth' ? 'auth' : 'limit') }));
  const shown = [...failures, ...skipped];
  if (shown.length === 1) throw shown[0].err;
  // "cannot take this request" (skip) only says why that one stepped aside; the others decide whether to wait or stop
  const deciding = shown.some((f) => f.err.kind !== 'skip') ? shown.filter((f) => f.err.kind !== 'skip') : shown;
  const kinds = new Set(deciding.map((f) => f.err.kind));
  const lead = kinds.size === 1 && kinds.has('limit') ? 'All your free AIs have reached their limit for now. They reset over time, usually within a day.' : 'None of your free AIs could answer.';
  throw new AIError(`${lead} ${shown.map((f) => (f.err.message.startsWith(`${labelOf(f.e)}`) ? f.err.message : `${labelOf(f.e)}: ${f.err.message}`)).join(' ')}`, kinds.size === 1 ? [...kinds][0] : 'other');
}

/** Tries every switched-on AI on its own, for the Test connection button. */
export async function testChain() {
  const out = [];
  for (const e of activeChain()) {
    try { const t = await callEntry(e, { system: 'Reply with exactly: OK', parts: [{ type: 'text', text: 'Say OK.' }], maxTokens: 10, json: false }); setHealth(e); out.push({ id: e.id, label: labelOf(e), ok: true, text: String(t).trim().slice(0, 40) }); }
    catch (err) { setHealth(e, err instanceof AIError ? err : new AIError(err.message)); out.push({ id: e.id, label: labelOf(e), ok: false, error: err.message }); }
  }
  return out;
}

// ---------- reading a web page ----------
function pageDoc(url, title, text) { return { title: title || '', text: String(text || '') }; }

/** Which service can load links for the web app: 'gemini' | 'claude' | null. */
export function pageReader() {
  const s = settings();
  const g = s.provider === 'free' ? activeChain().find((e) => presetOf(e).kind === 'gemini') : null;
  if (s.provider === 'claude' && s.claudeKey) return 'claude';
  if (g) return 'gemini';
  return s.claudeKey ? 'claude' : null;
}

export async function fetchPageVia(url) {
  const r = pageReader();
  if (r === 'gemini') return fetchPageViaGemini(url);
  if (r === 'claude') return fetchPageViaClaude(url);
  throw new AIError('Loading pages needs a Gemini key or a Claude API key. Add one in Settings, or paste the text instead.');
}

/** Load a web page with Gemini's URL context tool. Returns { title, text }. */
export async function fetchPageViaGemini(url) {
  const e = activeChain().find((x) => presetOf(x).kind === 'gemini');
  if (!e) throw new AIError('Add a Gemini key in Settings first.');
  const { text, body } = await callGemini(e, {
    system: 'You copy web pages. Use the URL context tool to read the page. Answer with the page title on the first line, then a blank line, then the main text of the page (the article or lesson itself, without menus, cookie notes, ads or links to other pages). Copy the text as it is. Do not summarize. Do not add comments. If the page cannot be read, answer only with: PAGE_NOT_READABLE',
    parts: [{ type: 'text', text: `Read this page: ${url}` }],
    maxTokens: 24000, json: false, tools: [{ url_context: {} }], whole: true,
  });
  const status = (body.candidates?.[0]?.url_context_metadata?.url_metadata || []).map((m) => String(m.url_retrieval_status || '')).join(' ');
  if (/PAGE_NOT_READABLE/.test(text) || /ERROR|UNSAFE/.test(status) || text.trim().length < 120) throw new AIError('The page could not be loaded. It may need a login or block readers. Copy the text in instead.');
  const [first, ...rest] = text.trim().split('\n');
  const long = first.length > 160 || !rest.length;
  return pageDoc(url, long ? '' : first.replace(/^title:\s*/i, '').trim(), long ? text.trim() : rest.join('\n').trim());
}

/** Load a web page through Claude's web fetch tool (web app). Returns { title, text }. */
export async function fetchPageViaClaude(url) {
  const s = settings();
  if (!s.claudeKey) throw new AIError('Add your Claude API key in Settings first.');
  let res;
  try {
    res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': s.claudeKey,
        'anthropic-version': '2023-06-01',
        'anthropic-beta': 'web-fetch-2025-09-10',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model: s.claudeModel, max_tokens: 64,
        tools: [{ type: 'web_fetch_20250910', name: 'web_fetch', max_uses: 1 }],
        messages: [{ role: 'user', content: `Fetch this page with the web_fetch tool, then reply only "done": ${url}` }],
      }),
    });
  } catch { throw new AIError('Could not reach the Claude API. Check your internet connection.'); }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new AIError(`Claude API error ${res.status}: ${body?.error?.message || res.statusText}`);
  const result = (body.content || []).find((b) => b.type === 'web_fetch_tool_result');
  const c = result?.content;
  if (!c) throw new AIError('The page could not be loaded.');
  if (c.type === 'web_fetch_tool_error') throw new AIError(c.error_code === 'url_not_accessible' ? 'The page is not accessible (it may need a login).' : `The page could not be loaded (${c.error_code}).`);
  const doc = c.content || {};
  const src = doc.source || {};
  if (src.type === 'base64') throw new AIError('This link is a file, not a web page. Copy the text in instead.');
  return { title: doc.title || '', text: String(src.data || '') };
}

// parts: [{type:'text', text}, {type:'image', dataUrl}]
async function callClaude({ system, parts, maxTokens }) {
  const s = settings();
  const content = parts.map((p) => {
    if (p.type === 'image') {
      const [head, data] = p.dataUrl.split(',');
      const media = head.match(/data:(.*?);/)?.[1] || 'image/png';
      return { type: 'image', source: { type: 'base64', media_type: media, data } };
    }
    return { type: 'text', text: p.text };
  });
  let res;
  try {
    res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': s.claudeKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({ model: s.claudeModel, max_tokens: maxTokens, system, messages: [{ role: 'user', content }] }),
    });
  } catch (e) {
    throw new AIError('Could not reach the Claude API. Check your internet connection.');
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new AIError(`Claude API error ${res.status}: ${body?.error?.message || res.statusText}`);
  return (body.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
}

async function callOllama({ system, parts, json }) {
  const s = settings();
  const text = parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n\n');
  const images = parts.filter((p) => p.type === 'image').map((p) => p.dataUrl.split(',')[1]);
  const msg = { role: 'user', content: text };
  if (images.length) msg.images = images;
  let res;
  try {
    res = await fetch('/api/ollama/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: s.ollamaModel, stream: false, ...(json ? { format: 'json' } : {}), messages: [{ role: 'system', content: system }, msg] }),
    });
  } catch (e) {
    throw new AIError('Could not reach the local helper. Is server.py running?');
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new AIError(body.error || `Ollama error ${res.status}`);
  return body?.message?.content || '';
}

const SAMPLE_HELP = {
  not_granted: 'Claude is not allowed for this app. Allow it when Claude asks, or reopen the app.',
  sampling_disabled: 'Claude is not available for your account here.',
  rate_limited: 'Claude is busy or you reached a usage limit. Try again in a little while.',
  session_expired: 'Sign in to Claude again, then retry.',
  prompt_too_large: 'Too much material for one request. Remove some material and try again.',
  image_rejected: 'One of the images could not be used. Remove it and try again.',
  refused: 'Claude declined this request. Change the material and try again.',
  empty_completion: 'Claude gave no answer. Try again with less material.',
};

// Claude through the person's own account (the installed app). No key needed.
async function callBuiltin({ system, parts, tier }) {
  const text = [system, ...parts.filter((p) => p.type === 'text').map((p) => p.text)].join('\n\n');
  const opts = { cache: false, modelTier: tier || 'default' };
  const imgs = parts.filter((p) => p.type === 'image');
  if (imgs.length && platform.imagesOk) opts.images = await Promise.all(imgs.slice(0, platform.maxImages || 5).map((p) => toBlob(p.dataUrl)));
  try {
    const r = await platform.sample(text, opts);
    return r.text;
  } catch (e) {
    throw new AIError(SAMPLE_HELP[e?.code] || e?.message || 'Claude could not answer. Try again.');
  }
}

async function asDataUrls(parts) {
  return Promise.all(parts.map(async (p) => (p.type === 'image' && !p.dataUrl.startsWith('data:') ? { ...p, dataUrl: await blobToDataUrl(await toBlob(p.dataUrl)) } : p)));
}

export async function complete({ system, parts, maxTokens = 4000, json = false, tier = 'default' }) {
  const s = settings();
  if (s.provider === 'builtin') {
    if (!platform.sample) throw new AIError('Claude is not available here.');
    return callBuiltin({ system, parts, tier });
  }
  parts = await asDataUrls(parts);
  if (s.provider === 'claude') {
    if (!s.claudeKey) throw new AIError('Add your Claude API key in Settings first.');
    return callClaude({ system, parts, maxTokens });
  }
  if (s.provider === 'free') return runChain({ system, parts, maxTokens, json });
  if (s.provider === 'ollama') return callOllama({ system, parts, json });
  throw new AIError('No AI provider is set up. Choose one in Settings.');
}


export function parseJson(text) {
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try { return JSON.parse(t); } catch { /* fall through */ }
  const start = t.search(/[[{]/);
  if (start >= 0) {
    const open = t[start], close = open === '[' ? ']' : '}';
    const end = t.lastIndexOf(close);
    if (end > start) {
      try { return JSON.parse(t.slice(start, end + 1)); } catch { /* ignore */ }
    }
  }
  throw new AIError('The AI answer could not be read as JSON. Try again.');
}

// ---------- tasks ----------

/**
 * Ask for JSON, read it, check the items, and if the check finds problems send them back once for a fix.
 * A request is only spent on the fix when something is wrong, so free limits last.
 * read(data) -> items, check(items) -> problems (see quality.js). Returns the items without hard problems.
 */
async function jsonTask({ system, parts, maxTokens, tier = 'default', read, check }) {
  const ask = async (extra) => {
    const all = extra ? [...parts, { type: 'text', text: extra }] : parts;
    const raw = await complete({ system, parts: all, maxTokens, json: true, tier });
    try { return parseJson(raw); }
    catch {
      const again = await complete({ system, parts: [...all, { type: 'text', text: `Your answer could not be read as JSON. Answer again with valid JSON only, in the format asked for, and nothing else.` }], maxTokens, json: true, tier });
      return parseJson(again);
    }
  };
  const first = read(await ask());
  const problems = check(first);
  if (!problems.length) return first;
  let best = keepGood(first, problems);
  try {
    const fixed = read(await ask(`--- Your draft ---\n${JSON.stringify({ items: first }, null, 1).slice(0, 20000)}\n\n--- Problems found in the draft ---\n${problemList(problems)}\n\nFix every problem listed. Keep the items that had no problem as they are. Return the complete list again in the JSON format asked for above. Leave an item out only if it cannot be fixed.`));
    const p2 = check(fixed);
    const good = keepGood(fixed, p2);
    if (good.length >= best.length) best = good;
  } catch (e) {
    if (!best.length) throw e;
  }
  return best;
}

function materialParts(snippets, maxChars = 60000) {
  const parts = [];
  let used = 0;
  for (const sn of snippets) {
    const head = `--- Material: ${sn.title || sn.kind}${sn.url ? ` (${sn.url})` : ''} [id ${sn.id}] ---`;
    const body = (sn.text || '').slice(0, Math.max(0, maxChars - used));
    used += body.length;
    parts.push({ type: 'text', text: `${head}\n${body}` });
    for (const img of sn.images || []) parts.push({ type: 'image', dataUrl: img });
    if (used >= maxChars) break;
  }
  return parts;
}

export async function testConnection() {
  const out = await complete({ system: 'Reply with exactly: OK', parts: [{ type: 'text', text: 'Say OK.' }], maxTokens: 10, tier: 'quick' });
  return out.trim();
}

export const DEPTHS = {
  core: { label: 'Core', range: [1, 1], hint: 'Only the one main idea' },
  exam: { label: 'Exam', range: [2, 4], hint: 'Key facts and distinctions likely to be asked' },
  deep: { label: 'Deep', range: [4, 8], hint: 'Details, edge cases and examples' },
};

const DEPTH_RULES = {
  core: 'Depth CORE: capture only the single most important idea a professional must know about this concept. Skip details, lists, numbers and examples.',
  exam: 'Depth EXAM: capture the key facts and distinctions an exam is likely to ask about. Skip background and anything obvious.',
  deep: 'Depth DEEP: also capture important details, edge cases, pitfalls and concrete examples (e.g. DAX or Power Query syntax), still one idea per card.',
};

const CARD_RULES = `Rules for knowledge cards:
- One idea per card (minimum information principle). Front: a short, specific question. Back: the answer in at most 20 words (deep depth: at most 35), no preamble.
- Prefer questions that check understanding: "what is", "when would you use", "what is the difference between", "what happens if".
- Every card stands alone: never write "according to the text" or refer to the material.
- Only use what the material says. If the material is empty, use well-established knowledge of the topic.
- No calculation exercises: never ask the learner to compute a number from given figures. A formula, what it measures and how to read the result are fine on a card.
- Write in English.

Examples of good cards:
{"front":"When does a fixed cost matter for a make-or-buy decision?","back":"Only when buying instead of making would avoid it."}
{"front":"Why does depreciation lower taxes but not cash spent?","back":"It is an expense for tax purposes, but no cash leaves the company when it is booked."}
Examples of bad cards and why:
{"front":"What does the text say about costs?","back":"..."} (refers to the material and is vague)
{"front":"Explain leverage.","back":"A long paragraph of 80 words..."} (not one idea, answer far too long)
{"front":"Is depreciation a cash cost?","back":"No."} (yes/no question that gives the answer away)`;

/**
 * Knowledge (recall) cards from material, at a chosen depth.
 * exactly: make exactly this many cards (e.g. 1 for the fast way); otherwise the depth decides the range.
 * Returns [{type:'flashcard', front, back}]
 */
export async function makeCards({ topic, path, concept, concepts = [], text = '', images = [], depth = 'core', exactly = 0, existing = [] }) {
  const d = DEPTHS[depth] || DEPTHS.core;
  const names = (concepts || []).map((c) => String(c?.title ?? c ?? '').trim()).filter(Boolean);
  const oneWords = { core: 40, exam: 60, deep: 90 }[depth] || 40;
  const howMany = exactly === 1
    ? `Make exactly 1 card that covers ALL of the material. The front asks about the material as a whole (for example "What are the three storage modes and when do you use each?"). The back condenses every point of the material, none left out, as a compact answer: a few short bullet points ("- ") or one or two sentences, at most ${oneWords} words in total. This overrides the word limit above. The depth decides how much detail each point keeps, not which points are kept.`
    : exactly ? `Make exactly ${exactly} cards.` : `Make between ${d.range[0]} and ${d.range[1]} cards: as few as the material needs at this depth, never padding. Together the cards should cover all the points in the material.`;
  const system = `You write spaced-repetition flashcards for someone preparing for: ${topic.goal || topic.name}.
${CARD_RULES}
${DEPTH_RULES[depth] || DEPTH_RULES.core}
${profileBlock(topic, 'cards')}
Answer with JSON only, no commentary.`;
  const parts = [{ type: 'text', text: `Topic: ${topic.name}
Position in the course: ${path.join(' > ')}
Concept: ${concept.title}

${howMany}
${existing.length ? `Do not repeat these existing cards:\n${existing.slice(0, 40).map((c) => `- ${c}`).join('\n')}\n` : ''}${names.length ? `Concepts of this section (give each card the one it is about, copied exactly; leave it empty if none fits):\n${names.map((c) => `- ${c}`).join('\n')}\n` : ''}
JSON format: {"cards":[{"front":"...","back":"..."${names.length ? ',"concept":"..."' : ''}}]}

--- Material ---
${(text || '(no material given)').slice(0, 40000)}` }];
  images.forEach((dataUrl) => parts.push({ type: 'image', dataUrl }));
  const maxWords = exactly === 1 ? oneWords : depth === 'deep' ? 35 : 20;
  const max = exactly || d.range[1];
  const read = (data) => (Array.isArray(data) ? data : data.cards || data.items || [])
    .filter((c) => c && (c.front || c.back))
    .map((c) => {
      const card = { type: 'flashcard', front: String(c.front || '').trim(), back: String(c.back || '').trim() };
      // the concept is kept only when it names one of the section's concepts; the card stays at the section either way
      const hit = names.find((n) => n.toLowerCase() === String(c.concept || '').trim().toLowerCase());
      if (hit) card.concept = hit;
      return card;
    });
  const list = await jsonTask({ system, parts, maxTokens: 2000, read, check: (cards) => checkCards(cards, { maxWords, existing }) });
  return list.slice(0, max);
}

const MC_RULES = `- Single-answer question: exactly 4 options, one clearly correct. The 3 wrong options must be competitive: plausible, similar in length and style, ideally taken from neighbouring features or concepts, so the learner has to know why they are wrong.
- Multiple-answer question: only when the exam profile below asks for them. 5 or 6 options, 2 or 3 of them correct. The question says how many ("Select two.") or says "Select all answers that apply." The wrong options are just as competitive.
- No "all of the above" or "none of the above". Do not put the answer in the question.
- Explanation: one or two sentences on why the answer is right and why the closest wrong option is wrong.
- The correct option must not stand out: same length and style as the wrong ones, and its words are not in the question.
Example of a good item:
{"question":"Your company must choose between two machines. Machine A lasts 3 years, machine B lasts 6 years, and both will be replaced when they wear out. You need to compare them fairly. Which method should you use?","options":["Equivalent annual annuity of each machine","Net present value of each machine over its own life","Payback period of each machine","Internal rate of return of each machine"],"correct":0,"explanation":"The equivalent annual annuity puts both machines on a per-year basis, so different lives do not distort the result. Comparing NPVs over unequal lives favours the longer machine."}`;

/**
 * Multiple-choice quiz questions built from accepted knowledge cards.
 * cards: [{id, conceptId, concept, front, back}]  Returns [{conceptId, front, options, correct, explanation}]
 */
export async function generateQuiz({ topic, scope, cards, count = 8, existing = [] }) {
  const list = cards.map((c, i) => `${i + 1}. [${c.concept}] Q: ${c.front} | A: ${c.back}`).join('\n');
  const system = `You write exam-style multiple-choice questions for someone preparing for: ${topic.goal || topic.name}.
Rules:
- Write them like real certification exam items: a short scenario of 1 to 3 sentences (a company, a report, a data source, a requirement), then a question that asks what to do, which option to choose, or what will happen ("You need to..., what should you use?"). Never just ask for a definition or repeat a card's front.
- Each question applies one of the knowledge cards below. Only test what the cards support.
${MC_RULES}
- Write in English. Answer with JSON only.
${profileBlock(topic, 'questions')}`;
  const text = `Scope: ${scope}
Write ${count} questions, each based on a different card where possible.${topic?.examProfile?.text?.trim() ? ' If the profile gives a share of multiple-answer questions, make about that share multiple-answer, rounded up (30% of 3 questions is 1).' : ''}
${existing.length ? `Avoid repeating these existing questions:\n${existing.slice(0, 40).map((q) => `- ${q}`).join('\n')}\n` : ''}
JSON format: {"questions":[{"card":3,"question":"...","options":["...","...","...","..."],"correct":0,"explanation":"..."}]}
For a multiple-answer question "correct" is a list of option numbers, for example [1,3]. Option numbers start at 0.

Knowledge cards:
${list.slice(0, 60000)}`;
  const read = (data) => normalizeQuestions(Array.isArray(data) ? data : data.questions || data.items, cards);
  return jsonTask({ system, parts: [{ type: 'text', text }], maxTokens: 4500, read, check: (qs) => checkQuestions(qs, { existing }) });
}

/**
 * Quiz questions straight from the text of one module (no cards in between).
 * Most questions test the text. "beyond" of them test closely related knowledge the exam may ask that the module
 * only touches on; those carry beyond:true so the app can mark them.
 * Returns [{conceptId, front, options, correct, correctSet?, explanation, beyond}]
 */
export async function generateModuleQuiz({ topic, concept, text = '', images = [], count = 7, beyond = 2, existing = [] }) {
  const system = `You write exam-style multiple-choice questions for someone preparing for: ${topic.goal || topic.name}.
The learner has just read one module and now gets quizzed on it.
Rules:
- Write them like real certification exam items: a short scenario of 1 to 3 sentences (a company, a report, a data source, a requirement), then a question that asks what to do, which option to choose, or what will happen. Never just ask for a definition.
- Cover the different points of the module, one point per question, so the whole module is tested. Do not test the same point twice.
${MC_RULES}
- Write in English. Answer with JSON only.
${profileBlock(topic, 'questions')}`;
  const userText = `Module: ${concept.title}
Write exactly ${count} questions in total.
- ${count - beyond} questions test what the module text says. Use only what the text supports.
- ${beyond} questions are "beyond": they test closely related, well-established knowledge that this exam is likely to ask and that the module only touches on or leaves out (for example the neighbouring feature the wrong options come from). Set "beyond": true on them and start their explanation with "Beyond the module:". Only use facts you are certain of.
- Put the "beyond" questions last.
${topic?.examProfile?.text?.trim() ? 'If the profile gives a share of multiple-answer questions, make about that share multiple-answer, rounded up.\n' : ''}${existing.length ? `Do not repeat these existing questions:\n${existing.slice(0, 40).map((q) => `- ${q}`).join('\n')}\n` : ''}
JSON format: {"questions":[{"question":"...","options":["...","...","...","..."],"correct":0,"explanation":"...","beyond":false}]}
For a multiple-answer question "correct" is a list of option numbers, for example [1,3]. Option numbers start at 0.

--- Module text ---
${(text || '(see the images)').slice(0, 40000)}`;
  const parts = [{ type: 'text', text: userText }];
  images.forEach((dataUrl) => parts.push({ type: 'image', dataUrl }));
  const read = (data) => normalizeQuestions(Array.isArray(data) ? data : data.questions || data.items, [{ conceptId: concept.id }]);
  const list = await jsonTask({ system, parts, maxTokens: 5000, read, check: (qs) => checkQuestions(qs, { existing }) });
  return list.slice(0, count);
}

/** Merge all material of a concept into one clean study note (markdown). */
export async function distillNote({ topic, path, concept, note, snippets }) {
  const system = `You write compact study notes for someone preparing for: ${topic.goal || topic.name}.
Write in English, in Markdown. Structure: a 1-2 sentence summary, then "Key points" as bullets, then (if useful) "When to use / pitfalls", "Example" (DAX or Power Query code in code blocks), and a small table when comparing options.
Keep it under 350 words. Only include what the material supports; if the material is thin, add the essential exam-relevant basics from your own knowledge and mark that section "(general knowledge)".
Output the note only, no preface.`;
  const parts = [{ type: 'text', text: `Concept: ${concept.title}\nPosition in the course: ${path.join(' > ')}` }];
  if (note && note.trim()) parts.push({ type: 'text', text: `--- Current note (keep what is correct, improve the rest) ---\n${note}` });
  parts.push(...materialParts(snippets));
  return (await complete({ system, parts, maxTokens: 2500 })).trim();
}

/** Suggest which concept a captured snippet belongs to. Returns a concept id or null. */
export async function routeSnippet({ topic, text, images = [], concepts }) {
  const list = concepts.map((c) => `${c.id} | ${c.path}`).join('\n');
  const system = 'You sort study material into a course outline. Answer with JSON only: {"conceptId":"...","reason":"..."}';
  const parts = [{ type: 'text', text: `Course: ${topic.name}\nOutline (id | path):\n${list}\n\nWhich single concept does this material belong to best?\n\n--- Material ---\n${text.slice(0, 6000)}` }];
  images.slice(0, 2).forEach((dataUrl) => parts.push({ type: 'image', dataUrl }));
  const data = parseJson(await complete({ system, parts, maxTokens: 300, json: true, tier: 'quick' }));
  const hit = concepts.find((c) => c.id === data.conceptId);
  return hit ? { conceptId: hit.id, reason: data.reason || '' } : null;
}

/**
 * Read sample exams once and write a short exam profile (question types, depth, wording style, frequent topics).
 * text: pasted exam text or a summary of it. current: the profile so far, which is refined rather than replaced.
 * Returns the profile text as a draft.
 */
export async function makeExamProfile({ topic, text = '', images = [], current = '' }) {
  const system = `You study sample exams and write a short exam profile. Another AI uses it later to write practice questions and flashcards that match the real exam.
Write in English as plain text with no preface. Use exactly these four parts. Each part is its label on its own line, then 2 to 5 short bullet lines starting with "- ":
Question types
How the questions are formatted (single answer, multiple answer, case study, calculation, open question and so on), their rough share if the material shows it, and how one question is built.
Depth
What is tested (which function or setting solves a problem, applying a rule, recalling a fact, working out a number) and how much detail is needed. A flashcard writer reads this to decide how deep to go.
Wording style
How long the setup is, typical phrases and verbs, and how answers and explanations look.
Frequent topics
The areas that come up most often.
Stay under 180 words. State only what the material shows. If a part cannot be told from the material, leave it out. Never copy questions from the material.${current.trim() ? '\nA profile exists already. Merge what the new material shows into it: keep what still holds, correct what the new material contradicts, add what is new. Output the complete updated profile.' : ''}`;
  const parts = [{ type: 'text', text: `Topic: ${topic.name}${topic.goal ? `\nGoal: ${topic.goal}` : ''}${current.trim() ? `\n\n--- Current profile ---\n${current.trim()}` : ''}\n\n--- Sample exam material ---\n${(text || '(see the images)').slice(0, 60000)}` }];
  images.slice(0, 8).forEach((dataUrl) => parts.push({ type: 'image', dataUrl }));
  const out = cleanProfile(await complete({ system, parts, maxTokens: 900 }));
  if (!out) throw new AIError('Claude gave no profile. Try again with more of the exam.');
  return out;
}

/**
 * A learning path from the documents someone dropped in when creating a topic.
 * Only structure is sent, not the whole lecture: a syllabus in full, otherwise the section titles
 * of the material. That keeps this to a single cheap call even for 500 slides.
 * sources: [{ bucket:'material'|'exam'|'other', name, sections:[{title,text}], text }]
 * Returns [{ title, modules:[string] }]
 */
export async function buildOutline({ name, goal = '', sources = [] }) {
  const of = (b) => sources.filter((s) => s.bucket === b && s.text);
  const titlesOf = (s) => s.sections.map((x) => x.title).filter(Boolean).slice(0, 400);
  const blocks = [];
  for (const s of of('other')) blocks.push(`--- Outline or summary: ${s.name} ---\n${s.text.slice(0, 12000)}`);
  for (const s of of('material')) {
    const t = titlesOf(s);
    blocks.push(`--- Course material: ${s.name} (${s.sections.length} sections) ---\n${t.length ? t.join('\n') : s.text.slice(0, 4000)}`);
  }
  const exams = of('exam');
  if (exams.length) blocks.push(`--- From a past exam, for the wording and the scope (do not turn single questions into modules) ---\n${exams[0].text.slice(0, 4000)}`);
  if (!blocks.length) throw new AIError('Add at least one document with text in it first.');

  const system = `You turn the documents of a course into a learning path for a spaced-repetition app.
Rules:
- Two levels only. Top level: 4 to 10 parts, in the order they are taught. Second level: 2 to 12 modules inside each part.
- A module is one learnable unit, small enough for roughly 5 to 15 flashcards and large enough to be worth a heading. Never one module per slide.
- Use the wording of the material. Keep the original language of the material. No numbering, no "Chapter 1", no "Introduction to" unless the material says so.
- If a document is already an outline or a syllabus, follow it instead of inventing your own.
- Cover the whole course. Leave out organisational parts such as the schedule, the literature list, exam dates and contact pages.
Answer with JSON only, no commentary.`;
  const parts = [{ type: 'text', text: `Course: ${name}${goal ? `\nGoal: ${goal}` : ''}

JSON format: {"outline":[{"title":"Part title","modules":["Module","Module"]}]}

${blocks.join('\n\n')}` }];
  const read = (data) => (data.outline || data.parts || (Array.isArray(data) ? data : []))
    .map((p) => ({ title: String(p.title || p.name || '').trim(), modules: (p.modules || p.children || p.items || []).map((m) => String(m.title || m).trim()).filter(Boolean) }))
    .filter((p) => p.title);
  const check = (list) => {
    const p = [];
    if (!list.length) p.push({ i: 0, hard: true, issue: 'The outline is empty.' });
    list.forEach((x, i) => {
      if (x.title.length > 90) p.push({ i, hard: false, issue: `Part "${x.title.slice(0, 40)}..." has a title far too long for a heading.` });
      if (!x.modules.length) p.push({ i, hard: false, issue: `Part "${x.title}" has no modules inside it.` });
      if (x.modules.length > 14) p.push({ i, hard: false, issue: `Part "${x.title}" has ${x.modules.length} modules. Merge them into at most 12.` });
    });
    return p;
  };
  return jsonTask({ system, parts, maxTokens: 3000, read, check });
}

/**
 * Build a knowledge tree from one script (lecture slides or notes): chapters, sections with page ranges, concepts with a page.
 * source: what files.readFile returns for a PDF, PowerPoint or Word file (sections = one per page or slide).
 * Only a compact page index is sent, so a script of 300 slides fits one call on the free limits.
 * Returns [{ title, sections:[{ title, from, to, concepts:[{ title, page }] }] }]; tree.treeText() turns it into text.
 */
export async function buildTree({ name, source, goal = '' }) {
  const pages = source?.sections || [];
  if (!pages.length) throw new AIError('This file has no pages with text in it.');
  const { outline, index } = pageIndex(pages);
  const outlineBlock = outline.length
    ? `--- The script's own outline (follow it for chapters and sections) ---\n${outline.map((o) => `[p. ${o.page}]\n${o.text}`).join('\n\n').slice(0, 6000)}\n\n`
    : '';

  const system = `You turn a university lecture script into a knowledge tree for a spaced-repetition app. The learner later gets flashcards and exam questions per concept, so the tree decides what gets learned.

Structure, three levels:
1. Chapters: the main parts of the course, in the order of the script. If the script has its own outline or table of contents, use exactly its chapters and their wording.
2. Sections: 1 to 8 per chapter, again following the script's outline where there is one. Each section has the page range it covers ("from", "to").
3. Concepts: 2 to 8 per section. A concept is one thing an exam can ask about: a definition, a principle, a model, a standard or rule, a method, a distinction, a process step. Give each the page where it is first explained.

What makes a good concept:
- Named in 1 to 5 words, in the wording and the language of the script (keep English terms English, German terms German). No numbering, no "Introduction to", no "Overview".
- Specific enough to learn: "Double materiality", "Scope 3 emissions", "Neubewertungsmodell", not "Key concepts" or "Further aspects".
- Several slides on the same idea are one concept. One slide can hold two concepts if it explains two separate ideas.
- Not a concept: company examples and case studies (e.g. "Example: RWE"), exercises, research evidence or survey results on their own, repeated outline slides. Fold what an example illustrates into the concept it belongs to.
- No concept appears twice in the tree.

Coverage:
- Cover the whole script from the first page of content to the last. Every content page belongs to exactly one section; ranges ascend and do not overlap.
- Leave out organisational pages: title page, course design, exam information, literature, links, abbreviations, pages about the chair.

Answer with JSON only, no commentary.`;

  const parts = [{ type: 'text', text: `Course: ${name}${goal ? `\nGoal: ${goal}` : ''}
The script has ${pages.length} pages.

JSON format:
{"tree":[{"title":"Chapter","sections":[{"title":"Section","from":15,"to":23,"concepts":[{"title":"Concept","page":16}]}]}]}

${outlineBlock}--- Page index: page range, running header, then the headline of each page in that range ---
${index}` }];

  const read = (data) => readTree(data);
  const check = (tree) => checkTree(tree, pages.length);
  return jsonTask({ system, parts, maxTokens: 6000, read, check });
}

/** The outline as the indented text the topic editor and createTopicFromOutline understand. */
export const outlineText = (outline) => outline.map((p) => `# ${p.title}\n${p.modules.map((m) => `- ${m}`).join('\n')}`).join('\n');
