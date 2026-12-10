// Small UI helpers: escaping, markdown, toasts, modals, formatting, clipboard handling.
import { marked } from '../vendor/marked.esm.js';
import DOMPurify from '../vendor/purify.es.mjs';

marked.setOptions({ gfm: true, breaks: true });

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function md(text) {
  return DOMPurify.sanitize(marked.parse(String(text || '')));
}

export function pct(v) { return `${Math.round((v || 0) * 100)}%`; }

export function fmtDate(d) {
  if (!d) return '';
  const x = d instanceof Date ? d : new Date(d);
  return x.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function relDue(d, now = new Date()) {
  const x = new Date(d);
  const days = Math.round((x - now) / 86400000);
  if (x <= now) return 'due now';
  if (days < 1) return 'later today';
  if (days === 1) return 'tomorrow';
  return `in ${days} days`;
}

/** Colour for a mastery value, from grey (nothing) over amber to green. */
export function masteryColor(v, empty = false) {
  if (empty) return 'var(--empty)';
  if (v >= 0.9) return 'var(--m3)';
  if (v >= 0.4) return 'var(--m2)';
  return 'var(--m1)';
}

export function bar(v, empty = false) {
  return `<span class="bar" title="${empty ? 'no cards yet' : pct(v)}"><span style="width:${Math.round((v || 0) * 100)}%;background:${masteryColor(v, empty)}"></span></span>`;
}

// ---------- toasts ----------
export function toast(msg, { type = 'info', ms = 3500, action } = {}) {
  let host = $('#toasts');
  if (!host) { host = document.createElement('div'); host.id = 'toasts'; document.body.append(host); }
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button class="link">${esc(action.label)}</button>` : ''}`;
  const bye = () => { if (!el.isConnected || el.classList.contains('out')) return; el.classList.add('out'); setTimeout(() => el.remove(), 170); };
  if (action) el.querySelector('button').onclick = () => { action.run(); bye(); };
  host.append(el);
  while (host.children.length > 3) host.firstElementChild.remove();
  if (ms) setTimeout(bye, ms);
  return el;
}

// ---------- modal ----------
export function modal(html, { onClose, wide = false } = {}) {
  closeModal();
  const wrap = document.createElement('div');
  wrap.id = 'modal';
  wrap.innerHTML = `<div class="modal-card ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">${html}</div>`;
  wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) closeModal(); });
  wrap._onClose = onClose;
  document.body.append(wrap);
  document.body.classList.add('has-modal');
  setTimeout(() => wrap.querySelector('[autofocus]')?.focus(), 30);
  return wrap.firstElementChild;
}

export function closeModal() {
  const m = $('#modal');
  if (!m) return;
  m._onClose?.();
  document.body.classList.remove('has-modal');
  m.id = 'modal-out';
  setTimeout(() => m.remove(), 150);
}

export function confirmBox(text, { ok = 'Delete', danger = true } = {}) {
  return new Promise((resolve) => {
    const card = modal(`<p>${esc(text)}</p><div class="row end"><button class="btn ghost" data-no>Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" data-yes autofocus>${esc(ok)}</button></div>`, { onClose: () => resolve(false) });
    card.querySelector('[data-no]').onclick = () => closeModal();
    card.querySelector('[data-yes]').onclick = () => { const m = $('#modal'); m._onClose = null; closeModal(); resolve(true); };
  });
}

export function promptBox(title, value = '', { ok = 'Save', placeholder = '' } = {}) {
  return new Promise((resolve) => {
    const card = modal(`<h2>${esc(title)}</h2><form id="pb" class="form"><input name="v" value="${esc(value)}" placeholder="${esc(placeholder)}" autofocus required><div class="row end gap"><button type="button" class="btn ghost" data-no>Cancel</button><button class="btn primary">${esc(ok)}</button></div></form>`, { onClose: () => resolve(null) });
    const input = card.querySelector('input');
    setTimeout(() => { input.focus(); input.select(); }, 40);
    card.querySelector('[data-no]').onclick = () => closeModal();
    card.querySelector('#pb').onsubmit = (e) => { e.preventDefault(); const v = input.value.trim(); const m = $('#modal'); m._onClose = null; closeModal(); resolve(v || null); };
  });
}

export function busy(btn, on, label) {
  if (!btn) return;
  if (on) { btn.dataset.label = btn.innerHTML; btn.disabled = true; btn.innerHTML = `<span class="spin"></span>${esc(label || 'Working…')}`; }
  else { btn.disabled = false; if (btn.dataset.label) btn.innerHTML = btn.dataset.label; }
}

// ---------- clipboard / images ----------
export function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

/** Shrink big screenshots so they stay light in storage and in AI requests. */
export async function shrinkImage(dataUrl, max = 1600) {
  const img = new Image();
  img.src = dataUrl;
  await img.decode().catch(() => {});
  const { naturalWidth: w, naturalHeight: h } = img;
  if (!w || (w <= max && h <= max && dataUrl.length < 1_500_000)) return dataUrl;
  const scale = Math.min(1, max / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * scale); c.height = Math.round(h * scale);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.88);
}

function cellText(td) { return td.textContent.replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim(); }

/** Turn an HTML table (e.g. copied from a web page or Excel) into a Markdown table. */
export function htmlTableToMarkdown(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const tables = $$('table', doc);
  if (!tables.length) return null;
  return tables.map((t) => {
    const rows = $$('tr', t).map((tr) => $$('th,td', tr).map(cellText)).filter((r) => r.length);
    if (!rows.length) return '';
    const n = Math.max(...rows.map((r) => r.length));
    const norm = rows.map((r) => [...r, ...Array(n - r.length).fill('')]);
    return [`| ${norm[0].join(' | ')} |`, `| ${Array(n).fill('---').join(' | ')} |`, ...norm.slice(1).map((r) => `| ${r.join(' | ')} |`)].join('\n');
  }).join('\n\n');
}

/** Tab-separated text (Excel, Sheets) to a Markdown table. */
export function tsvToMarkdown(text) {
  const lines = text.replace(/\r/g, '').split('\n').filter((l) => l.trim());
  if (lines.length < 2 || !lines.every((l) => l.includes('\t'))) return null;
  const rows = lines.map((l) => l.split('\t').map((c) => c.trim().replace(/\|/g, '\\|')));
  const n = Math.max(...rows.map((r) => r.length));
  const norm = rows.map((r) => [...r, ...Array(n - r.length).fill('')]);
  return [`| ${norm[0].join(' | ')} |`, `| ${Array(n).fill('---').join(' | ')} |`, ...norm.slice(1).map((r) => `| ${r.join(' | ')} |`)].join('\n');
}

export function insertAtCursor(textarea, text) {
  const { selectionStart: a, selectionEnd: b, value } = textarea;
  const pre = value.slice(0, a), post = value.slice(b);
  const sep = pre && !pre.endsWith('\n') ? '\n\n' : '';
  textarea.value = pre + sep + text + '\n' + post;
  const pos = (pre + sep + text + '\n').length;
  textarea.setSelectionRange(pos, pos);
  textarea.dispatchEvent(new Event('input'));
}

/**
 * Smart paste for a textarea: images go to onImage, tables become Markdown tables,
 * everything else pastes as normal text.
 */
export function attachSmartPaste(textarea, onImage) {
  textarea.addEventListener('paste', async (e) => {
    const cd = e.clipboardData;
    if (!cd) return;
    const files = [...cd.items].filter((i) => i.kind === 'file' && i.type.startsWith('image/')).map((i) => i.getAsFile());
    if (files.length) {
      e.preventDefault();
      for (const f of files) onImage(await shrinkImage(await readFileAsDataUrl(f)));
      return;
    }
    const html = cd.getData('text/html');
    const tableMd = html && /<table/i.test(html) ? htmlTableToMarkdown(html) : null;
    const tsv = !tableMd ? tsvToMarkdown(cd.getData('text/plain') || '') : null;
    if (tableMd || tsv) { e.preventDefault(); insertAtCursor(textarea, tableMd || tsv); }
  });
}

export function debounce(fn, ms = 300) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}
