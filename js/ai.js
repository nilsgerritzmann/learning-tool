// AI layer. One interface, two adapters: Claude API (your own key) and a local Ollama model.
// Everything AI-generated is returned to the caller as a draft; nothing is saved here.
import { settings } from './store.js';
import { platform, toBlob, blobToDataUrl } from './platform.js';
import { profileBlock, normalizeQuestions, cleanProfile } from './exam.js';
import { checkCards, checkQuestions, keepGood, problemList } from './quality.js';

export class AIError extends Error {}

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

export const OAI_PRESETS = {
  groq: { label: 'Groq', base: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-120b', keyUrl: 'https://console.groq.com/keys' },
  openrouter: { label: 'OpenRouter', base: 'https://openrouter.ai/api/v1', model: 'openrouter/free', keyUrl: 'https://openrouter.ai/settings/keys' },
  custom: { label: 'Other', base: '', model: '', keyUrl: '' },
};

// What keys of each service look like, to explain a rejected key
const KEY_SHAPES = { groq: ['gsk_', 'console.groq.com/keys'], openrouter: ['sk-or-', 'openrouter.ai/settings/keys'], gemini: ['AIza', 'aistudio.google.com/apikey'] };
function keyHelp(service, key, label) {
  const [prefix, where] = KEY_SHAPES[service] || [];
  const k = String(key || '').trim();
  let hint = '';
  if (prefix && k && !k.startsWith(prefix)) {
    const other = Object.entries(KEY_SHAPES).find(([, [p]]) => k.startsWith(p));
    hint = other ? ` The key you entered looks like a ${other[0] === 'gemini' ? 'Gemini' : other[0] === 'groq' ? 'Groq' : 'OpenRouter'} key.` : ` ${label} keys start with "${prefix}".`;
  }
  return `${label} did not accept the key.${hint} Copy it again from ${where || 'the service'} and paste it in Settings.`;
}

export function aiReady() {
  const s = settings();
  if (s.provider === 'builtin') return !!platform.sample;
  if (s.provider === 'claude') return !!s.claudeKey;
  if (s.provider === 'gemini') return !!s.geminiKey;
  if (s.provider === 'oai') return !!(s.oaiKey && s.oaiBase && s.oaiModel);
  return s.provider === 'ollama';
}

export function providerLabel() {
  const s = settings();
  if (s.provider === 'builtin') return 'Claude (your account)';
  if (s.provider === 'claude') return `Claude (${s.claudeModel})`;
  if (s.provider === 'gemini') return `Gemini (${s.geminiModel})`;
  if (s.provider === 'oai') return `${(OAI_PRESETS[s.oaiPreset] || OAI_PRESETS.custom).label} (${s.oaiModel})`;
  if (s.provider === 'ollama') return `Ollama (${s.ollamaModel})`;
  return 'no AI';
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LIMIT_MSG = (name) => `The free limit of ${name} is used up for now. Wait a minute and try again. If the daily limit is reached, it resets tomorrow.`;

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

async function callGemini(args, attempt = 0, model = null) {
  const { system, parts, maxTokens, json } = args;
  const s = settings();
  const chosen = s.geminiModel || 'gemini-flash-latest';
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
      headers: { 'content-type': 'application/json', 'x-goog-api-key': s.geminiKey },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: user }], generationConfig }),
    });
  } catch { throw new AIError('Could not reach Gemini. Check your internet connection.'); }
  const body = await res.json().catch(() => ({}));
  if (res.status === 429) {
    const wait = retryAfter(res, body);
    if (!attempt && wait != null && wait <= 30) { await sleep(wait * 1000 + 500); return callGemini(args, 1, model); }
    if (model !== GEMINI_FALLBACK) return callGemini(args, 0, GEMINI_FALLBACK); // the lighter model has its own free limit
    throw new AIError(LIMIT_MSG('Gemini'));
  }
  if (res.status === 503 || res.status === 500 || res.status === 529) {
    // overloaded: wait and retry, then switch to the lighter model once
    if (attempt < BUSY_WAITS.length) { await sleep(BUSY_WAITS[attempt]); return callGemini(args, attempt + 1, model); }
    if (model !== GEMINI_FALLBACK) return callGemini(args, 0, GEMINI_FALLBACK);
    throw new AIError('Gemini is overloaded right now. This usually passes within a few minutes. Try again soon.');
  }
  if (res.status === 401 || res.status === 403 || (res.status === 400 && /api.?key/i.test(body?.error?.message || ''))) throw new AIError(keyHelp('gemini', s.geminiKey, 'Gemini'));
  if (res.status === 404) throw new AIError(`Gemini does not know the model "${model}". Use gemini-flash-latest in Settings.`);
  if (!res.ok) throw new AIError(`Gemini error ${res.status}: ${body?.error?.message || res.statusText}`);
  const cand = body.candidates?.[0];
  const text = (cand?.content?.parts || []).filter((p) => p.text && !p.thought).map((p) => p.text).join('');
  if (!text) {
    if (body.promptFeedback?.blockReason || cand?.finishReason === 'SAFETY') throw new AIError('Gemini declined this request. Change the material and try again.');
    if (cand?.finishReason === 'MAX_TOKENS') throw new AIError('Gemini ran out of room for the answer. Try again with less material.');
    throw new AIError('Gemini gave no answer. Try again.');
  }
  return text;
}

// Any OpenAI-compatible API: Groq, OpenRouter and others
async function callOai({ system, parts, maxTokens, json }, attempt = 0) {
  const s = settings();
  const name = (OAI_PRESETS[s.oaiPreset] || OAI_PRESETS.custom).label;
  const hasImages = parts.some((p) => p.type === 'image');
  const content = hasImages
    ? parts.map((p) => (p.type === 'image' ? { type: 'image_url', image_url: { url: p.dataUrl } } : { type: 'text', text: p.text }))
    : parts.map((p) => p.text).join('\n\n');
  const payload = { model: s.oaiModel, max_tokens: maxTokens + 4000, temperature: json ? 0.4 : 0.6, messages: [{ role: 'system', content: system }, { role: 'user', content }] };
  if (json) payload.response_format = { type: 'json_object' };
  let res;
  try {
    res = await fetch(`${s.oaiBase.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${s.oaiKey}` },
      body: JSON.stringify(payload),
    });
  } catch { throw new AIError(`Could not reach ${name}. Check your internet connection and the address in Settings.`); }
  const body = await res.json().catch(() => ({}));
  const msg = body?.error?.message || res.statusText;
  if (res.status === 429) {
    const wait = retryAfter(res, body);
    if (!attempt && wait != null && wait <= 30) { await sleep(wait * 1000 + 500); return callOai({ system, parts, maxTokens, json }, 1); }
    throw new AIError(LIMIT_MSG(name));
  }
  if ((res.status === 503 || res.status === 502 || res.status === 500) && attempt < 2) { await sleep(BUSY_WAITS[attempt] || 4000); return callOai({ system, parts, maxTokens, json }, attempt + 1); }
  if (res.status === 503 || res.status === 502) throw new AIError(`${name} is overloaded right now. Try again in a few minutes.`);
  if (res.status === 400 && !attempt && (json || hasImages)) {
    // some models refuse JSON mode or images: try once more as plain text
    if (hasImages && /image|vision|multimodal|content/i.test(msg)) throw new AIError(`${name} (${s.oaiModel}) cannot read screenshots. Paste the text instead, or use Gemini for screenshots.`);
    return callOai({ system, parts, maxTokens, json: false }, 1);
  }
  if (res.status === 401 || res.status === 403) throw new AIError(keyHelp(s.oaiPreset, s.oaiKey, name));
  if (!res.ok) throw new AIError(`${name} error ${res.status}: ${msg}`);
  const text = body.choices?.[0]?.message?.content || '';
  if (!text) throw new AIError(`${name} gave no answer. Try again.`);
  return text;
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
  if (s.provider === 'gemini') {
    if (!s.geminiKey) throw new AIError('Add your Gemini key in Settings first.');
    return callGemini({ system, parts, maxTokens, json });
  }
  if (s.provider === 'oai') {
    if (!s.oaiKey) throw new AIError('Add your API key in Settings first.');
    return callOai({ system, parts, maxTokens, json });
  }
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
export async function makeCards({ topic, path, concept, text = '', images = [], depth = 'core', exactly = 0, existing = [] }) {
  const d = DEPTHS[depth] || DEPTHS.core;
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
${existing.length ? `Do not repeat these existing cards:\n${existing.slice(0, 40).map((c) => `- ${c}`).join('\n')}\n` : ''}
JSON format: {"cards":[{"front":"...","back":"..."}]}

--- Material ---
${(text || '(no material given)').slice(0, 40000)}` }];
  images.forEach((dataUrl) => parts.push({ type: 'image', dataUrl }));
  const maxWords = exactly === 1 ? oneWords : depth === 'deep' ? 35 : 20;
  const max = exactly || d.range[1];
  const read = (data) => (Array.isArray(data) ? data : data.cards || data.items || [])
    .filter((c) => c && (c.front || c.back))
    .map((c) => ({ type: 'flashcard', front: String(c.front || '').trim(), back: String(c.back || '').trim() }));
  const list = await jsonTask({ system, parts, maxTokens: 2000, read, check: (cards) => checkCards(cards, { maxWords, existing }) });
  return list.slice(0, max);
}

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
- Single-answer question: exactly 4 options, one clearly correct. The 3 wrong options must be competitive: plausible, similar in length and style, ideally taken from neighbouring concepts in the list, so the learner has to know why they are wrong.
- Multiple-answer question: only when the exam profile below asks for them. 5 or 6 options, 2 or 3 of them correct. The question says how many ("Select two.") or says "Select all answers that apply." The wrong options are just as competitive.
- No "all of the above" or "none of the above". Do not put the answer in the question.
- Explanation: one or two sentences on why the answer is right and why the closest wrong option is wrong.
- The correct option must not stand out: same length and style as the wrong ones, and its words are not in the question.
Example of a good item:
{"question":"Your company must choose between two machines. Machine A lasts 3 years, machine B lasts 6 years, and both will be replaced when they wear out. You need to compare them fairly. Which method should you use?","options":["Equivalent annual annuity of each machine","Net present value of each machine over its own life","Payback period of each machine","Internal rate of return of each machine"],"correct":0,"explanation":"The equivalent annual annuity puts both machines on a per-year basis, so different lives do not distort the result. Comparing NPVs over unequal lives favours the longer machine."}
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
