// App shell, router and screens.
import * as store from './store.js';
import { all, get, settings, saveSettings } from './store.js';
import * as M from './model.js';
import * as P from './plan.js';
import * as AI from './ai.js';
import { GRADES, Rating, preview, humanInterval, recall, isNew } from './srs.js';
import { $, $$, esc, md, pct, fmtDate, relDue, bar, masteryColor, toast, modal, closeModal, confirmBox, promptBox, busy, attachSmartPaste } from './ui.js';
import { platform, initPlatform, isArtifact, isWeb, canFetchPages, fetchPage, saveImage, downloadText, drawIcon } from './platform.js';
import { sync, initSync, onSync, onRemoteChange, syncNow, signIn, signUp, signOut, syncConfig, saveSyncConfig } from './sync.js';

const view = () => $('#view');
let session = null; // active study session

// =====================================================================
// boot & routing
// =====================================================================
async function boot() {
  view().innerHTML = '<div class="loading"><span class="spin"></span> Loading your topics…</div>';
  await initPlatform();
  await store.init();
  store.onStatus(renderStatus);
  if (isWeb()) {
    platform.webFetch = () => !!settings().claudeKey;
    let wasIn = null;
    onSync(() => {
      renderStatus(store.status);
      if (wasIn !== null && wasIn !== sync.signedIn) { if ($('#sync-panel')) renderSyncPanel(); else if (!session && !quiz && !$('#modal')) rerender(); }
      wasIn = sync.signedIn;
    });
    onRemoteChange(() => {
      // refresh with data from another device, but never in the middle of studying or typing
      if (session || quiz || $('#modal') || document.activeElement?.closest?.('input, textarea, [contenteditable]')) return;
      rerender();
    });
    await Promise.race([initSync().catch((e) => console.error(e)), new Promise((r) => setTimeout(r, 3000))]);
    if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  window.addEventListener('hashchange', route);
  setupDesktop();
  document.addEventListener('keydown', globalKeys);
  $('#capture-btn').onclick = () => openCapture();
  route();
}

function route() {
  closeModal();
  setFocus(false);
  if (session && !location.hash.startsWith('#study')) session = null;
  if (quiz && !location.hash.startsWith('#quiz')) quiz = null;
  const h = decodeURIComponent(location.hash.slice(1));
  const cut = h.indexOf('-');
  let name = cut < 0 ? h : h.slice(0, cut);
  const id = cut < 0 ? '' : h.slice(cut + 1);
  if (name === 'today') name = '';
  renderNav(name, id);
  const views = { '': renderDashboard, topic: renderTopic, concept: renderConcept, inbox: renderInbox, study: renderStudy, quiz: renderQuiz, settings: renderSettings, new: renderNewTopic };
  (views[name] || renderDashboard)(id);
  view().focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

function setFocus(on) { document.body.classList.toggle('focus', !!on); }

const go = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };
const rerender = () => route();

const ICONS = {
  today: '<path d="M4 11l8-7 8 7v9H4z"/>',
  topic: '<path d="M4 5h16M4 12h16M4 19h10"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  quiz: '<circle cx="12" cy="12" r="8"/><path d="M10 10a2 2 0 1 1 3 1.7c-.7.4-1 .8-1 1.6M12 16.5v.5"/>',
  inbox: '<path d="M4 13l3-8h10l3 8v6H4zM4 13h5l1 2h4l1-2h5"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/>',
};
const icon = (k, size = 18) => `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[k]}</svg>`;

function renderNav(name, id) {
  const drafts = all('cards').filter((c) => c.status === 'draft').length;
  const topics = all('topics').sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const cur = ['topic', 'study', 'quiz'].includes(name) ? id : name === 'concept' ? get('concepts', id)?.topicId : '';
  const due = topics.reduce((n, t) => { const p = P.topicPlan(t); return n + p.dueToday + p.newToday; }, 0);
  const quizHref = `#quiz${cur || topics[0] ? `-${cur || topics[0].id}` : ''}`;
  const topicHref = cur ? `#topic-${cur}` : topics[0] ? `#topic-${topics[0].id}` : '#new';
  $('#nav').innerHTML = `
    <a href="#today" class="${name === '' ? 'on' : ''}">${icon('today')}<span class="grow">Today</span>${due ? `<span class="pill">${due}</span>` : ''}</a>
    <div class="nav-label">Topics</div>
    ${topics.map((t) => `<a href="#topic-${t.id}" class="${cur === t.id && name !== 'quiz' ? 'on' : ''}">${icon('topic')}<span class="ellipsis">${esc(t.name)}</span></a>`).join('')}
    <a href="#new" class="${name === 'new' ? 'on' : ''} muted">${icon('plus')}New topic</a>
    <div class="nav-label">Practice</div>
    <a href="${quizHref}" class="${name === 'quiz' ? 'on' : ''}">${icon('quiz')}Quiz</a>
    <a href="#inbox" class="${name === 'inbox' ? 'on' : ''}">${icon('inbox')}<span class="grow">Inbox</span>${drafts ? `<span class="count">${drafts}</span>` : ''}</a>
    <a href="#settings" class="${name === 'settings' ? 'on' : ''}">${icon('settings')}Settings</a>
    <div class="nav-foot"><div id="install-slot"></div><div id="save-status"></div>${AI.aiReady() ? `AI: ${esc(AI.providerLabel())}` : '<a href="#settings" class="warn-link">AI not set up</a>'}</div>`;
  const tab = (href, on, ic, label, extra = '') => `<a href="${href}" class="${on ? 'on' : ''}">${icon(ic, 22)}<span>${label}</span>${extra}</a>`;
  $('#tabbar').innerHTML = `
    ${tab('#today', name === '', 'today', 'Today', due ? `<i class="dot-badge">${due > 99 ? '99+' : due}</i>` : '')}
    ${tab(topicHref, ['topic', 'concept', 'new'].includes(name), 'topic', 'Topics')}
    <button type="button" class="tab-add" id="tab-add" aria-label="Add knowledge">${icon('plus', 24)}</button>
    ${tab(quizHref, name === 'quiz', 'quiz', 'Quiz')}
    ${tab('#inbox', ['inbox', 'settings'].includes(name), 'inbox', 'Inbox', drafts ? `<i class="dot-badge">${drafts}</i>` : '')}`;
  $('#tab-add').onclick = () => openCapture(name === 'concept' ? { conceptId: id } : {});
  renderStatus(store.status);
  renderInstall();
}

function globalKeys(e) {
  if (e.target.closest('input, textarea, select, [contenteditable]')) return;
  if ($('#modal')) { if (e.key === 'Escape') closeModal(); return; }
  if (session) return studyKeys(e);
  if (quiz) return quizKeys(e);
  if (e.key === 'c' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); openCapture(); }
}

const helperBanner = () => (isArtifact() || isWeb() || platform.helperOnline) ? storageBanner() : storageBanner() + `<div class="banner warn">The local helper is not running, so links and Ollama won't work. Start the app with <b>start.command</b> (Mac) or <b>start.bat</b> (Windows) instead of opening the file directly.</div>`;

function storageBanner() {
  const st = store.status;
  if (st.readOnly || st.mode === 'memory') return `<div class="banner warn">${esc(st.error || 'Your data is not being saved.')}</div>`;
  if (isArtifact() && st.mode === 'browser') return `<div class="banner warn">You are not signed in to Claude here, so your data is only kept in this browser.</div>`;
  if (isWeb() && sync.configured && !sync.signedIn && !location.hash.startsWith('#settings')) return `<div class="banner">Your cards are only on this device. <a href="#settings">Sign in</a> to sync them between your phone and computer.</div>`;
  return '';
}

function renderStatus(st) {
  const el = $('#save-status');
  if (!el) return;
  const where = st.mode === 'cloud' ? 'Saved to your Claude account' : st.mode === 'browser' ? 'Saved in this browser' : 'Not saved';
  el.className = st.error ? 'save-err' : '';
  el.textContent = st.error ? st.error : st.pending ? 'Saving…' : where;
  if (isWeb() && sync.signedIn && !st.error) {
    el.className = sync.error ? 'save-err' : '';
    el.textContent = sync.error ? sync.error : sync.busy ? 'Syncing…' : sync.pending ? `Saved here, ${sync.pending} to sync` : `Synced ${sync.lastSync ? fmtAgo(sync.lastSync) : ''}`;
  }
}

function fmtAgo(iso) {
  const m = Math.round((Date.now() - new Date(iso)) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : fmtDate(iso);
}

const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

function installHelp() {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  modal(`<h2>Install the app</h2>
    ${ios ? `<ol class="install-steps"><li>Open this page in <b>Safari</b>.</li><li>Tap the <b>Share</b> button (square with arrow).</li><li>Choose <b>Add to Home Screen</b> and tap <b>Add</b>.</li></ol>`
      : `<ol class="install-steps"><li><b>Chrome or Edge:</b> click the install icon at the right end of the address bar, or menu → <b>Install app</b>.</li><li><b>Safari on Mac:</b> menu <b>File → Add to Dock</b>.</li></ol>`}
    <p class="sub">The app then opens in its own window with its own icon, and works offline. Sign in under Settings on each device to keep your cards in sync.</p>
    <div class="row end"><button class="btn primary" data-close>Got it</button></div>`);
  $('#modal [data-close]').onclick = closeModal;
}

async function renderInstall() {
  const slot = $('#install-slot');
  if (slot && isWeb()) {
    slot.innerHTML = isStandalone() ? '' : `<button class="btn small primary" id="install-btn">Install as app</button>`;
    if (!isStandalone()) $('#install-btn').onclick = installHelp;
    return;
  }
  const install = platform.desktop?.install;
  if (!slot || !install || platform.desktop?.app) return;
  const state = await install.state().catch(() => 'unavailable');
  if (state === 'available' || (state === 'installed' && install.open)) {
    slot.innerHTML = `<button class="btn small primary" id="install-btn">${state === 'installed' ? 'Open the app' : 'Install as app'}</button>`;
    $('#install-btn').onclick = async () => {
      const r = await (state === 'installed' ? install.open() : install.request()).catch(() => 'failed');
      if (r === 'failed' || r === 'unavailable') toast('Install it from the Claude desktop app: open this artifact there and choose Install as app.');
      renderInstall();
    };
  } else slot.innerHTML = '';
}

function setupDesktop() {
  const d = platform.desktop;
  if (d?.app?.dock) d.app.dock.setIcon(drawIcon()).catch(() => {});
}

// =====================================================================
// Dashboard
// =====================================================================
function renderDashboard() {
  const topics = all('topics').sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  if (!topics.length) return renderWelcome();
  const reviews = all('reviews');
  const weekAgo = Date.now() - 7 * 86400000;
  const recent = reviews.filter((r) => new Date(r.at).getTime() >= weekAgo);
  const oldOnes = recent.filter((r) => !r.wasNew);
  const retention = oldOnes.length ? oldOnes.filter((r) => r.grade !== Rating.Again).length / oldOnes.length : null;
  const minutes = Math.round(recent.reduce((a, r) => a + (r.durationMs || 0), 0) / 60000);

  view().innerHTML = `
    ${helperBanner()}
    <header class="page-head">
      <div><p class="eyebrow">${new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}</p><h1>Today</h1></div>
      <button class="btn add-btn" id="dash-add">${icon('plus')} Add knowledge <kbd>C</kbd></button>
    </header>
    ${topics.map(topicHero).join('')}
    <section class="grid2">
      <div class="panel"><h3>Last 7 days</h3>
        <div class="stats"><div><b>${recent.length}</b><span>answers</span></div><div><b>${minutes}</b><span>minutes</span></div><div><b>${retention == null ? '–' : pct(retention)}</b><span>recall on reviews</span></div></div>
      </div>
      <div class="panel"><h3>Weakest concepts</h3>${weakList(topics)}</div>
    </section>`;
  $('#dash-add').onclick = () => openCapture();
  $$('[data-study]').forEach((b) => (b.onclick = () => go(`#study-${b.dataset.study}`)));
  $$('[data-drill]').forEach((b) => (b.onclick = () => startDrill(b.dataset.drill.split(','))));
  $$('[data-ahead]').forEach((b) => (b.onclick = () => startAhead(b.dataset.ahead)));
}

function startAhead(topicId) {
  const q = P.aheadQueue(get('topics', topicId), 10);
  if (!q.length) return toast('No new cards left. Add knowledge and make cards first.');
  session = { topicId, queue: q, done: 0, total: q.length, revealed: false, chosen: null, shownAt: Date.now(), undo: [], stats: { again: 0, ok: 0 }, drill: true };
  go(`#study-${topicId}`);
}

/** Minutes studied per day for the last 7 days (oldest first). */
function weekMinutes(topicId) {
  const days = [];
  const t0 = P.startOfDay();
  for (let i = 6; i >= 0; i--) {
    const d = new Date(t0.getTime() - i * 86400000);
    days.push({ d, ms: 0, label: d.toLocaleDateString(undefined, { weekday: 'short' }).slice(0, 2) });
  }
  for (const r of all('reviews')) {
    if (r.topicId !== topicId) continue;
    const at = new Date(r.at).getTime();
    const day = days.find((x) => at >= x.d.getTime() && at < x.d.getTime() + 86400000);
    if (day) day.ms += r.durationMs || 0;
  }
  const max = Math.max(1, ...days.map((x) => x.ms));
  return days.map((x) => ({ ...x, min: Math.round(x.ms / 60000), h: Math.max(4, Math.round((x.ms / max) * 100)) }));
}

function nextNewSource(t) {
  const q = P.buildQueue(t);
  const first = q.map((id) => get('cards', id)).find((c) => c && isNew(c));
  if (!first) return '';
  const c = get('concepts', first.conceptId);
  const mod = c?.parentId ? get('concepts', c.parentId) : c;
  return mod ? mod.title : '';
}

function topicHero(t) {
  const p = P.topicPlan(t);
  const todo = p.dueToday + p.newToday;
  const qs = P.quizStats(P.leaves(t.id).map((l) => l.id));
  const src = p.newToday ? nextNewSource(t) : '';
  const finish = p.newPerDay && p.projectedNew ? new Date(P.startOfDay().getTime() + Math.ceil(p.projectedNew / p.newPerDay) * 86400000) : null;
  let readiness;
  if (!p.realistic) readiness = `That plan needs about ${p.minutesPerDay} min a day, more than your ${settings().dailyMaxMinutes}. ${p.earliest ? `At ${settings().dailyMaxMinutes} min the earliest realistic date is <b>${fmtDate(p.earliest)}</b>.` : 'Reviews alone already fill the time.'}`;
  else if (!t.deadline) readiness = `Set an exam date in the topic settings to get a daily plan.`;
  else if (!p.projectedNew) readiness = `Every card is introduced. Keep up with the reviews until the exam.`;
  else readiness = `${p.mastery.mastered} of ${p.mastery.leaves} concepts mastered. At ${p.newPerDay} new card${p.newPerDay === 1 ? '' : 's'} a day you are through ${finish ? `on <b>${fmtDate(finish)}</b>` : 'in time'}.`;
  const week = weekMinutes(t.id);
  return `
  <section class="hero">
    <div class="hero-main">
      <p class="hero-meta"><a href="#topic-${t.id}">${esc(t.name)}</a>${t.deadline ? ` · exam ${fmtDate(t.deadline)} · ${p.daysLeft} days left` : ''}</p>
      ${todo
        ? `<h2>${todo} card${todo === 1 ? '' : 's'}<br><span class="hl">about ${Math.max(1, p.minutesToday)} min</span></h2>
           <p class="hero-sub">${p.dueToday} review${p.dueToday === 1 ? '' : 's'} due and ${p.newToday} new${src ? ` from <b>${esc(src)}</b>` : ''}</p>`
        : `<h2>All done<br><span class="hl">for today</span></h2><p class="hero-sub">${p.newLeft ? `${p.newLeft} new cards are waiting if you want more.` : p.active ? 'Come back tomorrow for your reviews.' : 'Add knowledge to a concept to get your first cards.'}</p>`}
      <div class="row gap wrap hero-actions">
        ${todo ? `<button class="btn hero-go" data-study="${t.id}">Start studying <kbd>Space</kbd></button>` : p.newLeft ? `<button class="btn hero-go" data-ahead="${t.id}">Learn 10 more</button>` : `<a class="btn hero-go" href="#topic-${t.id}">Open skill tree</a>`}
        ${qs.questions ? `<a class="btn hero-ghost" href="#quiz-${t.id}">Quiz${qs.score == null ? '' : ` · ${pct(qs.score)}`}</a>` : ''}
        ${p.drafts ? `<a class="btn hero-ghost" href="#inbox">${p.drafts} draft${p.drafts === 1 ? '' : 's'} waiting</a>` : ''}
      </div>
    </div>
    <div class="hero-side">
      <div class="row between"><span class="hero-label">Exam readiness</span><span class="hero-pct">${pct(p.mastery.value)}</span></div>
      <div class="hero-bar"><span style="width:${Math.round(p.mastery.value * 100)}%"></span></div>
      <p>${readiness}</p>
      ${p.missingConcepts && p.projectedNew ? `<p class="hero-fine">Includes about ${Math.round(p.perConcept)} card${Math.round(p.perConcept) === 1 ? '' : 's'} for each of the ${p.missingConcepts} concept${p.missingConcepts === 1 ? '' : 's'} without cards yet.</p>` : ''}
      <div class="week" role="img" aria-label="Minutes studied in the last 7 days">${week.map((d) => `<div title="${d.min} min"><i style="height:${d.h}%"></i><span>${esc(d.label)}</span></div>`).join('')}</div>
    </div>
  </section>
  ${skillMap(t)}`;
}

/** Skill map: one column per top-level group, a tile per module with a square per concept. */
function skillMap(t) {
  const tops = P.childrenOf(t.id, null);
  if (!tops.length) return '';
  const hasKids = (n) => P.childrenOf(t.id, n.id).length > 0;
  const cols = tops.map((top) => {
    const kids = P.childrenOf(t.id, top.id);
    if (!kids.length) return { name: '', tiles: [{ node: top, leaves: [top] }] };
    if (kids.some(hasKids)) return { name: top.title, tiles: kids.map((k) => ({ node: k, leaves: P.descendantLeaves(k) })) };
    return { name: '', tiles: [{ node: top, leaves: kids }] };
  });
  const tile = ({ node, leaves }) => {
    const first = leaves.find((l) => !P.conceptMastery(l.id).mastered) || leaves[0];
    return `<a class="tile" href="#concept-${first.id}"><span class="tile-name">${esc(node.title)}</span><span class="squares">${leaves.map((l) => { const m = P.conceptMastery(l.id); return `<i title="${esc(l.title)} · ${m.empty ? 'no cards' : pct(m.value)}" style="background:${masteryColor(m.value, m.empty)}"></i>`; }).join('')}</span></a>`;
  };
  return `
  <section class="panel skillmap">
    <div class="row between wrap"><h2 class="h2">Skill map</h2>${legend()}</div>
    <div class="skill-cols" style="--cols:${Math.min(5, cols.length)}">${cols.map((c) => `<div class="skill-col">${c.name ? `<p class="col-name">${esc(c.name)}</p>` : ''}${c.tiles.map(tile).join('')}</div>`).join('')}</div>
    <div class="skill-compact">${cols.map((c) => {
      const ls = c.tiles.flatMap((x) => x.leaves);
      const v = ls.reduce((a, l) => a + P.conceptMastery(l.id).value, 0) / (ls.length || 1);
      const first = ls.find((l) => !P.conceptMastery(l.id).mastered) || ls[0];
      return `<a class="compact-row" href="${c.tiles.length > 1 || c.name ? `#topic-${t.id}` : `#concept-${first.id}`}"><span class="row between"><span class="tile-name">${esc(c.name || c.tiles[0].node.title)}</span><span class="sub">${pct(v)}</span></span><span class="squares">${ls.map((l) => { const m = P.conceptMastery(l.id); return `<i style="background:${masteryColor(m.value, m.empty)}"></i>`; }).join('')}</span></a>`;
    }).join('')}</div>
  </section>`;
}

function legend() {
  return `<p class="legend"><span><i style="background:var(--empty)"></i>no cards</span><span><i style="background:var(--m1)"></i>learning</span><span><i style="background:var(--m2)"></i>getting there</span><span><i style="background:var(--m3)"></i>mastered</span></p>`;
}

function weakList(topics) {
  const rows = topics.flatMap((t) => P.weakestConcepts(t.id, 6));
  if (!rows.length) return `<p class="sub">Shows up once you have reviewed some cards.</p>`;
  rows.sort((a, b) => a.m.value - b.m.value);
  const top = rows.slice(0, 5);
  return `<ul class="weak">${top.map(({ c, m }) => `<li><a href="#concept-${c.id}">${esc(c.title)}</a>${bar(m.value)}<span class="num">${pct(m.value)}</span></li>`).join('')}</ul>
    <button class="btn" data-drill="${top.map((x) => x.c.id).join(',')}">Drill these ${top.length}</button>`;
}

function renderWelcome() {
  const inSixWeeks = new Date(Date.now() + 42 * 86400000).toISOString().slice(0, 10);
  view().innerHTML = `
    ${helperBanner()}
    <div class="welcome">
      <h1>Learn any topic to mastery</h1>
      <p class="sub">Build a skill tree, collect material per concept, turn it into cards, and let a daily plan carry you to your deadline.</p>
      <div class="panel">
        <h2>Start with PL-300</h2>
        <p>Creates the full Microsoft Learn course as your skill tree: 5 learning paths, 22 modules, every unit as a concept, linked to its page.</p>
        <form id="pl300" class="row wrap gap">
          <label>Exam date <input type="date" name="deadline" value="${inSixWeeks}" required></label>
          <button class="btn primary">Create PL-300 topic</button>
        </form>
      </div>
      <p class="sub">Or <a href="#new">create your own topic</a> from an outline.</p>
      ${AI.aiReady() ? '' : `<p class="sub">Tip: add your Claude API key in <a href="#settings">Settings</a> so the AI can write notes and cards.</p>`}
    </div>`;
  $('#pl300').onsubmit = async (e) => {
    e.preventDefault();
    const t = await M.createPl300Topic(new FormData(e.target).get('deadline'));
    toast('PL-300 skill tree created');
    go(`#topic-${t.id}`);
  };
}

// =====================================================================
// New topic
// =====================================================================
function renderNewTopic() {
  const hasPl = all('topics').some((t) => t.name === 'PL-300 Power BI Data Analyst');
  view().innerHTML = `
    <header class="page-head"><h1>New topic</h1></header>
    ${hasPl ? '' : `<div class="panel"><div class="row between wrap"><div><h3>PL-300 template</h3><p class="sub">The full Microsoft Learn course as a ready-made skill tree.</p></div><button class="btn" id="use-pl">Use template</button></div></div>`}
    <form class="panel form" id="new-topic">
      <label>Name <input name="name" required placeholder="e.g. IFRS 16 Leases" autofocus></label>
      <label>Goal <input name="goal" placeholder="e.g. Explain and apply IFRS 16 in a case interview"></label>
      <label>Deadline <input type="date" name="deadline"></label>
      <label>Outline <span class="hint">One concept per line. Indent with spaces or tabs, or use Markdown headings and bullets. Leave empty to build the tree by hand.</span>
        <textarea name="outline" rows="12" placeholder="# Recognition\n- Definition of a lease\n- Lease term\n# Measurement\n- Lease liability\n  - Discount rate\n- Right-of-use asset"></textarea></label>
      <div class="row end"><button class="btn primary">Create topic</button></div>
    </form>`;
  $('#use-pl') && ($('#use-pl').onclick = async () => {
    const t = await M.createPl300Topic('');
    toast('PL-300 skill tree created. Set the exam date in the topic.');
    go(`#topic-${t.id}`);
  });
  $('#new-topic').onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    const t = await M.createTopicFromOutline(f);
    go(`#topic-${t.id}`);
  };
}

// =====================================================================
// Topic / skill tree
// =====================================================================
const collapsed = new Set(JSON.parse(localStorage.getItem('collapsed') || '[]'));
const saveCollapsed = () => { try { localStorage.setItem('collapsed', JSON.stringify([...collapsed])); } catch { /* ignore */ } };
let editTree = false;

function renderTopic(id) {
  const t = get('topics', id);
  if (!t) return go('#today');
  const p = P.topicPlan(t);
  const tree = P.flatTree(t.id);
  const kids = new Set(tree.filter((x) => x.node.parentId).map((x) => x.node.parentId));
  const hidden = new Set();
  for (const { node } of tree) if (collapsed.has(node.parentId) || hidden.has(node.parentId)) hidden.add(node.id);

  const rows = tree.filter(({ node }) => !hidden.has(node.id)).map(({ node, depth }) => {
    const isGroup = kids.has(node.id);
    const snippets = all('snippets').filter((s) => s.conceptId === node.id).length;
    const cards = all('cards').filter((c) => c.conceptId === node.id && c.status !== 'suspended' && P.isKnowledge(c));
    const m = isGroup ? P.nodeMastery(node) : P.conceptMastery(node.id);
    const editBtns = editTree ? `<span class="tree-edit">
        <button class="icon" title="Move up" data-move="${node.id}" data-dir="-1">↑</button>
        <button class="icon" title="Move down" data-move="${node.id}" data-dir="1">↓</button>
        <button class="icon" title="Rename" data-rename="${node.id}">✎</button>
        <button class="icon" title="Add concept inside" data-addchild="${node.id}">＋</button>
        <button class="icon danger" title="Delete" data-delete="${node.id}">✕</button></span>` : '';
    if (isGroup) {
      const open = !collapsed.has(node.id);
      const leafCount = P.descendantLeaves(node).length;
      return `<div class="tree-row group d${Math.min(depth, 3)}" style="--depth:${depth}">
        <button class="twisty" data-toggle="${node.id}" aria-label="${open ? 'Collapse' : 'Expand'}">${open ? '▾' : '▸'}</button>
        <span class="t-title">${esc(node.title)}</span>
        <span class="t-meta">${m.mastered}/${leafCount} mastered${m.empty ? ` · ${m.empty} without cards` : ''}</span>
        ${bar(m.value)}<span class="num">${pct(m.value)}</span>
        ${editTree ? editBtns : `<span class="t-actions">${depth > 0 ? `<button class="btn small ghost" data-genmod="${node.id}" title="Generate draft cards for every concept in this module that has no cards yet">Cards for module</button>` : ''}${canFetchPages() && P.descendantLeaves(node).some((l) => l.url) && depth > 0 ? `<button class="btn small ghost" data-importmod="${node.id}" title="Fetch the text of every unit page in this module">Import units</button>` : ''}${node.url ? `<a class="btn small ghost" href="${esc(node.url)}" target="_blank" rel="noopener">Learn ↗</a>` : ''}</span>`}</div>`;
    }
    return `<div class="tree-row leaf" style="--depth:${depth}">
      <span class="dot" style="background:${masteryColor(m.value, m.empty)}"></span>
      <a class="t-title" href="#concept-${node.id}">${esc(node.title)}</a>
      <span class="t-meta">${node.note ? '<span title="has a note">📝</span>' : ''}${snippets ? `<span title="material">◆ ${snippets}</span>` : ''}<span title="cards">▢ ${cards.length}</span></span>
      ${bar(m.value, m.empty)}<span class="num">${m.empty ? '–' : pct(m.value)}</span>
      ${editBtns}</div>`;
  }).join('');

  view().innerHTML = `
    ${helperBanner()}
    <header class="page-head">
      <div><p class="eyebrow">Topic</p><h1>${esc(t.name)}</h1><p class="sub">${esc(t.goal || '')}</p></div>
      <div class="row gap wrap">
        <button class="btn" id="edit-topic">Topic settings</button>
        <button class="btn ${editTree ? 'primary' : ''}" id="edit-tree">${editTree ? 'Done editing' : 'Edit tree'}</button>
        <a class="btn" href="#quiz-${t.id}">Quiz</a>
        <button class="btn primary" id="study" ${p.dueToday + p.newToday ? '' : 'disabled'}>Study · ${p.dueToday + p.newToday}</button>
      </div>
    </header>
    <div class="panel">
      <div class="mastery-line"><div class="big-pct">${pct(p.mastery.value)}</div>
        <div class="grow">${bar(p.mastery.value)}<p class="sub">${p.mastery.mastered} of ${p.mastery.leaves} concepts mastered · ${p.active} cards · ${t.deadline ? `exam ${fmtDate(t.deadline)}` : 'no exam date'}</p></div>${legend()}</div>
    </div>
    <div class="panel tree">
      <div class="row between"><h3>Skill tree</h3><div class="row gap"><button class="btn small ghost" id="expand-all">Expand all</button><button class="btn small ghost" id="collapse-all">Collapse all</button>${editTree ? '<button class="btn small" id="add-root">＋ Top-level node</button>' : ''}</div></div>
      ${rows || '<p class="sub">The tree is empty. Click "Edit tree" to add concepts.</p>'}
    </div>`;

  $('#study').onclick = () => go(`#study-${t.id}`);
  $('#edit-tree').onclick = () => { editTree = !editTree; rerender(); };
  $('#edit-topic').onclick = () => editTopicModal(t);
  $('#expand-all').onclick = () => { tree.forEach((x) => collapsed.delete(x.node.id)); saveCollapsed(); rerender(); };
  $('#collapse-all').onclick = () => { tree.filter((x) => x.depth === 0).forEach((x) => collapsed.add(x.node.id)); saveCollapsed(); rerender(); };
  $('#add-root') && ($('#add-root').onclick = async () => { const n = await promptBox('New top-level node', '', { ok: 'Add' }); if (n) { await M.addConcept(t.id, null, n.trim()); rerender(); } });
  $$('[data-toggle]').forEach((b) => (b.onclick = () => { const k = b.dataset.toggle; collapsed.has(k) ? collapsed.delete(k) : collapsed.add(k); saveCollapsed(); rerender(); }));
  $$('[data-move]').forEach((b) => (b.onclick = async () => { await M.moveConcept(b.dataset.move, Number(b.dataset.dir)); rerender(); }));
  $$('[data-rename]').forEach((b) => (b.onclick = async () => { const c = get('concepts', b.dataset.rename); const n = await promptBox('Rename', c.title); if (n) { await M.renameConcept(c.id, n.trim()); rerender(); } }));
  $$('[data-addchild]').forEach((b) => (b.onclick = async () => { const n = await promptBox('New concept', '', { ok: 'Add' }); if (n) { await M.addConcept(t.id, b.dataset.addchild, n.trim()); collapsed.delete(b.dataset.addchild); rerender(); } }));
  $$('[data-delete]').forEach((b) => (b.onclick = async () => {
    const c = get('concepts', b.dataset.delete);
    const n = P.descendantLeaves(c).length;
    if (await confirmBox(`Delete "${c.title}"${n > 1 ? ` and the ${n} concepts inside it` : ''}, with all its material and cards?`)) { await M.deleteConcept(c.id); rerender(); }
  }));
  $$('[data-genmod]').forEach((b) => (b.onclick = () => generateForModule(get('concepts', b.dataset.genmod), b)));
  $$('[data-importmod]').forEach((b) => (b.onclick = () => importModuleUnits(get('concepts', b.dataset.importmod), b)));
}

function editTopicModal(t) {
  const card = modal(`
    <h2>Topic settings</h2>
    <form class="form" id="tf">
      <label>Name <input name="name" value="${esc(t.name)}" required></label>
      <label>Goal <input name="goal" value="${esc(t.goal || '')}"></label>
      <label>Deadline <input type="date" name="deadline" value="${esc(t.deadline || '')}"></label>
      <div class="row between"><button type="button" class="btn danger ghost" id="del-topic">Delete topic</button><div class="row gap"><button type="button" class="btn ghost" id="cancel">Cancel</button><button class="btn primary">Save</button></div></div>
    </form>`);
  $('#cancel', card).onclick = closeModal;
  $('#tf', card).onsubmit = async (e) => { e.preventDefault(); await M.updateTopic(t.id, Object.fromEntries(new FormData(e.target))); closeModal(); rerender(); };
  $('#del-topic', card).onclick = async () => {
    if (await confirmBox(`Delete "${t.name}" with all concepts, material, cards and history? This cannot be undone.`)) { await M.deleteTopic(t.id); go('#today'); }
  };
}

async function importModuleUnits(mod, btn) {
  const targets = P.descendantLeaves(mod).filter((l) => l.url && !all('snippets').some((s) => s.conceptId === l.id && s.url === l.url));
  if (!targets.length) return toast('All unit pages of this module are already imported.');
  busy(btn, true, `0/${targets.length}`);
  let ok = 0;
  for (const [i, leaf] of targets.entries()) {
    btn.innerHTML = `<span class="spin"></span>${i + 1}/${targets.length}`;
    try { await importUrlInto(leaf, leaf.url); ok++; } catch (e) { toast(`${leaf.title}: ${e.message}`, { type: 'error' }); }
  }
  busy(btn, false);
  toast(`Imported ${ok} unit pages into ${mod.title}`, { type: 'ok' });
  rerender();
}

async function importUrlInto(concept, url) {
  const page = await fetchPage(url);
  return M.addSnippet({ topicId: concept.topicId, conceptId: concept.id, kind: 'link', url, title: page.title.replace(/ - Training \| Microsoft Learn$/, ''), text: page.text });
}

async function generateForModule(mod, btn) {
  if (!AI.aiReady()) return toast('Set up an AI provider in Settings first.', { type: 'error' });
  const targets = P.descendantLeaves(mod).filter((l) => !all('cards').some((c) => c.conceptId === l.id && P.isKnowledge(c)));
  if (!targets.length) return toast('Every concept in this module already has cards.');
  if (!(await confirmBox(`Make draft cards for the ${targets.length} concepts without cards, each at its own depth (Core = 1 card)? They go to the Inbox for your approval.`, { ok: 'Make drafts', danger: false }))) return;
  busy(btn, true);
  let made = 0;
  for (const [i, leaf] of targets.entries()) {
    btn.innerHTML = `<span class="spin"></span>${i + 1}/${targets.length}`;
    try { made += (await draftsFor(leaf)).length; } catch (e) { toast(`${leaf.title}: ${e.message}`, { type: 'error', ms: 6000 }); if (e instanceof AI.AIError && /key|reach|provider|allowed|available/i.test(e.message)) break; }
  }
  busy(btn, false);
  toast(`${made} draft cards are waiting in the Inbox`, { type: 'ok', ms: 8000, action: { label: 'Open Inbox', run: () => go('#inbox') } });
  rerender();
}

async function draftsFor(concept) {
  const topic = get('topics', concept.topicId);
  const snippets = all('snippets').filter((s) => s.conceptId === concept.id);
  const text = snippets.map((s) => s.text).filter(Boolean).join('\n\n');
  const images = snippets.flatMap((s) => s.images || []).slice(0, 4);
  const existing = all('cards').filter((c) => c.conceptId === concept.id && P.isKnowledge(c)).map((c) => c.front);
  const cards = await AI.makeCards({ topic, path: P.pathOf(concept), concept, text, images, depth: concept.depth || 'core', existing });
  return M.addDrafts(concept, cards.map((c) => ({ ...c, sourceIds: snippets.map((s) => s.id) })));
}

// =====================================================================
// Concept page
// =====================================================================
let editingNote = false;

function renderConcept(id) {
  const c = get('concepts', id);
  if (!c) return go('#today');
  const t = get('topics', c.topicId);
  const path = P.pathOf(c);
  const snippets = all('snippets').filter((s) => s.conceptId === id).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const all_ = P.cardsOfConcept(id).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const cards = all_.filter(P.isKnowledge);
  const quizQs = all_.filter(P.isQuiz);
  const m = P.conceptMastery(id);
  const leaves = P.leaves(c.topicId);
  const idx = leaves.findIndex((l) => l.id === id);
  const prev = leaves[idx - 1], next = leaves[idx + 1];

  view().innerHTML = `
    <nav class="crumbs"><a href="#topic-${t.id}">${esc(t.name)}</a>${path.slice(0, -1).map((p) => ` › <span>${esc(p)}</span>`).join('')}</nav>
    <header class="page-head">
      <div><h1>${esc(c.title)}</h1>
        <div class="chips">
          <span class="chip blue">${m.empty ? 'No cards yet' : `${pct(m.value)} mastery${m.mastered ? ' · mastered' : ''}`}</span>
          ${m.cards ? `<span class="chip">${m.cards} card${m.cards === 1 ? '' : 's'} · ${m.seen} learned</span>` : ''}
          <span class="chip">Depth: ${esc((AI.DEPTHS[c.depth || 'core'] || AI.DEPTHS.core).label)}</span>
        </div></div>
      <div class="row gap wrap">
        ${c.url ? `<a class="btn" href="${esc(c.url)}" target="_blank" rel="noopener">Read on Learn ↗</a>` : ''}
        ${m.cards ? `<button class="btn dark" id="drill">Drill this concept</button>` : ''}
      </div>
    </header>

    <section class="compose-grid">
      <div class="panel">
        <div class="row between wrap"><h2 class="h2">Add knowledge</h2>
          ${c.url && canFetchPages() ? `<button class="btn small ghost" id="import-unit" title="Puts the unit's text into the box so you can cut it down to what matters">Load unit text from Learn</button>` : ''}</div>
        <div id="composer"></div>
      </div>
      <div id="suggest" class="suggest-panel"></div>
    </section>

    <section class="cards-section">
      <div class="row between wrap"><h2 class="h2">Knowledge cards <span class="count">${cards.length}</span></h2>
        <button class="btn small" id="add-card">＋ Card by hand</button></div>
      ${cards.length ? `<div class="card-grid">${cards.map(cardRow).join('')}</div>` : `<p class="sub">No cards yet. They appear here as soon as you save them.</p>`}
    </section>

    ${quizQs.length ? `<details class="panel fold"><summary><h3>Quiz questions <span class="count">${quizQs.length}</span></h3><span class="sub">Practised in quiz mode, not in daily reviews</span></summary><div class="card-grid">${quizQs.map(cardRow).join('')}</div></details>` : ''}

    <details class="panel fold" ${snippets.length && !cards.length ? 'open' : ''}><summary><h3>Saved material <span class="count">${snippets.length}</span></h3><span class="sub">What your cards were made from</span></summary>
      ${snippets.length ? snippets.map(snippetHtml).join('') : '<p class="sub">Nothing saved yet.</p>'}
    </details>

    <details class="panel fold" ${editingNote ? 'open' : ''}><summary><h3>Summary note <span class="count">optional</span></h3><span class="sub">${c.note ? 'Written' : 'Only if a topic needs an overview'}</span></summary>
      <div class="row end gap">
        ${editingNote ? '' : `<button class="btn small" id="edit-note">${c.note ? 'Edit' : 'Write by hand'}</button>`}
        ${editingNote ? '' : `<button class="btn small" id="distill" ${AI.aiReady() && snippets.length ? '' : 'disabled title="Needs saved material and AI"'}>${c.note ? 'Rewrite with AI' : 'Summarize material with AI'}</button>`}
      </div>
      ${editingNote
        ? `<textarea id="note-text" rows="12" class="mono">${esc(c.note || '')}</textarea><div class="row end gap"><button class="btn ghost" id="note-cancel">Cancel</button><button class="btn primary" id="note-save">Save note</button></div>`
        : c.note ? `<div class="md note">${md(c.note)}</div>` : ''}
    </details>

    <nav class="row between pager">${prev ? `<a href="#concept-${prev.id}">← ${esc(prev.title)}</a>` : '<span></span>'}${next ? `<a href="#concept-${next.id}">${esc(next.title)} →</a>` : '<span></span>'}</nav>`;

  const comp = mountComposer($('#composer'), { topicId: c.topicId, conceptId: id, previewEl: $('#suggest'), onSaved: () => rerender() });
  $('#import-unit') && ($('#import-unit').onclick = async (e) => {
    busy(e.target, true, 'Loading…');
    try {
      const page = await fetchPage(c.url);
      comp.setText(page.text, page.title.replace(/ - Training \| Microsoft Learn$/, ''), c.url);
      toast('Unit text loaded. Delete what you do not need, then make cards.');
    } catch (err) { toast(err.message, { type: 'error', ms: 7000 }); }
    busy(e.target, false);
  });
  $('#drill') && ($('#drill').onclick = () => startDrill([id]));
  $('#edit-note') && ($('#edit-note').onclick = () => { editingNote = true; rerender(); });
  $('#note-cancel') && ($('#note-cancel').onclick = () => { editingNote = false; rerender(); });
  $('#note-save') && ($('#note-save').onclick = async () => { await M.saveNote(id, $('#note-text').value); editingNote = false; rerender(); });
  $('#distill') && ($('#distill').onclick = async (e) => {
    busy(e.target, true, 'Writing…');
    try {
      const note = await AI.distillNote({ topic: t, path, concept: c, note: c.note, snippets });
      await M.saveNote(id, note);
      rerender();
    } catch (err) { busy(e.target, false); toast(err.message, { type: 'error', ms: 7000 }); }
  });
  $('#add-card').onclick = () => cardEditor({ concept: c });
  bindSnippetActions();
  bindCardActions();
}

// =====================================================================
// Composer: paste material, pick a depth, make 1 card or a few, review, save
// =====================================================================
function depthSeg(depth) {
  const count = (d) => (d.range[0] === d.range[1] ? `${d.range[0]} card` : `${d.range[0]} to ${d.range[1]} cards`);
  return `<div class="depth-tiles" role="radiogroup" aria-label="Depth">${Object.entries(AI.DEPTHS).map(([k, d]) => `<label><input type="radio" name="depth" value="${k}" ${k === depth ? 'checked' : ''}><b>${d.label}</b><span class="dt-count">${count(d)}</span><span class="dt-hint">${esc(d.hint)}</span></label>`).join('')}</div>`;
}

/**
 * Mounts the composer into el. opts: { topicId, conceptId, pickConcept, onSaved }
 * Returns { setText(text, title, url) }.
 */
function mountComposer(el, { topicId, conceptId = '', pickConcept = false, previewEl = null, onSaved }) {
  const topics = all('topics');
  let tId = topicId || topics[0]?.id;
  let images = [];
  let source = { title: '', url: '' };
  let candidates = [];
  const conceptOf = () => get('concepts', pickConcept ? $('#cmp-concept', el)?.value : conceptId);
  const depthOf = (c) => c?.depth || 'core';

  el.innerHTML = `
    <div class="composer">
      <label class="field">What you want to keep<textarea name="text" rows="6" placeholder="Paste a few sentences, a table, a screenshot or a link…"></textarea></label>
      <div class="thumbs" data-imgs></div>
      <div class="row gap link-row"><input type="url" name="link" placeholder="Or paste a link to a page…" ${canFetchPages() ? '' : `disabled title="${isArtifact() ? 'Needs the Parallel Search connector' : isWeb() ? 'Needs your Claude API key (Settings)' : 'Needs the local helper'}"`}><button type="button" class="btn" data-load ${canFetchPages() ? '' : 'disabled'}>Load page</button></div>
      <p class="sub" data-source></p>
      ${pickConcept ? `<div class="row gap wrap">
        ${topics.length > 1 ? `<label>Topic <select id="cmp-topic">${topics.map((t) => `<option value="${t.id}" ${t.id === tId ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>` : ''}
        <label class="grow">Concept <span id="cmp-slot">${conceptSelect(tId, conceptId, 'cmp-concept')}</span></label>
        <button type="button" class="btn ghost small" data-suggest ${AI.aiReady() ? '' : 'disabled'}>✦ Suggest concept</button>
      </div><p class="sub" data-reason></p>` : ''}
      <fieldset class="depth"><legend>Depth</legend>${depthSeg(depthOf(conceptOf()))}</fieldset>
      <div class="compose-actions">
        <button type="button" class="btn link-btn" data-only>Save as material only</button>
        <button type="button" class="btn outline" data-one ${AI.aiReady() ? '' : 'disabled title="Set up AI in Settings"'}>Make 1 card</button>
        <button type="button" class="btn primary" data-batch ${AI.aiReady() ? '' : 'disabled title="Set up AI in Settings"'}>Make cards</button>
      </div>
      <p class="hint" data-hint hidden></p>
      ${previewEl ? '' : '<div data-preview></div>'}
    </div>`;
  const ta = $('textarea', el);
  const hint = () => {
    const d = AI.DEPTHS[$('input[name=depth]:checked', el).value];
    $('[data-hint]', el).textContent = d.hint;
  };
  hint();
  setTimeout(() => renderPreview(), 0);
  const renderImgs = () => {
    $('[data-imgs]', el).innerHTML = images.map((src, i) => `<span class="thumb"><img src="${esc(src)}" alt="pasted image"><button type="button" data-rm="${i}" title="Remove">✕</button></span>`).join('');
    $$('[data-rm]', el).forEach((b) => (b.onclick = () => { images.splice(Number(b.dataset.rm), 1); renderImgs(); }));
  };
  attachSmartPaste(ta, (src) => { images.push(src); renderImgs(); });
  el.addEventListener('change', async (e) => {
    if (e.target.name === 'depth') {
      hint();
      const c = conceptOf();
      if (c && c.depth !== e.target.value) await M.setDepth(c.id, e.target.value);
    }
    if (e.target.id === 'cmp-topic') { tId = e.target.value; $('#cmp-slot', el).innerHTML = conceptSelect(tId, '', 'cmp-concept'); }
    if (e.target.id === 'cmp-concept') { const c = conceptOf(); if (c) { $(`input[name=depth][value=${depthOf(c)}]`, el).checked = true; hint(); } }
  });
  $('[data-suggest]', el) && ($('[data-suggest]', el).onclick = async (e) => {
    if (!ta.value.trim() && !images.length) return toast('Paste some material first.');
    busy(e.target, true, 'Thinking…');
    try {
      const list = P.leaves(tId).map((c) => ({ id: c.id, path: P.pathOf(c).join(' > ') }));
      const hit = await AI.routeSnippet({ topic: get('topics', tId), text: ta.value, images, concepts: list });
      if (hit) { $('#cmp-concept', el).value = hit.conceptId; el.dispatchEvent(new Event('change')); $('[data-reason]', el).textContent = `Suggested: ${get('concepts', hit.conceptId).title}. ${hit.reason}`; const c = conceptOf(); $(`input[name=depth][value=${depthOf(c)}]`, el).checked = true; hint(); }
      else toast('No good match. Pick the concept by hand.');
    } catch (err) { toast(err.message, { type: 'error' }); }
    busy(e.target, false);
  });

  const linkIn = $('input[name=link]', el);
  const isUrl = (v) => /^https?:\/\/\S+$/i.test(v.trim());
  const loadLink = async (url, btn) => {
    if (!canFetchPages()) { toast(isArtifact() ? 'Loading links needs the Parallel Search connector. Add it in claude.ai Settings → Connectors.' : isWeb() ? 'Loading links needs your Claude API key. Add it in Settings.' : 'Loading links needs the local helper (start.command).', { type: 'error', ms: 7000 }); return false; }
    busy(btn, true, 'Loading…');
    try {
      const page = await fetchPage(url.trim());
      ta.value = page.text;
      source = { title: page.title.replace(/ - Training \| Microsoft Learn$/, ''), url: url.trim() };
      linkIn.value = '';
      $('[data-source]', el).innerHTML = `Loaded <a href="${esc(source.url)}" target="_blank" rel="noopener">${esc(source.title)}</a> · ${page.text.length.toLocaleString()} characters${page.text.length > 3000 ? '. Cut it down to what matters, or make cards from all of it.' : ''}`;
      ta.scrollTop = 0;
      return true;
    } catch (err) { toast(err.message, { type: 'error', ms: 7000 }); return false; }
    finally { busy(btn, false); }
  };
  $('[data-load]', el).onclick = (e) => { if (!isUrl(linkIn.value)) return toast('Paste a full link starting with https://', { type: 'error' }); loadLink(linkIn.value, e.target); };
  linkIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('[data-load]', el).click(); } });

  const needConcept = () => { const c = conceptOf(); if (!c) toast('Choose a concept first.', { type: 'error' }); return c; };
  const needText = () => { if (!ta.value.trim() && !images.length) { toast('Paste some material first.', { type: 'error' }); return false; } return true; };

  const saveMaterial = async (c) => {
    if (!ta.value.trim() && !images.length) return null;
    const stored = await Promise.all(images.map(saveImage));
    return M.addSnippet({ topicId: c.topicId, conceptId: c.id, kind: source.url ? 'link' : 'text', url: source.url, title: source.title, text: ta.value.trim(), images: stored });
  };
  const reset = () => { ta.value = ''; images = []; source = { title: '', url: '' }; candidates = []; renderImgs(); renderPreview(); $('[data-source]', el).textContent = ''; };

  const make = async (btn, exactly) => {
    const c = needConcept(); if (!c || !needText()) return;
    if (isUrl(ta.value) && !images.length && !(await loadLink(ta.value, btn))) return;
    const depth = $('input[name=depth]:checked', el).value;
    busy(btn, true, 'Writing…');
    try {
      const existing = all('cards').filter((x) => x.conceptId === c.id && P.isKnowledge(x)).map((x) => x.front);
      candidates = await AI.makeCards({ topic: get('topics', c.topicId), path: P.pathOf(c), concept: c, text: ta.value, images, depth, exactly, existing });
      if (!candidates.length) toast('No card came back. Try again or add more material.', { type: 'error' });
      renderPreview();
    } catch (err) { toast(err.message, { type: 'error', ms: 7000 }); }
    busy(btn, false);
  };

  const renderPreview = () => {
    const box = previewEl || $('[data-preview]', el);
    if (!candidates.length) {
      box.innerHTML = previewEl ? `<div class="preview empty"><h2 class="h2">Suggested cards</h2><p class="sub">Paste what you want to keep, pick a depth and press <b>Make 1 card</b> or <b>Make cards</b>. The suggestions show up here for you to check before saving.</p></div>` : '';
      return;
    }
    const depthLabel = (AI.DEPTHS[$('input[name=depth]:checked', el)?.value] || AI.DEPTHS.core).label;
    box.innerHTML = `<div class="preview">
      <div class="row between"><h2 class="h2">Suggested card${candidates.length === 1 ? '' : 's'}</h2><span class="sub">${depthLabel} · ${candidates.length}</span></div>
      <p class="sub">${candidates.length === 1 ? 'Check the card, edit it if needed, then save.' : 'Untick what you do not want, edit if needed, then save.'}</p>
      ${candidates.map((cd, i) => `<div class="cand">
        ${candidates.length > 1 ? `<input type="checkbox" data-pick="${i}" checked aria-label="Keep card ${i + 1}">` : ''}
        <div class="cand-body"><textarea data-front="${i}" rows="2" aria-label="Front">${esc(cd.front)}</textarea><textarea data-back="${i}" rows="${Math.min(8, Math.max(2, cd.back.split('\n').length + 1))}" aria-label="Back">${esc(cd.back)}</textarea></div></div>`).join('')}
      <div class="row between wrap gap"><label class="check"><input type="checkbox" data-keep checked> Also keep the pasted text as material</label>
        <div class="row gap"><button type="button" class="btn ghost" data-discard>Discard</button><button type="button" class="btn dark" data-save>Save ${candidates.length === 1 ? 'card' : `${candidates.length} cards`}</button></div></div></div>`;
    const count = () => { const n = candidates.length === 1 ? 1 : $$('[data-pick]:checked', box).length; $('[data-save]', box).textContent = `Save ${n === 1 ? 'card' : `${n} cards`}`; $('[data-save]', box).disabled = !n; };
    $$('[data-pick]', box).forEach((cb) => (cb.onchange = count));
    $('[data-discard]', box).onclick = () => { candidates = []; renderPreview(); };
    $('[data-save]', box).onclick = async (e) => {
      const c = needConcept(); if (!c) return;
      const picked = candidates.map((cd, i) => ({ type: 'flashcard', front: $(`[data-front="${i}"]`, box).value.trim(), back: $(`[data-back="${i}"]`, box).value.trim(), keep: candidates.length === 1 || $(`[data-pick="${i}"]`, box).checked }))
        .filter((x) => x.keep && x.front && x.back);
      if (!picked.length) return;
      busy(e.target, true, 'Saving…');
      try {
        const snip = $('[data-keep]', box).checked ? await saveMaterial(c) : null;
        await M.addCards(c, picked, { sourceIds: snip ? [snip.id] : [] });
        toast(`${picked.length} card${picked.length > 1 ? 's' : ''} added to ${c.title}`, { type: 'ok' });
        reset();
        onSaved?.(c);
      } catch (err) { busy(e.target, false); toast(err.message, { type: 'error' }); }
    };
    count();
    $('textarea', box)?.focus();
  };

  $('[data-one]', el).onclick = (e) => make(e.target, 1);
  $('[data-batch]', el).onclick = (e) => make(e.target, 0);
  $('[data-only]', el).onclick = async (e) => {
    const c = needConcept(); if (!c || !needText()) return;
    busy(e.target, true, 'Saving…');
    try { await saveMaterial(c); toast(`Saved to ${c.title}`, { type: 'ok' }); reset(); onSaved?.(c); }
    catch (err) { toast(err.message, { type: 'error' }); }
    busy(e.target, false);
  };
  setTimeout(() => ta.focus(), 30);
  return {
    setText(text, title = '', url = '') { ta.value = text; source = { title, url }; $('[data-source]', el).textContent = title ? `Loaded ${title}. Cut it down to what matters, or make cards from all of it.` : ''; ta.focus(); ta.setSelectionRange(0, 0); ta.scrollTop = 0; },
  };
}

function snippetHtml(s) {
  const preview = (s.text || '').slice(0, 600);
  return `<details class="snippet">
    <summary><span class="kind ${s.kind}">${s.kind === 'link' ? 'page' : s.images?.length && !s.text ? 'image' : 'text'}</span>
      <span class="ellipsis">${esc(s.title || preview.split('\n')[0] || 'Untitled')}</span>
      <span class="sub">${fmtDate(s.createdAt)} · ${(s.text || '').length.toLocaleString()} chars${s.images?.length ? ` · ${s.images.length} image${s.images.length > 1 ? 's' : ''}` : ''}</span></summary>
    ${s.url ? `<p class="sub"><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.url)}</a></p>` : ''}
    ${s.images?.length ? `<div class="thumbs">${s.images.map((src) => `<img src="${esc(src)}" alt="pasted image" loading="lazy">`).join('')}</div>` : ''}
    ${s.text ? `<div class="md snippet-body">${md(s.text)}</div>` : ''}
    <div class="row end gap"><button class="btn small ghost" data-move-snip="${s.id}">Move to…</button><button class="btn small ghost danger" data-del-snip="${s.id}">Delete</button></div>
  </details>`;
}

function bindSnippetActions() {
  $$('[data-del-snip]').forEach((b) => (b.onclick = async () => { if (await confirmBox('Delete this material?')) { await M.deleteSnippet(b.dataset.delSnip); rerender(); } }));
  $$('[data-move-snip]').forEach((b) => (b.onclick = () => {
    const s = get('snippets', b.dataset.moveSnip);
    const card = modal(`<h2>Move material</h2><label>To concept ${conceptSelect(s.topicId, s.conceptId, 'mv')}</label><div class="row end gap"><button class="btn ghost" id="c">Cancel</button><button class="btn primary" id="ok">Move</button></div>`);
    $('#c', card).onclick = closeModal;
    $('#ok', card).onclick = async () => { await M.moveSnippet(s.id, $('#mv', card).value); closeModal(); toast('Moved'); rerender(); };
  }));
}

function cardFaceHtml(c) {
  if (c.type === 'mc') return `<div class="md card-q">${md(c.front)}</div><ol class="opts">${c.options.map((o, i) => `<li class="${i === c.correct ? 'right' : ''}">${esc(o)}</li>`).join('')}</ol>${c.explanation ? `<div class="sub md">${md(c.explanation)}</div>` : ''}`;
  return `<div class="md card-q">${md(c.front)}</div>${c.image ? `<img class="card-img" src="${esc(c.image)}" alt="">` : ''}<div class="md card-a">${md(c.back)}</div>`;
}

function cardRow(c) {
  const r = recall(c.srs);
  let chip, meta = '';
  if (c.status === 'draft') chip = '<span class="chip yellow">Draft</span>';
  else if (c.status === 'suspended') chip = '<span class="chip">Suspended</span>';
  else if (P.isQuiz(c)) { chip = '<span class="chip">Quiz</span>'; meta = c.quiz?.n ? `${c.quiz.right} of ${c.quiz.n} right` : 'not answered yet'; }
  else if (isNew(c)) { chip = '<span class="chip yellow">New</span>'; meta = 'not studied yet'; }
  else { chip = '<span class="chip blue">Learned</span>'; meta = `${pct(r)} · ${relDue(c.srs.due)}`; }
  const aiOnly = c.origin === 'ai' && !c.sourceIds?.length && !P.isQuiz(c);
  return `<article class="card-row ${c.status}">
    <div class="card-top">${chip}${aiOnly ? '<span class="chip" title="No material was used, the AI wrote this from its own knowledge">AI knowledge</span>' : ''}<span class="grow"></span><span class="sub">${meta}</span></div>
    <div class="card-body">${cardFaceHtml(c)}</div>
    <div class="card-actions">
      ${c.status === 'draft' ? `<button class="btn small primary" data-accept="${c.id}">Accept</button>` : ''}
      <button class="linkish" data-edit-card="${c.id}">Edit</button>
      ${c.status !== 'draft' && (P.isQuiz(c) ? c.quiz?.n : !isNew(c)) ? `<button class="linkish muted" data-reset="${c.id}" title="Forget all answers to this card and start it as new">Reset</button>` : ''}
      ${c.status !== 'draft' ? `<button class="linkish muted" data-suspend="${c.id}">${c.status === 'suspended' ? 'Unsuspend' : 'Suspend'}</button>` : ''}
      <button class="linkish danger" data-del-card="${c.id}">Delete</button>
    </div></article>`;
}

function bindCardActions(after = rerender) {
  $$('[data-accept]').forEach((b) => (b.onclick = async () => { await M.acceptCards([b.dataset.accept]); after(); }));
  $$('[data-del-card]').forEach((b) => (b.onclick = async () => { await M.deleteCards([b.dataset.delCard]); after(); }));
  $$('[data-reset]').forEach((b) => (b.onclick = async () => {
    const c = get('cards', b.dataset.reset);
    const what = P.isQuiz(c) ? 'its quiz score' : 'its learning history. It comes back as a new card';
    if (await confirmBox(`Reset this card? This forgets ${what}.`, { ok: 'Reset' })) { await M.resetCard(c.id); toast('Card reset'); after(); }
  }));
  $$('[data-suspend]').forEach((b) => (b.onclick = async () => { const c = get('cards', b.dataset.suspend); await M.updateCard(c.id, { status: c.status === 'suspended' ? 'active' : 'suspended' }); after(); }));
  $$('[data-edit-card]').forEach((b) => (b.onclick = () => { const c = get('cards', b.dataset.editCard); cardEditor({ concept: get('concepts', c.conceptId), card: c, after }); }));
}

function cardEditor({ concept, card = null, after = rerender }) {
  const c = card || { type: 'flashcard', front: '', back: '', options: ['', '', '', ''], correct: 0, explanation: '', image: '' };
  const opts = c.options?.length ? c.options : ['', '', '', ''];
  const box = modal(`
    <h2>${card ? 'Edit card' : 'New card'}</h2>
    <p class="sub">${esc(concept.title)}</p>
    <form class="form" id="cf">
      <div class="seg"><label><input type="radio" name="type" value="flashcard" ${c.type !== 'mc' ? 'checked' : ''}> Flashcard</label><label><input type="radio" name="type" value="mc" ${c.type === 'mc' ? 'checked' : ''}> Multiple choice</label></div>
      <label><span class="lbl-front">Front</span> <textarea name="front" rows="3" required autofocus>${esc(c.front)}</textarea><span class="hint">Markdown works. Paste a screenshot to put an image on the card.</span></label>
      <div id="img-slot">${c.image ? `<div class="thumbs"><img src="${esc(c.image)}"><button type="button" class="btn small ghost" id="rm-img">Remove image</button></div>` : ''}</div>
      <div class="only-flash"><label>Back <textarea name="back" rows="4">${esc(c.back)}</textarea></label></div>
      <div class="only-mc">
        ${opts.map((o, i) => `<label class="opt"><input type="radio" name="correct" value="${i}" ${i === c.correct ? 'checked' : ''} title="Correct answer"><input name="opt${i}" value="${esc(o)}" placeholder="Option ${i + 1}"></label>`).join('')}
        <span class="hint">Select the radio button next to the correct option.</span>
        <label>Explanation <textarea name="explanation" rows="2">${esc(c.explanation || '')}</textarea></label>
      </div>
      <div class="row end gap"><button type="button" class="btn ghost" id="cancel">Cancel</button><button class="btn primary">Save</button></div>
    </form>`, { wide: true });
  let image = c.image || '';
  const form = $('#cf', box);
  const sync = () => { const mc = form.type.value === 'mc'; box.classList.toggle('is-mc', mc); $('.lbl-front', box).textContent = mc ? 'Question' : 'Front'; };
  form.addEventListener('change', sync); sync();
  const setImg = (src) => { image = src; $('#img-slot', box).innerHTML = src ? `<div class="thumbs"><img src="${esc(src)}"><button type="button" class="btn small ghost" id="rm-img">Remove image</button></div>` : ''; $('#rm-img', box) && ($('#rm-img', box).onclick = () => setImg('')); };
  setImg(image);
  attachSmartPaste(form.front, setImg);
  $('#cancel', box).onclick = closeModal;
  form.onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    const type = f.get('type');
    let img = image;
    if (img && img.startsWith('data:')) { try { img = await saveImage(img); } catch (err) { return toast(`Image could not be saved: ${err.message}`, { type: 'error' }); } }
    const data = { type, front: f.get('front').trim(), image: img };
    if (type === 'mc') {
      const options = [0, 1, 2, 3].map((i) => (f.get(`opt${i}`) || '').trim());
      const filled = options.filter(Boolean);
      const correctIdx = Number(f.get('correct') || 0);
      if (filled.length < 2 || !options[correctIdx]) return toast('Give at least two options and mark a filled one as correct.', { type: 'error' });
      data.options = filled; data.correct = filled.indexOf(options[correctIdx]); data.explanation = f.get('explanation').trim(); data.back = '';
    } else { data.back = f.get('back').trim(); data.options = []; data.correct = 0; }
    if (card) await M.updateCard(card.id, data); else await M.addManualCard(concept, data);
    closeModal();
    after();
  };
}

// =====================================================================
// Capture (quick add from anywhere)
// =====================================================================
function conceptSelect(topicId, selected, id = 'concept') {
  const tree = P.flatTree(topicId);
  const kids = new Set(tree.filter((x) => x.node.parentId).map((x) => x.node.parentId));
  let html = `<select id="${id}" name="concept" required><option value="">Choose a concept…</option>`;
  let open = false;
  for (const { node, depth } of tree) {
    if (kids.has(node.id)) {
      if (depth === 0) { if (open) html += '</optgroup>'; html += `<optgroup label="${esc(node.title)}">`; open = true; }
      else html += `<option disabled>${'  '.repeat(depth - 1)}${esc(node.title)}</option>`;
    } else html += `<option value="${node.id}" ${node.id === selected ? 'selected' : ''}>${'   '.repeat(Math.max(0, depth - 1))}${esc(node.title)}</option>`;
  }
  return html + (open ? '</optgroup>' : '') + '</select>';
}

function openCapture({ conceptId = '' } = {}) {
  const topics = all('topics');
  if (!topics.length) return toast('Create a topic first.');
  const fromConcept = conceptId ? get('concepts', conceptId) : null;
  const lastTopic = localStorage.getItem('lastTopic');
  const topicId = fromConcept?.topicId || (topics.some((t) => t.id === lastTopic) ? lastTopic : topics[0].id);
  const box = modal(`<div class="row between"><h2>Add knowledge</h2><button class="icon" id="cap-close" title="Close (Esc)">✕</button></div><div id="cap-composer"></div>`, { wide: true });
  $('#cap-close', box).onclick = closeModal;
  mountComposer($('#cap-composer', box), {
    topicId, conceptId, pickConcept: true,
    onSaved: (c) => {
      try { localStorage.setItem('lastTopic', c.topicId); } catch { /* ignore */ }
      closeModal();
      toast(`Saved to ${c.title}`, { type: 'ok', action: location.hash === `#concept-${c.id}` ? null : { label: 'Open', run: () => go(`#concept-${c.id}`) } });
      if (location.hash === `#concept-${c.id}` || location.hash.startsWith('#topic-') || location.hash === '#today' || !location.hash) rerender();
    },
  });
}

// =====================================================================
// Inbox (approve AI drafts)
// =====================================================================
function renderInbox() {
  const drafts = all('cards').filter((c) => c.status === 'draft');
  const byConcept = new Map();
  for (const d of drafts) { if (!byConcept.has(d.conceptId)) byConcept.set(d.conceptId, []); byConcept.get(d.conceptId).push(d); }
  view().innerHTML = `
    <header class="page-head"><div><h1>Inbox</h1><p class="sub">AI drafts wait here until you accept them. Only accepted cards are studied.</p></div>
      ${drafts.length ? `<div class="row gap"><button class="btn danger ghost" id="del-all">Delete all</button><button class="btn primary" id="acc-all">Accept all ${drafts.length}</button></div>` : ''}</header>
    ${drafts.length ? [...byConcept.entries()].map(([cid, list]) => {
      const c = get('concepts', cid);
      return `<section class="panel"><div class="row between wrap"><h3><a href="#concept-${cid}">${esc(c?.title || 'Unknown concept')}</a> <span class="count">${list.length}</span></h3>
        <div class="row gap"><button class="btn small ghost danger" data-del-group="${cid}">Delete these</button><button class="btn small primary" data-acc-group="${cid}">Accept these</button></div></div>
        <p class="sub">${esc(c ? P.pathOf(c).slice(0, -1).join(' › ') : '')}</p>
        <div class="card-grid">${list.map(cardRow).join('')}</div></section>`;
    }).join('') : `<div class="empty"><p>Nothing to review.</p><p class="sub">Generate cards on a concept page, or for a whole module from the skill tree.</p></div>`}`;
  const after = () => { renderNav('inbox'); renderInbox(); };
  $('#acc-all') && ($('#acc-all').onclick = async () => { await M.acceptCards(drafts.map((d) => d.id)); toast(`${drafts.length} cards accepted`, { type: 'ok' }); after(); });
  $('#del-all') && ($('#del-all').onclick = async () => { if (await confirmBox(`Delete all ${drafts.length} drafts?`)) { await M.deleteCards(drafts.map((d) => d.id)); after(); } });
  $$('[data-acc-group]').forEach((b) => (b.onclick = async () => { await M.acceptCards(byConcept.get(b.dataset.accGroup).map((d) => d.id)); after(); }));
  $$('[data-del-group]').forEach((b) => (b.onclick = async () => { await M.deleteCards(byConcept.get(b.dataset.delGroup).map((d) => d.id)); after(); }));
  bindCardActions(after);
}

// =====================================================================
// Study session
// =====================================================================
function startDrill(conceptIds) {
  const q = P.drillQueue(conceptIds);
  if (!q.length) return toast('These concepts have no active cards.');
  const first = get('concepts', conceptIds[0]);
  session = { topicId: first.topicId, queue: q, done: 0, total: q.length, revealed: false, chosen: null, shownAt: Date.now(), undo: [], stats: { again: 0, ok: 0 }, drill: true };
  go(`#study-${first.topicId}`);
}

function renderStudy(topicId) {
  const t = get('topics', topicId);
  if (!t) return go('#today');
  if (!session || session.topicId !== topicId) {
    const q = P.buildQueue(t);
    session = { topicId, queue: q, done: 0, total: q.length, revealed: false, chosen: null, shownAt: Date.now(), undo: [], stats: { again: 0, ok: 0 }, drill: false };
  }
  drawStudy();
}

function drawStudy() {
  const s = session;
  const t = get('topics', s.topicId);
  if (!s.queue.length) {
    const p = P.topicPlan(t);
    setFocus(false);
    view().innerHTML = `<div class="study-done panel"><h1>Done for now</h1>
      <p>${s.done} answers · ${s.stats.ok} remembered · ${s.stats.again} to repeat</p>
      <p class="sub">Topic mastery ${pct(p.mastery.value)} · ${p.mastery.mastered} of ${p.mastery.leaves} concepts mastered</p>
      <div class="row gap center"><a class="btn" href="#topic-${t.id}">Skill tree</a>${p.newLeft ? `<button class="btn" id="more">Learn 10 more new cards</button>` : ''}<a class="btn primary" href="#today">Back to Today</a></div></div>`;
    session = null;
    $('#more') && ($('#more').onclick = () => startAhead(t.id));
    return;
  }
  const card = get('cards', s.queue[0]);
  if (!card || card.status !== 'active') { s.queue.shift(); return drawStudy(); }
  const concept = get('concepts', card.conceptId);
  const fresh = isNew(card);
  const intervals = preview(card.srs);
  const now = new Date();
  let answer = '';
  if (card.type === 'mc') {
    const chosen = s.chosen;
    answer = `<ol class="mc">${card.options.map((o, i) => {
      const cls = chosen == null ? '' : i === card.correct ? 'right' : i === chosen ? 'wrong' : 'dim';
      return `<li><button class="mc-opt ${cls}" data-opt="${i}" ${chosen != null ? 'disabled' : ''}><kbd>${i + 1}</kbd>${esc(o)}</button></li>`;
    }).join('')}</ol>
    ${chosen != null ? `<div class="feedback ${chosen === card.correct ? 'ok' : 'bad'}"><b>${chosen === card.correct ? 'Correct' : 'Not quite'}</b>${card.explanation ? `<div class="md">${md(card.explanation)}</div>` : ''}</div>
      <div class="row center"><button class="btn primary big" id="continue">Continue <kbd>Space</kbd></button></div>` : ''}`;
  }
  let below = '';
  if (card.type !== 'mc' && !s.revealed) below = `<button class="btn reveal-btn" id="reveal">Show answer <kbd>Space</kbd></button>`;
  else if (card.type !== 'mc') below = `<div class="grades" role="group" aria-label="How well did you know it?">${GRADES.map((g) => `<button class="grade g${g.grade}" data-grade="${g.grade}"><b>${g.label}</b><span>${humanInterval(now, intervals[g.grade])}</span><kbd>${g.key}</kbd></button>`).join('')}</div>`;
  const total = s.done + s.queue.length;
  setFocus(true);
  view().innerHTML = `
    <div class="study">
      <div class="study-top">
        <a href="#topic-${t.id}" class="end-link" aria-label="End session">✕<span> End session</span></a>
        <div class="progress" role="progressbar" aria-label="Progress" aria-valuenow="${s.done}" aria-valuemin="0" aria-valuemax="${total}"><span style="width:${(s.done / Math.max(1, total)) * 100}%"></span></div>
        <span class="sub nowrap">${s.drill ? 'Drill · ' : ''}${s.done + 1} of ${total}</span>
        ${s.undo.length ? '<button class="linkish" id="undo">Undo <kbd>Z</kbd></button>' : ''}
      </div>
      <div class="study-stage">
        <div class="stack" aria-hidden="true"></div>
        <article class="study-card">
          <div class="row between wrap gap"><a class="chip blue" href="#concept-${concept.id}">${esc(concept.title)}</a>${fresh ? '<span class="chip yellow">New card</span>' : ''}</div>
          <div class="question md">${md(card.front)}</div>
          ${card.image ? `<img class="card-img" src="${esc(card.image)}" alt="">` : ''}
          ${card.type !== 'mc' && s.revealed ? `<div class="answer md">${md(card.back)}</div>` : ''}
          ${card.type === 'mc' ? answer : ''}
        </article>
      </div>
      <div class="study-below">${below}</div>
      <div class="row center gap study-tools"><button class="linkish muted" id="edit-cur">Edit card (E)</button><button class="linkish muted" id="reset-cur">Reset card</button><button class="linkish muted" id="susp-cur">Suspend</button></div>
    </div>`;
  s.cardId = card.id;
  $('#reveal') && ($('#reveal').onclick = reveal);
  $('#continue') && ($('#continue').onclick = () => grade(s.chosen === card.correct ? Rating.Good : Rating.Again));
  $$('[data-opt]').forEach((b) => (b.onclick = () => choose(Number(b.dataset.opt))));
  $$('[data-grade]').forEach((b) => (b.onclick = () => grade(Number(b.dataset.grade))));
  $('#undo') && ($('#undo').onclick = undo);
  $('#edit-cur').onclick = () => cardEditor({ concept, card, after: drawStudy });
  $('#susp-cur').onclick = async () => { await M.updateCard(card.id, { status: 'suspended' }); s.queue.shift(); toast('Card suspended'); drawStudy(); };
  $('#reset-cur').onclick = async () => { if (await confirmBox('Reset this card? It forgets its learning history and comes back as a new card.', { ok: 'Reset' })) { await M.resetCard(card.id); toast('Card reset'); drawStudy(); } };
}

function reveal() { session.revealed = true; drawStudy(); }
function choose(i) {
  const card = get('cards', session.cardId);
  if (session.chosen != null || card.type !== 'mc' || i >= card.options.length) return;
  session.chosen = i; drawStudy();
}

async function grade(g) {
  const s = session;
  const id = s.queue.shift();
  const undoFn = await M.answerCard(id, g, Date.now() - s.shownAt);
  s.undo.push({ id, undoFn, g });
  s.done++;
  if (g === Rating.Again) s.stats.again++; else s.stats.ok++;
  // cards due again within 20 minutes come back later in this session
  const card = get('cards', id);
  if (new Date(card.srs.due).getTime() - Date.now() < 20 * 60000) s.queue.splice(Math.min(s.queue.length, 4), 0, id);
  s.revealed = false; s.chosen = null; s.shownAt = Date.now();
  drawStudy();
}

async function undo() {
  const s = session;
  const last = s.undo.pop();
  if (!last) return;
  await last.undoFn();
  const i = s.queue.indexOf(last.id);
  if (i >= 0) s.queue.splice(i, 1);
  s.queue.unshift(last.id);
  s.done--;
  if (last.g === Rating.Again) s.stats.again--; else s.stats.ok--;
  s.revealed = false; s.chosen = null; s.shownAt = Date.now();
  drawStudy();
}

function studyKeys(e) {
  const s = session;
  if (!s || !s.queue.length) return;
  const card = get('cards', s.queue[0]);
  if (!card) return;
  if (e.key === 'z' || e.key === 'Z') { e.preventDefault(); return undo(); }
  if (e.key === 'e' || e.key === 'E') { e.preventDefault(); return cardEditor({ concept: get('concepts', card.conceptId), card, after: drawStudy }); }
  if (card.type === 'mc') {
    if (s.chosen == null && /^[1-9]$/.test(e.key)) { e.preventDefault(); return choose(Number(e.key) - 1); }
    if (s.chosen != null && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); return grade(s.chosen === card.correct ? Rating.Good : Rating.Again); }
    return;
  }
  if (!s.revealed && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); return reveal(); }
  if (s.revealed) {
    const g = GRADES.find((x) => x.key === e.key);
    if (g) { e.preventDefault(); return grade(g.grade); }
    if (e.key === ' ') { e.preventDefault(); return grade(Rating.Good); }
  }
}

// =====================================================================
// Quiz mode: exam-style multiple choice, separate from daily reviews
// =====================================================================
let quiz = null; // running quiz round

function modulesOf(topicId) {
  // groups whose children are leaves = modules; fall back to top-level groups
  const tree = P.flatTree(topicId);
  const kids = new Set(tree.filter((x) => x.node.parentId).map((x) => x.node.parentId));
  return tree.map((x) => x.node).filter((n) => kids.has(n.id) && P.childrenOf(topicId, n.id).every((ch) => !kids.has(ch.id)));
}

function renderQuiz(topicId) {
  const topics = all('topics');
  const t = get('topics', topicId) || topics[0];
  if (!t) return go('#today');
  if (quiz && quiz.topicId === t.id) return drawQuiz();
  const mods = modulesOf(t.id);
  const allIds = P.leaves(t.id).map((l) => l.id);
  const total = P.quizStats(allIds);
  const modStats = mods.map((mod) => ({ mod, q: P.quizStats(P.descendantLeaves(mod).map((l) => l.id)) }));
  const readyCount = modStats.filter((x) => x.q.ready).length;
  // weakest concept by quiz answers
  const byConcept = new Map();
  for (const c of all('cards')) {
    if (!P.isQuiz(c) || !c.quiz?.n || !allIds.includes(c.conceptId)) continue;
    const e = byConcept.get(c.conceptId) || { n: 0, right: 0 };
    e.n += c.quiz.n; e.right += c.quiz.right; byConcept.set(c.conceptId, e);
  }
  const weakest = [...byConcept.entries()].filter(([, e]) => e.right < e.n).sort((a, b) => a[1].right / a[1].n - b[1].right / b[1].n)[0];
  view().innerHTML = `
    <header class="page-head"><div><p class="eyebrow">${esc(t.name)} · exam-style multiple choice, separate from daily reviews</p><h1>Quiz</h1></div>
      <div class="row gap wrap">${topics.length > 1 ? `<select id="quiz-topic" aria-label="Topic">${topics.map((x) => `<option value="${x.id}" ${x.id === t.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>` : ''}
        <button class="btn primary" id="mixed" ${total.questions ? '' : 'disabled'}>Mixed quiz · 20 questions</button></div></header>
    <section class="stat-tiles">
      <div class="panel"><p class="sub">Recent answers</p><p class="big">${total.score == null ? '–' : pct(total.score)}</p><p class="sub">${total.answered ? `${total.answered} questions answered` : 'No quiz taken yet'}</p></div>
      <div class="panel"><p class="sub">Ready for a quiz</p><p class="big">${readyCount} <small>of ${mods.length} modules</small></p><p class="sub">Most of their cards learned</p></div>
      ${weakest ? `<a class="panel tile-yellow" href="#concept-${weakest[0]}"><p class="sub">Worth another look</p><p class="strong">${esc(get('concepts', weakest[0]).title)}</p><p class="sub">${weakest[1].n - weakest[1].right} of ${weakest[1].n} answers missed</p></a>` : `<div class="panel tile-yellow"><p class="sub">How it works</p><p class="strong">Built from your cards</p><p class="sub">Wrong answers come from neighbouring concepts, so they are tempting.</p></div>`}
    </section>
    <div class="panel quiz-list">${modStats.map(({ mod, q }) => {
      const parent = mod.parentId ? get('concepts', mod.parentId) : null;
      const learned = q.knowledge ? q.seen / q.knowledge : 0;
      return `<div class="quiz-row">
        <div class="q-name"><b>${esc(mod.title)}</b><p class="sub">${parent ? `${esc(parent.title)} · ` : ''}${q.questions ? `${q.questions} questions` : 'no questions yet'}</p></div>
        <div class="q-learned">${bar(learned, !q.knowledge)}<span class="sub">${q.knowledge ? `${q.seen} of ${q.knowledge} cards learned` : 'no cards yet'}</span></div>
        <span class="q-score ${q.score == null ? 'none' : ''}">${q.score == null ? '–' : pct(q.score)}</span>
        <div class="q-actions">
          <button class="btn small" data-genq="${mod.id}" ${AI.aiReady() && q.knowledge >= 2 ? '' : 'disabled'} title="${q.knowledge < 2 ? 'Needs at least 2 knowledge cards' : q.ready ? 'Write new questions from your cards' : 'Works now, but learn the cards first for the best effect'}">${q.questions ? '＋ Questions' : 'Make questions'}</button>
          <button class="btn small ${q.ready && q.questions ? 'primary' : ''}" data-startq="${mod.id}" ${q.questions ? '' : 'disabled'}>Start</button>
        </div></div>`;
    }).join('')}</div>`;
  $('#quiz-topic') && ($('#quiz-topic').onchange = (e) => go(`#quiz-${e.target.value}`));
  $('#mixed').onclick = () => startQuiz(t.id, allIds, 'Mixed quiz', 20);
  $$('[data-startq]').forEach((b) => (b.onclick = () => { const mod = get('concepts', b.dataset.startq); startQuiz(t.id, P.descendantLeaves(mod).map((l) => l.id), mod.title, 10); }));
  $$('[data-genq]').forEach((b) => (b.onclick = () => makeQuestions(t, get('concepts', b.dataset.genq), b)));
}

async function makeQuestions(t, mod, btn) {
  const leaves = P.descendantLeaves(mod);
  const byId = new Map(leaves.map((l) => [l.id, l]));
  const cards = all('cards').filter((c) => byId.has(c.conceptId) && c.status === 'active' && P.isKnowledge(c))
    .map((c) => ({ id: c.id, conceptId: c.conceptId, concept: byId.get(c.conceptId).title, front: c.front, back: c.back }));
  const existing = all('cards').filter((c) => byId.has(c.conceptId) && P.isQuiz(c)).map((c) => c.front);
  const count = Math.max(3, Math.min(10, Math.round(cards.length * 0.6)));
  busy(btn, true, 'Writing…');
  try {
    const qs = await AI.generateQuiz({ topic: t, scope: `${mod.title} (${P.pathOf(mod).slice(0, -1).join(' > ')})`, cards, count, existing });
    if (!qs.length) throw new Error('No questions came back. Try again.');
    await M.addQuizQuestions(t.id, qs);
    toast(`${qs.length} questions ready for ${mod.title}`, { type: 'ok' });
    renderQuiz(t.id);
  } catch (err) { busy(btn, false); toast(err.message, { type: 'error', ms: 7000 }); }
}

function startQuiz(topicId, conceptIds, title, n) {
  const ids = P.quizQueue(conceptIds, n);
  if (!ids.length) return toast('No questions yet. Make some first.');
  quiz = { topicId, title, ids, i: 0, chosen: null, right: 0, missed: [], order: ids.map((id) => shuffle([...get('cards', id).options.keys()])) };
  drawQuiz();
}

function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

function drawQuiz() {
  const q = quiz;
  if (q.i >= q.ids.length) {
    setFocus(false);
    const share = q.right / q.ids.length;
    const weak = [...new Set(q.missed.map((id) => get('cards', id)?.conceptId).filter(Boolean))];
    view().innerHTML = `<div class="study-done panel"><h1>${pct(share)}</h1><p>${q.right} of ${q.ids.length} right · ${esc(q.title)}</p>
      ${weak.length ? `<p class="sub">Worth another look:</p><ul class="weak-list">${weak.map((cid) => `<li><a href="#concept-${cid}">${esc(get('concepts', cid).title)}</a></li>`).join('')}</ul>` : '<p class="sub">No misses. Nice.</p>'}
      <div class="row gap center">${weak.length ? `<button class="btn" id="drill-weak">Drill those cards</button>` : ''}<button class="btn primary" id="back-quiz">Back to quiz overview</button></div></div>`;
    const topicId = q.topicId;
    quiz = null;
    $('#back-quiz').onclick = () => renderQuiz(topicId);
    $('#drill-weak') && ($('#drill-weak').onclick = () => startDrill(weak));
    return;
  }
  const card = get('cards', q.ids[q.i]);
  if (!card) { q.i++; return drawQuiz(); }
  const concept = get('concepts', card.conceptId);
  const order = q.order[q.i];
  const chosen = q.chosen;
  setFocus(true);
  view().innerHTML = `
    <div class="study quiz-q">
      <div class="study-top">
        <button class="end-link linkish" id="end-quiz" aria-label="End quiz">✕<span> End quiz</span></button>
        <div class="progress" role="progressbar" aria-label="Progress" aria-valuenow="${q.i}" aria-valuemin="0" aria-valuemax="${q.ids.length}"><span style="width:${(q.i / q.ids.length) * 100}%"></span></div>
        <span class="sub nowrap">${q.i + 1} of ${q.ids.length}</span>
      </div>
      <article class="study-card">
        <div class="row between wrap gap"><span class="chip">Quiz · ${esc(q.title)}</span>${chosen != null ? `<a class="chip blue" href="#concept-${concept.id}">${esc(concept.title)}</a>` : ''}</div>
        <div class="question md">${md(card.front)}</div>
        <ol class="mc">${order.map((oi, pos) => {
          const st = chosen == null ? '' : oi === card.correct ? 'right' : oi === chosen ? 'wrong' : 'dim';
          const mark = st === 'right' ? '✓' : st === 'wrong' ? '✕' : 'ABCDEF'[pos];
          return `<li><button class="mc-opt ${st}" data-opt="${oi}" ${chosen != null ? 'disabled' : ''}><span class="badge">${mark}</span><span>${esc(card.options[oi])}</span><kbd>${pos + 1}</kbd></button></li>`;
        }).join('')}</ol>
        ${chosen != null ? `<div class="feedback ${chosen === card.correct ? 'ok' : 'bad'}"><b>${chosen === card.correct ? 'Correct.' : 'Not quite.'}</b> ${card.explanation ? `<span class="md inline">${md(card.explanation)}</span>` : ''}</div>` : ''}
      </article>
      <div class="study-below">${chosen != null ? `<button class="btn reveal-btn" id="next-q">${q.i + 1 < q.ids.length ? 'Next question' : 'See result'} <kbd>Space</kbd></button>` : ''}</div>
      <div class="row center gap study-tools"><button class="linkish muted" id="edit-q">Edit question</button><button class="linkish muted" id="del-q">Remove question</button></div>
    </div>`;
  $$('[data-opt]').forEach((b) => (b.onclick = () => answerQuiz(Number(b.dataset.opt))));
  $('#next-q') && ($('#next-q').onclick = nextQuiz);
  $('#end-quiz').onclick = () => { const id = q.topicId; quiz = null; renderQuiz(id); };
  $('#edit-q').onclick = () => cardEditor({ concept, card, after: drawQuiz });
  $('#del-q').onclick = async () => { await M.deleteCards([card.id]); q.ids.splice(q.i, 1); q.order.splice(q.i, 1); q.chosen = null; toast('Question removed'); drawQuiz(); };
}

async function answerQuiz(oi) {
  const q = quiz;
  if (!q || q.chosen != null) return;
  const card = get('cards', q.ids[q.i]);
  q.chosen = oi;
  const right = oi === card.correct;
  if (right) q.right++; else q.missed.push(card.id);
  drawQuiz();
  await M.recordQuizAnswer(card.id, right);
}

function nextQuiz() { quiz.i++; quiz.chosen = null; drawQuiz(); }

function quizKeys(e) {
  const q = quiz;
  if (!q || q.i >= q.ids.length) return;
  if (q.chosen == null && /^[1-9]$/.test(e.key)) {
    const oi = q.order[q.i][Number(e.key) - 1];
    if (oi != null) { e.preventDefault(); answerQuiz(oi); }
  } else if (q.chosen != null && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); nextQuiz(); }
}

// =====================================================================
// Settings
// =====================================================================
function renderSettings() {
  const s = settings();
  view().innerHTML = `
    ${helperBanner()}
    <header class="page-head"><h1>Settings</h1></header>
    <form class="panel form" id="sf">
      <h3>AI provider</h3>
      <div class="seg">
        ${isArtifact() ? `<label><input type="radio" name="provider" value="builtin" ${s.provider === 'builtin' ? 'checked' : ''} ${platform.sample ? '' : 'disabled'}> Claude (your account)</label>` : `
        <label><input type="radio" name="provider" value="claude" ${s.provider === 'claude' ? 'checked' : ''}> Claude API</label>
        ${isWeb() ? '' : `<label><input type="radio" name="provider" value="ollama" ${s.provider === 'ollama' ? 'checked' : ''}> Local model (Ollama)</label>`}`}
        <label><input type="radio" name="provider" value="none" ${s.provider === 'none' ? 'checked' : ''}> No AI</label>
      </div>
      <div class="prov prov-builtin"><p class="sub">Notes and cards are written by Claude on your own Claude account. No API key needed. Claude asks once for permission the first time.</p></div>
      ${isArtifact() ? '' : `<div class="prov prov-claude">
        <label>API key <input name="claudeKey" type="password" value="${esc(s.claudeKey)}" placeholder="sk-ant-…" autocomplete="off"><span class="hint">Stored only on this device. Never synced and never included in backups. Get one at console.anthropic.com${isWeb() ? ' and enter it once on each device' : ''}.</span></label>
        <label>Model <input name="claudeModel" value="${esc(s.claudeModel)}"><span class="hint">e.g. claude-sonnet-5-5 (good balance) or claude-haiku-5-5 (cheaper, faster)</span></label>
      </div>
      <div class="prov prov-ollama">
        <label>Model <input name="ollamaModel" value="${esc(s.ollamaModel)}"><span class="hint">Any model you pulled with Ollama, e.g. llama3.1. For screenshots use a vision model such as llava. Needs the local helper.</span></label>
      </div>`}
      <div class="row gap"><button type="button" class="btn" id="test">Test connection</button><span class="sub" id="test-out"></span></div>

      <h3>Study</h3>
      <div class="grid3">
        <label>Daily limit (minutes) <input name="dailyMaxMinutes" type="number" min="5" max="600" value="${s.dailyMaxMinutes}"><span class="hint">The plan warns above this.</span></label>
        <label>Target recall <input name="targetRetention" type="number" min="0.7" max="0.97" step="0.01" value="${s.targetRetention}"><span class="hint">0.90 means you should remember 90% when a card is due.</span></label>
        <label>Mastery threshold <input name="masteryThreshold" type="number" min="0.5" max="0.99" step="0.01" value="${s.masteryThreshold}"><span class="hint">A concept counts as mastered when you would still recall its cards with this chance one week from now, without reviewing.</span></label>
      </div>
      <div class="row end"><button class="btn primary">Save settings</button></div>
    </form>
    ${isWeb() ? `<section class="panel form" id="sync-panel"></section>` : ''}
    <section class="panel">
      <h3>Your data</h3>
      <p class="sub">${store.status.mode === 'cloud' ? 'Your data is stored privately in your Claude account, inside this app. Only you can see it. A backup file is still a good idea now and then.' : (isWeb() ? 'Everything is stored on this device and, when you are signed in, synced to your own database. Export a backup now and then.' : 'Everything is stored in this browser on this computer. Export a backup now and then.')}</p>
      <div class="row gap wrap"><button class="btn" id="export">Export backup (JSON)</button><label class="btn">Import backup<input type="file" id="import" accept="application/json" hidden></label><button class="btn danger ghost" id="wipe">Delete all data</button></div>
    </section>`;
  const form = $('#sf');
  const syncProv = () => { const v = form.provider.value; $$('.prov').forEach((el) => (el.hidden = !el.classList.contains(`prov-${v}`))); };
  form.addEventListener('change', syncProv); syncProv();
  const collect = () => {
    const f = Object.fromEntries(new FormData(form));
    const out = { ...f, dailyMaxMinutes: Number(f.dailyMaxMinutes), targetRetention: Number(f.targetRetention), masteryThreshold: Number(f.masteryThreshold) };
    if ('claudeKey' in f) out.claudeKey = (f.claudeKey || '').trim();
    return out;
  };
  form.onsubmit = async (e) => { e.preventDefault(); await saveSettings(collect()); toast('Settings saved', { type: 'ok' }); renderNav('settings'); };
  $('#test').onclick = async (e) => {
    await saveSettings(collect()); renderNav('settings');
    busy(e.target, true, 'Testing…');
    try { const out = await AI.testConnection(); $('#test-out').textContent = `Works. Answer: "${out.slice(0, 40)}"`; }
    catch (err) { $('#test-out').textContent = err.message; }
    busy(e.target, false);
  };
  $('#export').onclick = async () => {
    try { await downloadText(`learning-tool-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(store.exportAll(), null, 1)); }
    catch (err) { toast(err.message, { type: 'error' }); }
  };
  $('#import').onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!(await confirmBox('Replace all current data with this backup?', { ok: 'Replace' }))) return;
      await store.importAll(data);
      toast('Backup restored', { type: 'ok' });
      go('#today');
    } catch (err) { toast(err.message, { type: 'error' }); }
  };
  if (isWeb()) renderSyncPanel();
  $('#wipe').onclick = async () => { if (await confirmBox('Delete all topics, material, cards and history? Export a backup first if you might need it.')) { await store.wipe(); go('#today'); } };
}

function renderSyncPanel(mode = 'signin') {
  const el = $('#sync-panel');
  if (!el) return;
  const cfg = syncConfig();
  if (!cfg) {
    el.innerHTML = `<h3>Sync between devices</h3>
      <p class="sub">Connect your Supabase project to keep your cards in sync between phone and computer.</p>
      <form id="cfg-form" class="form">
        <label>Project URL <input name="url" type="url" placeholder="https://xxxx.supabase.co" required></label>
        <label>Anon public key <input name="key" required autocomplete="off"></label>
        <div class="row end"><button class="btn primary">Connect</button></div>
      </form>`;
    $('#cfg-form').onsubmit = (e) => { e.preventDefault(); const f = e.target; saveSyncConfig(f.url.value, f.key.value); location.reload(); };
    return;
  }
  if (!sync.signedIn) {
    const create = mode === 'signup';
    el.innerHTML = `<h3>${create ? 'Create your sync account' : 'Sync between devices'}</h3>
      <p class="sub">${create ? 'Pick an email and a password (at least 6 characters). Use the same account on your iPhone and your computer.' : 'Sign in with the same account on your iPhone and your computer. Cards already on this device are uploaded the first time you sign in.'}</p>
      ${sync.error ? `<div class="banner warn">${esc(sync.error)}</div>` : ''}
      <form id="auth-form" class="form">
        <div class="grid2">
          <label>Email <input name="email" type="email" autocomplete="username" required></label>
          <label>Password <input name="password" type="password" autocomplete="${create ? 'new-password' : 'current-password'}" minlength="6" required></label>
        </div>
        <div class="row gap end"><button type="button" class="btn ghost" id="auth-switch">${create ? 'I already have an account' : 'New here? Create an account'}</button><button class="btn primary">${create ? 'Create account' : 'Sign in'}</button></div>
      </form>`;
    const f = $('#auth-form');
    f.onsubmit = async (e) => {
      e.preventDefault();
      const btn = f.querySelector('.primary');
      busy(btn, true, 'One moment…');
      try { await (create ? signUp : signIn)(f.email.value.trim(), f.password.value); toast('Signed in. Syncing…', { type: 'ok' }); renderSyncPanel(); }
      catch (err) { toast(err.message, { type: 'error', ms: 8000 }); busy(btn, false); }
    };
    $('#auth-switch').onclick = () => renderSyncPanel(create ? 'signin' : 'signup');
    return;
  }
  el.innerHTML = `<h3>Sync between devices</h3>
    <p class="sub">Signed in as <b>${esc(sync.email)}</b>. ${sync.lastSync ? `Last sync ${fmtAgo(sync.lastSync)}.` : ''} ${sync.pending ? `${sync.pending} changes waiting.` : ''}</p>
    ${sync.error ? `<div class="banner warn">${esc(sync.error)}</div>` : ''}
    <div class="row gap"><button class="btn" id="sync-now">Sync now</button><button class="btn ghost" id="sign-out">Sign out</button></div>`;
  $('#sync-now').onclick = async (e) => { busy(e.target, true, 'Syncing…'); await syncNow(); busy(e.target, false); renderSyncPanel(); toast(sync.error || 'Up to date', { type: sync.error ? 'error' : 'ok' }); };
  $('#sign-out').onclick = async () => { await signOut(); renderSyncPanel(); };
}

boot().catch((e) => { console.error(e); document.body.innerHTML = `<pre style="padding:2rem">Could not start: ${esc(e.message)}</pre>`; });
