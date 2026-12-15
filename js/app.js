// App shell, router and screens.
import * as store from './store.js';
import { all, get, settings, saveSettings } from './store.js';
import * as M from './model.js';
import * as P from './plan.js';
import * as AI from './ai.js';
import * as Q from './queue.js';
import { VERSION, VERSION_DATE } from './version.js';
import { readFile, ACCEPT, guessBucket } from './files.js';
import { correctSet, isMulti, isRight } from './exam.js';
import { treeText, parseTreeText } from './tree.js';
import { putFile } from './localfiles.js';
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
  applyTheme(settings().theme);
  store.onStatus(renderStatus);
  if (isWeb()) {
    platform.webFetch = () => !!AI.pageReader();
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
    onRemoteChange(() => migrateTopics().catch((e) => console.error(e)));
    if ('serviceWorker' in navigator && location.protocol === 'https:') {
      // A new version takes over as soon as it is downloaded: reload once to show it,
      // unless you are in the middle of studying (then it shows on the next open).
      const hadController = !!navigator.serviceWorker.controller;
      let reloading = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!hadController || reloading) return;
        if (session || quiz || $('#modal')) { toast('A new version is ready. It loads the next time you open the app.'); return; }
        reloading = true;
        location.reload();
      });
      navigator.serviceWorker.register('sw.js').then((reg) => {
        // look for updates whenever the app comes back to the front
        document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
      }).catch(() => {});
    }
  }
  await migrateTopics().catch((e) => console.error(e));
  window.addEventListener('hashchange', route);
  setupDesktop();
  document.addEventListener('keydown', globalKeys);
  $('#capture-btn').onclick = () => { if ($('#modal') && window.matchMedia('(min-width: 1000px)').matches) closeModal(); else openAdd(); };
  document.addEventListener('click', (e) => { const l = e.target.closest?.('a[href="#new"]'); if (l && !l.hasAttribute('data-page') && !e.metaKey && !e.ctrlKey) { e.preventDefault(); openNewTopic(); } });
  route();
  let t = null;
  Q.onQueue(() => {
    clearTimeout(t);
    t = setTimeout(() => {
      const h = location.hash;
      if (session || quiz || $('#modal') || document.activeElement?.closest?.('input, textarea')) return;
      if (h.startsWith('#topic-') || h === '' || h === '#today') rerender();
      else if (h.startsWith('#review-') && !$('.rv-row')) rerender();
    }, 250);
  });
  Q.boot().catch((e) => console.error(e));
}

/** One-time data updates: fold units into modules, give scenario questions a schedule. */
async function migrateTopics() {
  let changed = false;
  // half topic records (only an update arrived, the topic itself was deleted) are removed
  for (const t of all('topics').filter((x) => !x.name && !x.createdAt)) { await store.del('topics', t.id); changed = true; }
  for (const t of all('topics')) if (await M.flattenUnits(t)) changed = true;
  if (await M.seedExamProfiles()) changed = true;
  const noSrs = all('cards').filter((c) => c.type === 'mc' && !c.srs);
  for (const c of noSrs) await M.updateCard(c.id, { srs: (await import('./srs.js')).newSrs() });
  if (changed && !session && !quiz) rerender();
}

function route() {
  closeModal();
  setFocus(false);
  if (session && !location.hash.startsWith('#study')) session = null;
  if (quiz && !location.hash.startsWith('#exam')) quiz = null;
  const h = decodeURIComponent(location.hash.slice(1));
  const cut = h.indexOf('-');
  let name = cut < 0 ? h : h.slice(0, cut);
  const id = cut < 0 ? '' : h.slice(cut + 1);
  if (name === 'today' || name === 'inbox') name = '';
  if (name === 'quiz') name = 'exam';
  renderNav(name, id);
  const views = { '': renderDashboard, topic: renderTopic, review: renderReview, concept: renderConcept, study: renderStudy, exam: renderExam, settings: renderSettings, new: renderNewTopic };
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
  quiz: '<path d="M7 3h10v18H7z"/><path d="M10 8h4M10 12h4M10 16h2"/>',
  inbox: '<path d="M4 13l3-8h10l3 8v6H4zM4 13h5l1 2h4l1-2h5"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/>',
};
const icon = (k, size = 18) => `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[k]}</svg>`;

function renderNav(name, id) {
  const topics = all('topics').sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  const cur = ['topic', 'study', 'exam'].includes(name) ? id : ['concept', 'review'].includes(name) ? get('concepts', id)?.topicId : '';
  const due = topics.reduce((n, t) => n + dueNowCount(t), 0);
  const topicHref = cur ? `#topic-${cur}` : topics[0] ? `#topic-${topics[0].id}` : '#new';
  $('#nav').innerHTML = `
    <a href="#today" class="${name === '' ? 'on' : ''}">${icon('today')}<span class="grow">Today</span>${due ? `<span class="nav-count">${due}</span>` : ''}</a>
    <div class="nav-label">Topics</div>
    ${topics.map((t) => `<a href="#topic-${t.id}" class="${cur === t.id ? 'on' : ''}">${icon('topic')}<span class="ellipsis">${esc(t.name)}</span></a>`).join('')}
    <a href="#new" class="${name === 'new' ? 'on' : ''} muted">${icon('plus')}New topic</a>
    <div class="nav-foot"><a href="#settings" class="${name === 'settings' ? 'on' : ''}">${icon('settings')}Settings</a><div id="install-slot"></div><div id="save-status"></div>${AI.aiReady() ? `AI: ${esc(AI.providerLabel())}` : '<a href="#settings" class="warn-link">AI not set up</a>'}<div class="app-version">Version ${VERSION}</div></div>`;
  const tab = (href, on, ic, label, extra = '') => `<a href="${href}" class="${on ? 'on' : ''}">${icon(ic, 22)}<span>${label}</span>${extra}</a>`;
  $('#tabbar').innerHTML = `
    ${tab('#today', name === '', 'today', 'Today', due ? `<i class="dot-badge">${due > 99 ? '99+' : due}</i>` : '')}
    ${tab(topicHref, ['topic', 'concept', 'review', 'new', 'study', 'exam'].includes(name), 'topic', 'Topics')}
    <button type="button" class="tab-add" id="tab-add" aria-label="Add knowledge">${icon('plus', 24)}</button>
    ${tab('#settings', name === 'settings', 'settings', 'Settings')}`;
  $('#tab-add').onclick = () => openAdd(name === 'concept' ? { conceptId: id } : {});
  renderStatus(store.status);
  renderInstall();
}

function globalKeys(e) {
  if ($('#modal') && e.key === 'Escape') { closeModal(); return; }
  if (e.target.closest('input, textarea, select, [contenteditable]')) return;
  if ($('#modal')) return;
  if (session) return studyKeys(e);
  if (quiz) return examKeys(e);
  if (e.key === 'c' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); openAdd(name0()); }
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
const name0 = () => (location.hash.startsWith('#concept-') ? { conceptId: decodeURIComponent(location.hash.slice(9)) } : {});

function renderDashboard() {
  const topics = all('topics').sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  if (!topics.length) return renderWelcome();
  view().innerHTML = `
    ${helperBanner()}
    <header class="page-head">
      <div><p class="eyebrow">${new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}</p><h1>Today</h1></div>
    </header>
    ${topics.map(topicHero).join('')}
    ${weakPanel(topics)}`;
  $$('[data-study]').forEach((b) => (b.onclick = () => go(`#study-${b.dataset.study}`)));
  $$('[data-drill]').forEach((b) => (b.onclick = () => startDrill(b.dataset.drill.split(','))));
  $$('[data-ahead]').forEach((b) => (b.onclick = () => startAhead(b.dataset.ahead)));
  topics.forEach((t) => autoScenarios(t.id));
}

function startAhead(topicId) {
  const q = P.aheadQueue(get('topics', topicId), 10);
  if (!q.length) return toast('No new cards left. Add knowledge to a module first.');
  session = newSession(topicId, q, true);
  go(`#study-${topicId}`);
}

function newSession(topicId, queue, drill, label = '') {
  return { topicId, queue, done: 0, total: queue.length, revealed: false, chosen: null, picks: [], shownAt: Date.now(), undo: [], stats: { again: 0, ok: 0 }, drill, label, order: {} };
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

/** Cards of today's session that can be answered right now (not the ones waiting for later today). */
function dueNowCount(t) {
  return P.buildQueue(t).filter((id) => { const c = get('cards', id); return c && (isNew(c) || new Date(c.srs.due).getTime() <= Date.now()); }).length;
}

/** When the next cards of a topic come back today, if none are due right now. */
function nextDueToday(t) {
  const eod = P.endOfDay().getTime();
  const times = all('cards').filter((c) => c.topicId === t.id && c.status === 'active' && c.srs && !isNew(c))
    .map((c) => new Date(c.srs.due).getTime()).filter((d) => d > Date.now() && d <= eod).sort((a, b) => a - b);
  return times.length ? { at: new Date(times[0]), n: times.filter((d) => d - times[0] < 30 * 60000).length } : null;
}

function topicHero(t) {
  const p = P.topicPlan(t);
  const dueNow = dueNowCount(t);
  const later = dueNow ? null : nextDueToday(t);
  const pool = P.quizStats(P.leaves(t.id).map((l) => l.id)).questions;
  const finish = p.newPerDay && p.projectedNew ? new Date(P.startOfDay().getTime() + Math.ceil(p.projectedNew / p.newPerDay) * 86400000) : null;
  let readiness;
  if (!p.realistic) readiness = `That plan needs about ${p.minutesPerDay} min a day, more than your ${settings().dailyMaxMinutes}. ${p.earliest ? `At ${settings().dailyMaxMinutes} min the earliest realistic date is <b>${fmtDate(p.earliest)}</b>.` : 'Reviews alone already fill the time.'}`;
  else if (!t.deadline) readiness = `Set an exam date in the topic settings to get a daily plan.`;
  else if (!p.projectedNew) readiness = `Every card is introduced. Keep up with the reviews until the exam.`;
  else readiness = `${p.mastery.mastered} of ${p.mastery.leaves} modules mastered. At ${p.newPerDay} new card${p.newPerDay === 1 ? '' : 's'} a day you are through ${finish ? `on <b>${fmtDate(finish)}</b>` : 'in time'}.`;
  const week = weekMinutes(t.id);
  const recent = all('reviews').filter((r) => r.topicId === t.id && new Date(r.at).getTime() >= Date.now() - 7 * 86400000);
  const oldOnes = recent.filter((r) => !r.wasNew);
  const recall = oldOnes.length ? oldOnes.filter((r) => r.grade !== Rating.Again).length / oldOnes.length : null;
  const mins = Math.round(recent.reduce((a, r) => a + (r.durationMs || 0), 0) / 60000);
  const lastMock = (t.mocks || []).slice(-1)[0];
  const facts = [
    recent.length ? `Last 7 days: ${recent.length} answers · ${mins} min${recall == null ? '' : ` · ${pct(recall)} recalled`}` : '',
    lastMock ? `<a href="#exam-${t.id}">Last mock exam ${pct(lastMock.right / lastMock.n)}</a> · pass mark 70%` : '',
  ].filter(Boolean);
  const parts = [p.dueToday && `${p.dueToday} review${p.dueToday === 1 ? '' : 's'}`, p.newToday && `${p.newToday} new`, p.scenariosToday && `${p.scenariosToday} question${p.scenariosToday === 1 ? '' : 's'}`].filter(Boolean);
  let main;
  if (dueNow) {
    main = `<h2>${dueNow} card${dueNow === 1 ? '' : 's'}<br><span class="hl">about ${Math.max(1, p.minutesToday)} min</span></h2>
      <p class="hero-sub">${parts.join(' · ')}</p>`;
  } else if (later) {
    main = `<h2>All done<br><span class="hl">for now</span></h2>
      <p class="hero-sub">${later.n} card${later.n === 1 ? '' : 's'} come${later.n === 1 ? 's' : ''} back at <b>${later.at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</b> for a quick check. New cards are recalled once more after a few minutes before they move out to days.</p>`;
  } else {
    main = `<h2>All done<br><span class="hl">for today</span></h2><p class="hero-sub">${p.newLeft ? `${p.newLeft} new cards are waiting if you want more.` : p.active ? 'Come back tomorrow for your reviews.' : 'Add knowledge to a module to get your first cards.'}</p>`;
  }
  return `
  <section class="hero">
    <div class="hero-main">
      <p class="hero-meta"><a href="#topic-${t.id}">${esc(t.name)}</a>${t.deadline ? ` · exam ${fmtDate(t.deadline)} · ${p.daysLeft} days left` : ''}</p>
      ${main}
      <div class="row gap wrap hero-actions">
        ${dueNow ? `<button class="btn hero-go" data-study="${t.id}">Start studying <kbd>Space</kbd></button>` : p.newLeft ? `<button class="btn hero-go" data-ahead="${t.id}">Learn 10 more</button>` : `<button class="btn hero-go" onclick="document.querySelector('#capture-btn').click()">Add knowledge</button>`}
        ${pool >= 5 ? `<a class="btn hero-ghost" href="#exam-${t.id}">Mock exam</a>` : ''}
      </div>
    </div>
    <div class="hero-side">
      <div class="row between"><span class="hero-label">Exam readiness</span><span class="hero-pct">${pct(p.mastery.value)}</span></div>
      <div class="hero-bar"><span style="width:${Math.round(p.mastery.value * 100)}%"></span></div>
      <p>${readiness}</p>
      ${p.missingConcepts && p.projectedNew ? `<p class="hero-fine">Includes an estimate of about ${p.estimatedMissing} cards for the ${p.missingConcepts} module${p.missingConcepts === 1 ? '' : 's'} you have not started.</p>` : ''}
      <div class="week" role="img" aria-label="Minutes studied in the last 7 days">${week.map((d) => `<div title="${d.min} min"><i style="height:${d.h}%"></i><span>${esc(d.label)}</span></div>`).join('')}</div>
      ${facts.map((f) => `<p class="hero-fine">${f}</p>`).join('')}
      ${Q.reviewCount(t.id) ? `<p class="hero-fine"><a href="#topic-${t.id}">${Q.reviewCount(t.id)} new cards wait for your check</a></p>` : ''}
    </div>
  </section>`;
}

function weakPanel(topics) {
  const rows = topics.flatMap((t) => P.weakestConcepts(t.id, 6));
  if (!rows.length) return '';
  rows.sort((a, b) => a.m.value - b.m.value);
  const top = rows.slice(0, 5);
  return `<section class="panel weakp">
    <div class="row between wrap"><h3>Worth another look</h3><button class="btn small" data-drill="${top.map((x) => x.c.id).join(',')}">Drill these ${top.length}</button></div>
    <ul class="weak">${top.map(({ c, m }) => `<li><a href="#concept-${c.id}">${esc(c.title)}</a><span class="num">${pct(m.value)}</span></li>`).join('')}</ul>
  </section>`;
}

function renderWelcome() {
  const inSixWeeks = new Date(Date.now() + 42 * 86400000).toISOString().slice(0, 10);
  view().innerHTML = `
    ${helperBanner()}
    <div class="welcome">
      <h1>Learn any topic to mastery</h1>
      <p class="sub">Pick a topic, add what you read, turn it into cards, and let a daily plan carry you to your exam.</p>
      <div class="panel">
        <h2>Start with PL-300</h2>
        <p>Creates the Microsoft Learn course as your skill map: 5 learning paths with 22 modules, each linked to its units on Learn.</p>
        <form id="pl300" class="row wrap gap">
          <label>Exam date <input type="date" name="deadline" value="${inSixWeeks}" required></label>
          <button class="btn primary">Create PL-300 topic</button>
        </form>
      </div>
      <p class="sub">Or <a href="#new">create your own topic</a> from an outline.</p>
      ${AI.aiReady() ? '' : `<p class="sub">Tip: add a free Gemini key in <a href="#settings">Settings</a> so the AI can write your cards.</p>`}
    </div>`;
  $('#pl300').onsubmit = async (e) => {
    e.preventDefault();
    const t = await M.createPl300Topic(new FormData(e.target).get('deadline'));
    toast('PL-300 topic created');
    go(`#topic-${t.id}`);
  };
}

// =====================================================================
// New topic
// =====================================================================
const BUCKETS = [
  ['material', 'Script', 'book'],
  ['exam', 'Exam', 'exam'],
  ['other', 'Outline', 'list'],
];
const COURSES = [['hauptvorlesung_theorie', 'Theory'], ['hauptvorlesung_gesetz_standards', 'Law & rules'], ['vorlesungsreihe_praxis', 'Talks']];
const EXAM_KINDS = [['wissen', 'Recall'], ['mit_rechenteil', 'With maths']];
// Kept between renders so leaving the page does not throw away what was read.
let draft = null;
const newDraft = () => ({ name: '', deadline: '', files: [], outline: null, tree: null, reading: '', course: 'hauptvorlesung_theorie', examKind: 'wissen' });

/** New topic opens as a dialog with the full flow inside: documents, outline check, template. */
function openNewTopic() {
  if (!draft) draft = newDraft();
  modal('<div id="nt-host"></div>', { wide: true });
  renderNewTopic();
}
const paint = (html) => { const h = $('#nt-host'); (h || view()).innerHTML = html; };
const redraw = () => ($('#nt-host') ? (draft?.outline || draft?.tree ? renderOutlineCheck() : renderNewTopic()) : route());

function renderNewTopic() {
  if (!draft) draft = newDraft();
  if (draft.outline || draft.tree) return renderOutlineCheck();
  const hasPl = all('topics').some((t) => t.name === 'PL-300 Power BI Data Analyst');
  const n = draft.files.length;
  const hasExam = draft.files.some((f) => f.bucket === 'exam');
  const size = (f) => (f.kind === 'image' ? 'photo' : f.kind === 'pdf' || f.kind === 'pptx' ? `${f.sections.length} p.` : `${f.words.toLocaleString()} words`);
  const row = (f) => `<li class="nt-file">
      <span class="nt-ficon">${ico(BUCKETS.find((b) => b[0] === f.bucket)?.[2] || 'file')}</span>
      <span class="nt-fname ellipsis" title="${esc(f.name)}">${esc(f.name)}</span>
      <span class="nt-fsize">${size(f)}</span>
      <span class="segmented nt-kind" role="radiogroup" aria-label="Kind of ${esc(f.name)}">${BUCKETS.map(([k, label, ic]) => `<button type="button" role="radio" aria-checked="${f.bucket === k}" class="${f.bucket === k ? 'on' : ''}" data-kind="${k}" data-uid="${f.uid}" title="${label}">${ico(ic)}<span>${label}</span></button>`).join('')}</span>
      <button type="button" class="icon nt-del" data-drop-del="${f.uid}" title="Remove" aria-label="Remove ${esc(f.name)}">${ico('x')}</button>
    </li>`;
  const seg = (key, list) => `<span class="segmented" role="radiogroup">${list.map(([v, l]) => `<button type="button" role="radio" aria-checked="${draft[key] === v}" class="${draft[key] === v ? 'on' : ''}" data-set="${key}" data-val="${v}">${l}</button>`).join('')}</span>`;
  paint(`
    <header class="page-head"><h1>New topic</h1>${$('#nt-host') ? `<button class="icon" id="nt-close" title="Close" aria-label="Close">${ico('x')}</button>` : ''}</header>
    <form class="nt-form" id="new-top">
      <label class="nt-field"><span>${ico('tag')}Name</span><input name="name" required placeholder="Managerial Accounting" value="${esc(draft.name)}" autocomplete="off" autofocus></label>
      <label class="nt-field"><span>${ico('calendar')}Exam</span><input type="date" name="deadline" value="${esc(draft.deadline)}"></label>
    </form>
    <label class="nt-drop" id="nt-drop">
      <input type="file" multiple accept="${ACCEPT}" id="nt-files" hidden>
      ${ico('upload')}<b>Add slides, past exams or an outline</b><span>Drop files here or click. They are read on this device.</span>
    </label>
    ${draft.reading ? `<p class="nt-reading"><span class="spin"></span>${esc(draft.reading)}</p>` : ''}
    ${n ? `<ul class="nt-files">${draft.files.map(row).join('')}</ul>
    <div class="nt-opts">
      <div class="nt-opt" title="Theory: concepts and models. Law & rules: paragraphs and thresholds count. Talks: a series of guest lectures, only the core is kept."><span class="set-lbl">${ico('cap')}<b>Course</b></span>${seg('course', COURSES)}</div>
      <div class="nt-opt" title="With maths: cards cover formulas and how to read them; you practise the calculations with past exams."><span class="set-lbl">${ico('exam')}<b>Exam</b></span>${seg('examKind', EXAM_KINDS)}</div>
    </div>
    ${hasExam ? '' : '<p class="nt-note">Tip: add a past exam or a question catalogue. Cards then follow what gets asked.</p>'}` : ''}
    <div class="nt-go">
      <button class="btn primary" id="build" ${n ? '' : 'disabled'}>${ico('arrow')}Continue</button>
      <button class="btn ghost" id="empty">Start empty</button>
      ${hasPl ? '' : '<button class="btn ghost" id="use-pl">PL-300 template</button>'}
    </div>`);
  $('#nt-close') && ($('#nt-close').onclick = closeModal);

  const form = () => Object.fromEntries(new FormData($('#new-top')));
  const keep = () => { const f = form(); draft.name = f.name || ''; draft.deadline = f.deadline || ''; };
  $('#new-top').oninput = keep;
  $('#new-top').onsubmit = (e) => { e.preventDefault(); $('#build').click(); };

  const take = async (list) => {
    keep();
    for (const file of list) {
      draft.reading = `Reading ${file.name}…`; redraw();
      try {
        const src = await readFile(file, (i, total) => { draft.reading = `Reading ${file.name} · page ${i} of ${total}`; const el = $('.nt-reading'); if (el) el.lastChild.textContent = draft.reading; });
        const bucket = guessBucket(file.name, src.text, src.sections.length);
        draft.files.push({ ...src, bucket, uid: Math.random().toString(36).slice(2, 9), ...(src.kind === 'pdf' ? { file } : {}) });
        if (!draft.name && bucket === 'material') draft.name = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim().slice(0, 60);
      } catch (err) { toast(err.message, { type: 'bad', ms: 6000 }); }
    }
    draft.reading = ''; redraw();
  };
  $('#nt-files').onchange = (e) => { const files = [...e.target.files]; e.target.value = ''; take(files); };
  const drop = $('#nt-drop');
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); take([...e.dataTransfer.files]); };
  $$('[data-drop-del]').forEach((b) => (b.onclick = () => { keep(); draft.files = draft.files.filter((f) => f.uid !== b.dataset.dropDel); redraw(); }));
  $$('[data-kind]').forEach((b) => (b.onclick = () => { keep(); const f = draft.files.find((x) => x.uid === b.dataset.uid); if (f) f.bucket = b.dataset.kind; redraw(); }));
  $$('[data-set]').forEach((b) => (b.onclick = () => { keep(); draft[b.dataset.set] = b.dataset.val; redraw(); }));

  $('#empty').onclick = async () => { keep(); if (!draft.name.trim()) return toast('Give the topic a name first.'); const t = await M.createTopicFromOutline({ ...draft, outline: '', extra: topicExtra(draft) }); const d = draft; draft = null; await saveSources(t.id, d.files); go(`#topic-${t.id}`); };
  $('#use-pl') && ($('#use-pl').onclick = async () => { const t = await M.createPl300Topic(''); draft = null; toast('PL-300 topic created. Set the exam date in the topic settings.'); go(`#topic-${t.id}`); });
  $('#build').onclick = async (e) => {
    keep();
    if (!draft.name.trim()) { $('input[name=name]')?.focus(); return toast('Give the topic a name first.'); }
    if (!AI.aiReady()) return toast('Set up an AI key in the settings first, or start empty.', { type: 'bad' });
    if (!draft.files.some((f) => f.bucket !== 'exam')) return toast('Add the slides or an outline too. Exams alone show what is asked, not what to learn.', { type: 'bad', ms: 6000 });
    busy(e.target, true, 'Reading the structure…');
    try {
      const script = scriptOf(draft);
      if (script) draft.tree = await AI.buildTree({ name: draft.name, source: script });
      else draft.outline = await AI.buildOutline({ name: draft.name, sources: draft.files });
      redraw();
    } catch (err) { toast(err.message, { type: 'bad', ms: 7000 }); busy(e.target, false); }
  };
}

/** What a new topic remembers about its course and exam, for writing the cards. */
const topicExtra = (d) => ({ course: d.course || 'hauptvorlesung_theorie', examKind: d.examKind || 'wissen' });

/**
 * Slides or scripts and no outline document: the path is built as a knowledge tree (chapters, sections with pages, concepts).
 * Several script files are read as one script, page after page in the order they were added; each keeps its page range (parts).
 * A syllabus, text notes or only exams: the plain outline as before.
 */
function scriptOf(d) {
  const mats = d.files.filter((f) => f.bucket === 'material');
  const others = d.files.filter((f) => f.bucket === 'other');
  if (!mats.length || others.length || !mats.every((f) => ['pdf', 'pptx', 'docx'].includes(f.kind) && f.sections?.length)) return null;
  if (mats.length === 1) return mats[0];
  let page = 0;
  const parts = mats.map((f) => { const from = page + 1; page += f.sections.length; return { name: f.name, from, to: page, file: f.file || null }; });
  return {
    name: mats.map((f) => f.name.replace(/\.[^.]+$/, '')).join(' + ').slice(0, 200), kind: 'pdf', bucket: 'material',
    sections: mats.flatMap((f) => f.sections), text: mats.map((f) => f.text).join('\n\n'), words: mats.reduce((a, f) => a + (f.words || 0), 0), images: [], parts,
  };
}

/** Step two: the generated path as plain text, so fixing it is just typing. */
function renderOutlineCheck() {
  if (draft.tree) return renderTreeCheck();
  const text = AI.outlineText(draft.outline);
  const parts = draft.outline.length;
  const mods = draft.outline.reduce((a, p) => a + p.modules.length, 0);
  const withText = draft.files.filter((f) => f.kind !== 'image');
  paint(`
    <header class="page-head"><div><p class="eyebrow">${esc(draft.name)}</p><h1>Check the learning path</h1></div>${$('#nt-host') ? `<button class="icon" id="nt-close" title="Close" aria-label="Close">${ico('x')}</button>` : ''}</header>
    <p class="nt-meta">${parts} parts · ${mods} modules · from ${withText.length} document${withText.length === 1 ? '' : 's'}. Edit freely: one line per entry, indent to nest.</p>
    <div class="nt-check">
      <textarea id="ol" rows="22" spellcheck="false">${esc(text)}</textarea>
      <div class="nt-go"><button class="btn primary" id="make">${ico('check')}Create topic</button><button class="btn ghost" id="again">${ico('refresh')}Rebuild</button><button class="btn ghost" id="back">${ico('back')}Back</button></div>
    </div>`);
  $('#nt-close') && ($('#nt-close').onclick = closeModal);
  $('#back').onclick = () => { draft.outline = null; draft.tree = null; redraw(); };
  $('#again').onclick = async (e) => { busy(e.target, true, 'Reading…'); try { draft.outline = await AI.buildOutline({ name: draft.name, sources: draft.files }); redraw(); } catch (err) { toast(err.message, { type: 'bad' }); busy(e.target, false); } };
  $('#make').onclick = async (e) => {
    busy(e.target, true, 'Creating…');
    const d = draft;
    const t = await M.createTopicFromOutline({ name: d.name, goal: '', deadline: d.deadline, outline: $('#ol').value, extra: topicExtra(d) });
    await saveSources(t.id, d.files);
    draft = null;
    const started = AI.aiReady() && d.files.some((f) => f.bucket !== 'exam' && f.sections?.length) ? await Q.planQueue(t) : 0;
    toast(started ? `${d.name} created. Cards for the first modules are being written.` : `${d.name} created. Open a module and add its material.`);
    go(`#topic-${t.id}`);
  };
}

/** Step two for a script: the knowledge tree as text. "#" chapter, "##" section with its pages, "-" concept. */
function renderTreeCheck() {
  const tree = draft.tree;
  const secs = tree.reduce((a, c) => a + c.sections.length, 0);
  const cons = tree.reduce((a, c) => a + c.sections.reduce((b, s) => b + s.concepts.length, 0), 0);
  paint(`
    <header class="page-head"><div><p class="eyebrow">${esc(draft.name)}</p><h1>Check the knowledge tree</h1></div>${$('#nt-host') ? `<button class="icon" id="nt-close" title="Close" aria-label="Close">${ico('x')}</button>` : ''}</header>
    <p class="nt-meta">${tree.length} chapters, ${secs} sections and ${cons} concepts. Edit freely: <code>#</code> chapter, <code>##</code> section with pages, <code>-</code> concept.</p>
    <div class="nt-check">
      <textarea id="ol" rows="22" spellcheck="false">${esc(treeText(tree))}</textarea>
      <div class="nt-go"><button class="btn primary" id="make">${ico('check')}Create topic</button><button class="btn ghost" id="again">${ico('refresh')}Rebuild</button><button class="btn ghost" id="back">${ico('back')}Back</button></div>
    </div>`);
  $('#nt-close') && ($('#nt-close').onclick = closeModal);
  $('#back').onclick = () => { draft.tree = null; redraw(); };
  $('#again').onclick = async (e) => { busy(e.target, true, 'Reading…'); try { draft.tree = await AI.buildTree({ name: draft.name, source: scriptOf(draft) }); redraw(); } catch (err) { toast(err.message, { type: 'bad' }); busy(e.target, false); } };
  $('#make').onclick = async (e) => {
    const edited = parseTreeText($('#ol').value);
    if (!edited.length) return toast('The tree is empty. Keep at least one "##" section.', { type: 'bad' });
    busy(e.target, true, 'Creating…');
    const d = draft;
    const t = await M.createTopicFromTree({ name: d.name, deadline: d.deadline, tree: edited, extra: topicExtra(d) });
    // the script is kept as one source with page numbers that match the tree, the rest as they are
    const script = scriptOf(d);
    await saveSources(t.id, script?.parts ? [script, ...d.files.filter((f) => f.bucket !== 'material')] : d.files);
    draft = null;
    const started = AI.aiReady() ? await Q.planQueue(t) : 0;
    toast(started ? `${d.name} created. Cards for the first sections are being written.` : `${d.name} created.`);
    go(`#topic-${t.id}`);
  };
}

/** The documents stay with the topic, unsorted, until cards are made from them. */
async function saveSources(topicId, files) {
  if (!files.length) return;
  const rows = await M.addSources(topicId, files);
  // the script PDFs stay on this device, for slide pictures on cards; a merged script keeps one file per part
  await Promise.all(rows.flatMap((r, i) => {
    const f = files[i];
    if (f.bucket !== 'material') return [];
    if (f.parts) return f.parts.map((p, k) => (p.file ? putFile(`${r.id}#${k}`, p.file) : null));
    return f.file ? [putFile(r.id, f.file)] : [];
  }));
}


// =====================================================================
// Card queue: written per module, checked as a list
// =====================================================================
const hhmm = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

function queuePanel(t) {
  const sm = Q.summary(t.id);
  const active = [...sm.review, ...sm.running, ...sm.paused, ...sm.queued, ...sm.failed, ...sm.nomaterial];
  const hasMat = Q.hasMaterial(t.id);
  if (!active.length && !hasMat) return '';
  const row = (c) => {
    const g = c.gen, st = g.state;
    const line = {
      review: `${g.n || Q.draftsOf(c.id).length} cards ready to check`,
      running: g.step ? `${g.step}…` : 'Writing cards…',
      queued: 'Waiting',
      paused: g.until ? `Paused, back at ${hhmm(g.until)}` : 'Paused',
      failed: 'Could not write the cards',
      nomaterial: 'No material found for this module',
    }[st];
    const act = st === 'review' ? `<a class="btn small primary" href="#review-${c.id}">Check</a>`
      : st === 'queued' || st === 'nomaterial' ? `<button class="btn small ghost" data-q-cancel="${c.id}">Remove</button>`
      : st === 'failed' || st === 'paused' ? `<button class="btn small" data-q-retry="${c.id}">Try again</button>` : '';
    const why = (st === 'paused' || st === 'failed') && g.error ? `<span class="q-why">${esc(g.error.slice(0, 160))}</span>` : '';
    return `<div class="q-row ${st}"><span class="q-state ${st}" aria-hidden="true"></span>
      <div class="q-main"><span class="q-title">${esc(c.title)}</span><span class="q-line">${esc(line)}</span>${why}</div>${act}</div>`;
  };
  const rest = Q.restNote();
  const counts = [sm.review.length && `${sm.review.length} to check`, sm.running.length && 'writing', sm.queued.length && `${sm.queued.length} waiting`].filter(Boolean).join(' · ');
  return `<section class="panel queue" aria-label="Cards">
    <div class="row between wrap gap"><div><h3>Cards</h3><p class="sub">${counts || 'Written module by module, when your plan needs them.'}</p></div>
      <div class="row gap wrap">
        ${hasMat ? `<button class="btn small" id="q-more">Write more cards</button>` : ''}
        ${sm.paused.length ? `<button class="btn small" id="q-now">Try now</button>` : ''}
      </div></div>
    ${rest ? `<p class="q-rest">${esc(rest)}</p>` : ''}
    ${active.length ? `<div class="q-list">${active.map(row).join('')}</div>` : ''}
  </section>`;
}

function bindQueuePanel(t) {
  $('#q-more') && ($('#q-more').onclick = async (e) => {
    if (!AI.aiReady()) return toast('Set up an AI key in the settings first.', { type: 'bad' });
    const n = await Q.planQueue(t, { extra: 3 });
    toast(n ? `Cards for ${n} more part${n === 1 ? '' : 's'} are being written` : 'Nothing left to write cards for.');
    if (n) rerender();
  });
  $('#q-now') && ($('#q-now').onclick = () => Q.resume({ force: true }));
  $$('[data-q-cancel]').forEach((b) => (b.onclick = async () => { await Q.cancel(b.dataset.qCancel); rerender(); }));
  $$('[data-q-retry]').forEach((b) => (b.onclick = async () => { await M.setGen(b.dataset.qRetry, null); await Q.enqueue(b.dataset.qRetry); Q.resume({ force: true }); rerender(); }));
}

/** The check of one module: all cards in a list, all ticked, text editable in place. */
const FLAG_TEXT = { derived: 'partly derived', corrected: 'corrected by the check', filled: 'added to close a gap', merged: 'merged' };
const rvMarks = (cd) => {
  const m = [cd.concept && `${ico('tag')}${esc(cd.concept)}`, ...(cd.flags || []).map((f) => FLAG_TEXT[f]).filter(Boolean).map(esc), cd.similarTo && `<span class="rv-similar" title="${esc(cd.similarTo)}">similar to a card you have: “${esc(cd.similarTo.slice(0, 60))}${cd.similarTo.length > 60 ? '…' : ''}”</span>`].filter(Boolean);
  return m.length ? `<div class="rv-marks">${m.join('<span>·</span>')}</div>` : '';
};

function renderReview(id) {
  const c = get('concepts', id);
  if (!c) return go('#today');
  const t = get('topics', c.topicId);
  const cards = Q.draftsOf(id).sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  const others = all('concepts').filter((x) => x.topicId === c.topicId && x.id !== id && x.gen?.state === 'review');
  if (!cards.length) {
    view().innerHTML = `<header class="page-head"><div><p class="eyebrow">${esc(t.name)}</p><h1>${esc(c.title)}</h1><p class="sub">No cards wait for a check here.</p></div></header>
      <p><a class="btn" href="#topic-${t.id}">Back to ${esc(t.name)}</a></p>`;
    return;
  }
  view().innerHTML = `
    <header class="page-head"><div><p class="eyebrow"><a href="#topic-${t.id}">${esc(t.name)}</a> · ${esc(P.pathOf(c).slice(0, -1).join(' › '))}</p><h1>${esc(c.title)}</h1>
      <p class="sub">${cards.length} cards. Untick what is wrong, change the text right in the row. Only ticked cards are added.</p></div></header>
    ${(c.gen?.open || []).length ? `<details class="rv-open"><summary>${c.gen.open.length} open point${c.gen.open.length === 1 ? '' : 's'}</summary><ul>${c.gen.open.map((o) => `<li>${esc(o)}</li>`).join('')}</ul></details>` : ''}
    <div class="rv-list">
      ${cards.map((cd, i) => `<div class="rv-row" data-id="${cd.id}">
        <label class="rv-pick"><input type="checkbox" checked aria-label="Keep card ${i + 1}"></label>
        <div class="cand-body"><textarea data-front rows="2" aria-label="Question">${esc(cd.front)}</textarea><textarea data-back rows="${Math.min(8, Math.max(2, cd.back.split('\n').length + 1))}" aria-label="Answer">${esc(cd.back)}</textarea>${cd.image ? `<img class="rv-img" src="${esc(cd.image)}" alt="Slide on the answer side">` : ''}${rvMarks(cd)}</div></div>`).join('')}
    </div>
    <div class="rv-bar">
      <button class="btn ghost small" id="rv-again">Write again</button>
      <button class="btn primary" id="rv-save"></button>
    </div>`;
  const rows = () => $$('.rv-row');
  const count = () => { const n = rows().filter((r) => $('input', r).checked).length; const b = $('#rv-save'); b.textContent = n ? `Add ${n} card${n === 1 ? '' : 's'}` : 'Add none'; rows().forEach((r) => r.classList.toggle('off', !$('input', r).checked)); };
  $$('.rv-row input').forEach((cb) => (cb.onchange = count));
  const grow = (el) => { el.style.height = 'auto'; el.style.height = `${el.scrollHeight + 2}px`; };
  $$('.rv-row textarea').forEach((el) => { grow(el); el.addEventListener('input', () => grow(el)); });
  count();
  $('#rv-save').onclick = async (e) => {
    busy(e.target, true, 'Saving…');
    const n = await M.reviewCards(id, rows().map((r) => ({ id: r.dataset.id, front: $('[data-front]', r).value, back: $('[data-back]', r).value, keep: $('input', r).checked })));
    toast(`${n} card${n === 1 ? '' : 's'} added to ${c.title}`, { type: 'ok' });
    Q.planQueue(t).catch(() => {});
    go(others.length ? `#review-${others[0].id}` : `#topic-${t.id}`);
  };
  $('#rv-again').onclick = async () => {
    if (!(await confirmBox('Throw these cards away and write new ones?', { ok: 'Write again', danger: false }))) return;
    await M.deleteCards(cards.map((x) => x.id));
    await M.setGen(id, null);
    await Q.enqueue(id);
    go(`#topic-${t.id}`);
  };
}

// =====================================================================
// Topic: learning paths and their modules. Paths are folded; the one you are working on is open.
// =====================================================================
const openGroups = new Map(); // topic id -> ids of the groups that are open
let editTree = false;
const isStarted = (c) => all('cards').some((x) => x.conceptId === c.id) || all('snippets').some((s) => s.conceptId === c.id);

function renderTopic(id) {
  const t = get('topics', id);
  if (!t) return go('#today');
  const p = P.topicPlan(t);
  const todo = P.buildQueue(t).length;
  if (!openGroups.has(t.id)) {
    // start with the path you are in the middle of, otherwise the first one
    const paths = P.childrenOf(t.id, null).filter((n) => P.childrenOf(t.id, n.id).length);
    const cur = paths.find((n) => P.descendantLeaves(n).some(isStarted) && P.nodeMastery(n).value < 0.9) || paths[0];
    openGroups.set(t.id, new Set(cur ? [cur.id] : []));
  }
  const open = openGroups.get(t.id);

  const leafRow = (node, depth) => {
    const m = P.conceptMastery(node.id);
    const started = isStarted(node);
    return `<div class="tree-row leaf ${started ? '' : 'idle'}" style="--depth:${depth}">
      <span class="dot" style="background:${masteryColor(m.value, m.empty)}" title="${started && !m.empty ? pct(m.value) : 'not started'}"></span>
      <a class="t-title" href="#concept-${node.id}">${esc(node.title)}</a>
      ${editTree ? editBtns(node) : ''}</div>`;
  };
  const groupRows = (node, depth) => {
    const kids = P.childrenOf(t.id, node.id);
    const m = P.nodeMastery(node);
    const isOpen = editTree || open.has(node.id);
    let html = `<div class="tree-row group d${Math.min(depth, 3)}" style="--depth:${depth}">
      <button class="grp-btn" data-toggle="${node.id}" aria-expanded="${isOpen}"><span class="chev" aria-hidden="true">›</span><span class="t-title">${esc(node.title)}</span></button>
      ${bar(m.value)}<span class="num">${pct(m.value)}</span>
      ${editTree ? editBtns(node) : ''}</div>`;
    if (!isOpen) return html;
    const leafKids = kids.filter((k) => !P.childrenOf(t.id, k.id).length);
    const groupKids = kids.filter((k) => P.childrenOf(t.id, k.id).length);
    html += [...leafKids.filter(isStarted), ...leafKids.filter((k) => !isStarted(k))].map((k) => leafRow(k, depth + 1)).join('');
    html += groupKids.map((g) => groupRows(g, depth + 1)).join('');
    return html;
  };
  const tops = P.childrenOf(t.id, null);
  const rows = tops.map((n) => (P.childrenOf(t.id, n.id).length ? groupRows(n, 0) : leafRow(n, 0))).join('');
  const examBit = t.deadline && p.daysLeft ? ` · <span title="${esc(fmtDate(t.deadline))}">exam in ${p.daysLeft} day${p.daysLeft === 1 ? '' : 's'}</span>` : '';

  view().innerHTML = `
    ${helperBanner()}
    <header class="topic-head">
      <h1>${esc(t.name)}</h1>
      <div class="row gap">
        <a class="btn" id="mock" href="#exam-${t.id}">Mock exam</a>
        ${todo ? `<button class="btn primary" id="study">Study · ${todo}</button>` : p.newLeft ? `<button class="btn primary" id="more">Learn 10 more</button>` : ''}
        <div class="menu-wrap">
          <button class="icon-btn big" id="topic-menu" aria-haspopup="menu" aria-expanded="false" aria-label="More">⋯</button>
          <div class="menu" id="topic-menu-list" role="menu" hidden>
            <button role="menuitem" id="edit-topic">Topic settings</button>
            <button role="menuitem" id="open-profile">Exam profile <span class="sub">${t.examProfile?.text ? 'on' : 'not set'}</span></button>
            <button role="menuitem" id="edit-tree">${editTree ? 'Finish editing modules' : 'Edit modules'}</button>
          </div>
        </div>
      </div>
    </header>
    <div class="tp">
      <div class="tp-line"><span class="tp-pct">${pct(p.mastery.value)}</span><span class="tp-text">mastered${examBit}</span></div>
      ${bar(p.mastery.value)}
    </div>
    ${queuePanel(t)}
    <div class="panel tree">
      ${editTree ? `<div class="row between"><h3>Edit modules</h3><div class="row gap"><button class="btn small" id="add-root">＋ Group</button><button class="btn small primary" id="edit-done">Done</button></div></div>` : ''}
      ${rows || '<p class="sub">Nothing here yet. Open the menu and choose "Edit modules" to add some.</p>'}
    </div>`;

  bindQueuePanel(t);
  $('#study') && ($('#study').onclick = () => go(`#study-${t.id}`));
  $('#more') && ($('#more').onclick = () => startAhead(t.id));
  const menu = $('#topic-menu-list'), mbtn = $('#topic-menu');
  const outside = (e) => { if (!menu.contains(e.target) && !mbtn.contains(e.target)) closeMenu(); };
  const onKey = (e) => { if (e.key === 'Escape') { closeMenu(); mbtn.focus(); } };
  function closeMenu() { menu.hidden = true; mbtn.setAttribute('aria-expanded', 'false'); document.removeEventListener('click', outside, true); document.removeEventListener('keydown', onKey); }
  mbtn.onclick = () => {
    if (!menu.hidden) return closeMenu();
    menu.hidden = false; mbtn.setAttribute('aria-expanded', 'true');
    document.addEventListener('click', outside, true); document.addEventListener('keydown', onKey);
    menu.querySelector('button')?.focus();
  };
  $('#edit-topic').onclick = () => { closeMenu(); editTopicModal(t); };
  $('#open-profile').onclick = () => { closeMenu(); editTopicModal(t, { openProfile: true }); };
  $('#edit-tree').onclick = () => { closeMenu(); editTree = !editTree; rerender(); };
  $('#edit-done') && ($('#edit-done').onclick = () => { editTree = false; rerender(); });
  $$('[data-toggle]').forEach((b) => (b.onclick = () => { const g = b.dataset.toggle; open.has(g) ? open.delete(g) : open.add(g); rerender(); }));
  $('#add-root') && ($('#add-root').onclick = async () => { const n = await promptBox('New group', '', { ok: 'Add' }); if (n) { await M.addConcept(t.id, null, n.trim()); rerender(); } });
  $$('[data-move]').forEach((b) => (b.onclick = async () => { await M.moveConcept(b.dataset.move, Number(b.dataset.dir)); rerender(); }));
  $$('[data-rename]').forEach((b) => (b.onclick = async () => { const c = get('concepts', b.dataset.rename); const n = await promptBox('Rename', c.title); if (n) { await M.renameConcept(c.id, n.trim()); rerender(); } }));
  $$('[data-addchild]').forEach((b) => (b.onclick = async () => { const n = await promptBox('New module', '', { ok: 'Add' }); if (n) { await M.addConcept(t.id, b.dataset.addchild, n.trim()); rerender(); } }));
  $$('[data-delete]').forEach((b) => (b.onclick = async () => {
    const c = get('concepts', b.dataset.delete);
    const n = P.descendantLeaves(c).length;
    if (await confirmBox(`Delete "${c.title}"${n > 1 ? ` and the ${n} modules inside it` : ''}, with all its material and cards?`)) { await M.deleteConcept(c.id); rerender(); }
  }));
}

function editBtns(node) {
  return `<span class="tree-edit">
    <button class="icon" title="Move up" data-move="${node.id}" data-dir="-1">↑</button>
    <button class="icon" title="Move down" data-move="${node.id}" data-dir="1">↓</button>
    <button class="icon" title="Rename" data-rename="${node.id}">✎</button>
    ${node.parentId ? '' : `<button class="icon" title="Add a module inside" data-addchild="${node.id}">＋</button>`}
    <button class="icon danger" title="Delete" data-delete="${node.id}">✕</button></span>`;
}

function editTopicModal(t, { openProfile = false } = {}) {
  const prof = t.examProfile || {};
  let sources = [...(prof.sources || [])];
  let images = [];
  const aiOn = AI.aiReady();
  const card = modal(`
    <h2>Topic settings</h2>
    <form class="form" id="tf">
      <label>Name <input name="name" value="${esc(t.name)}" required></label>
      <label>Goal <input name="goal" value="${esc(t.goal || '')}"></label>
      <label>Exam date <input type="date" name="deadline" value="${esc(t.deadline || '')}"></label>
      ${t.course ? `<div class="nt-opts"><div class="nt-opt"><span class="set-lbl">${ico('cap')}<b>Course</b></span><span class="segmented" role="radiogroup">${COURSES.map(([v, l]) => `<label class="seg-radio"><input type="radio" name="course" value="${v}" ${t.course === v ? 'checked' : ''}><span>${l}</span></label>`).join('')}</span></div>
        <div class="nt-opt"><span class="set-lbl">${ico('exam')}<b>Exam</b></span><span class="segmented" role="radiogroup">${EXAM_KINDS.map(([v, l]) => `<label class="seg-radio"><input type="radio" name="examKind" value="${v}" ${(t.examKind || 'wissen') === v ? 'checked' : ''}><span>${l}</span></label>`).join('')}</span></div></div>
        <span class="hint">For cards written from now on.</span>` : ''}
      <label>Exam profile <textarea name="profile" id="profile-text" rows="9" class="mono" placeholder="Question types, depth, wording style and frequent topics of the real exam. Add sample exams below and the AI writes it for you, or write it yourself.">${esc(prof.text || '')}</textarea>
        <span class="hint">Short and editable. New scenario questions, mock exam questions and cards follow it. Questions you already have stay as they are.</span></label>
      <details class="profile-add" ${openProfile || !prof.text ? 'open' : ''}>
        <summary>Add a sample exam</summary>
        <textarea id="profile-src" rows="5" placeholder="Paste a sample exam, a summary of one, or links (one per line). Screenshots work too."></textarea>
        <div class="thumbs" id="profile-imgs"></div>
        <div class="row between wrap gap"><span class="sub" id="profile-msg">${sources.length ? `Read so far: ${esc(sources.join(' · '))}` : ''}</span>
          <button type="button" class="btn" id="profile-make" ${aiOn ? '' : 'disabled title="Needs an AI provider (Settings)"'}>${prof.text ? 'Read it and update the profile' : 'Read it and write the profile'}</button></div>
      </details>
      <div class="row between"><button type="button" class="btn danger ghost" id="del-topic">Delete topic</button><div class="row gap"><button type="button" class="btn ghost" id="cancel">Cancel</button><button class="btn primary">Save</button></div></div>
    </form>`, { wide: true });
  $('#cancel', card).onclick = closeModal;

  const drawImgs = () => {
    const el = $('#profile-imgs', card);
    el.innerHTML = images.map((src, i) => `<span class="thumb"><img src="${esc(src)}" alt="pasted image"><button type="button" data-rm="${i}" title="Remove">✕</button></span>`).join('');
    $$('[data-rm]', el).forEach((b) => (b.onclick = () => { images.splice(Number(b.dataset.rm), 1); drawImgs(); }));
  };
  const src = $('#profile-src', card);
  attachSmartPaste(src, (img) => { images.push(img); drawImgs(); });
  $('#profile-make', card).onclick = async (e) => {
    const btn = e.currentTarget;
    const msg = $('#profile-msg', card);
    const raw = src.value.trim();
    if (!raw && !images.length) return toast('Paste a sample exam, a summary or a link first.', { type: 'error' });
    const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
    const links = lines.length && lines.length <= 6 && lines.every((l) => /^https?:\/\/\S+$/i.test(l)) ? lines : [];
    if (links.length && !canFetchPages()) return toast(isWeb() ? 'Loading pages needs a Gemini key or a Claude API key in Settings. Paste the text instead.' : 'Loading pages is not available here. Paste the text instead.', { type: 'error', ms: 7000 });
    busy(btn, true, links.length ? 'Loading…' : 'Reading…');
    try {
      let text = raw;
      const labels = [];
      if (links.length) {
        const pages = [];
        for (const url of links) { const pg = await fetchPage(url); pages.push(`--- ${pg.title || url} ---\n${pg.text}`); labels.push(pg.title || url); }
        text = pages.join('\n\n');
        btn.innerHTML = '<span class="spin"></span>Reading…';
      } else labels.push(raw ? `pasted text (${raw.length > 1000 ? `${Math.round(raw.length / 1000)}k` : raw.length} characters)` : 'screenshots');
      const next = await AI.makeExamProfile({ topic: { ...t, name: $('[name=name]', card).value || t.name, goal: $('[name=goal]', card).value }, text, images, current: $('#profile-text', card).value });
      $('#profile-text', card).value = next;
      $('#profile-text', card).rows = Math.min(16, Math.max(9, next.split('\n').length + 1));
      sources = [...sources, ...labels].slice(-12);
      src.value = ''; images = []; drawImgs();
      msg.textContent = 'Profile written. Check it, change what is off, then Save.';
      btn.dataset.label = 'Read it and update the profile';
    } catch (err) { toast(err.message, { type: 'error', ms: 7000 }); }
    busy(btn, false);
  };

  $('#tf', card).onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    await M.updateTopic(t.id, { name: f.get('name').trim(), goal: f.get('goal').trim(), deadline: f.get('deadline'), ...(t.course ? { course: f.get('course') || t.course, examKind: f.get('examKind') || t.examKind || 'wissen' } : {}) });
    const text = f.get('profile').trim();
    if (text !== (prof.text || '').trim() || sources.length !== (prof.sources || []).length) await M.setExamProfile(t.id, { text, sources });
    closeModal(); rerender();
  };
  $('#del-topic', card).onclick = async () => {
    if (await confirmBox(`Delete "${t.name}" with all modules, material, cards and history? This cannot be undone.`)) { await M.deleteTopic(t.id); go('#today'); }
  };
}

// =====================================================================
// Module page
// =====================================================================
let editingNote = false;

/** What to say on a section without cards: where they come from and how to get them now. */
function emptyCardsHint(c) {
  const g = c.gen;
  const from = c.pages ? `pages ${c.pages[0]}–${c.pages[1]} of the script` : 'the material of this module';
  if (g?.state === 'review') return `<div class="empty-hint panel"><p>${g.n || ''} cards wait for your check.</p><p><a class="btn primary small" href="#review-${c.id}">Check them</a></p></div>`;
  if (g && ['queued', 'running'].includes(g.state)) return `<div class="empty-hint panel"><p>Cards are being written from ${from}.</p><p class="sub">They show up here for a check when they are ready.</p></div>`;
  if (g?.state === 'done' && !g.n) return `<div class="empty-hint panel"><p>Nothing to learn here: ${from} hold only examples, figures or organisation.</p>${(g.open || []).length ? `<p class="sub">${g.open.slice(0, 4).map(esc).join('<br>')}</p>` : ''}<p><button class="btn small" id="gen-now">Write cards anyway</button></p></div>`;
  if (g?.state === 'paused') return `<div class="empty-hint panel"><p>Paused: ${esc(g.error || 'the AI is resting')}.</p><p><button class="btn small" id="gen-now">Try again</button></p></div>`;
  if (Q.hasMaterial(c.topicId) && (Q.materialMap(c.topicId).get(c.id) || []).length) return `<div class="empty-hint panel"><p>No cards yet. They are written from ${from} when your plan needs them.</p><p><button class="btn primary small" id="gen-now">${icon('plus')} Write the cards now</button></p></div>`;
  return `<div class="empty-hint panel"><p>No cards yet.</p><p class="sub">Press <b>Add knowledge</b> and paste a text, a link or a screenshot.${(c.units || []).length ? ' Or use <b>Make cards from it</b> next to a unit.' : ''}</p></div>`;
}

function renderConcept(id) {
  const c = get('concepts', id);
  if (!c) return go('#today');
  const t = get('topics', c.topicId);
  const path = P.pathOf(c);
  const snippets = all('snippets').filter((s) => s.conceptId === id).sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  const all_ = P.cardsOfConcept(id).sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  const cards = all_.filter(P.isKnowledge);
  const scen = all_.filter(P.isQuiz);
  const m = P.conceptMastery(id);
  const ready = P.scenarioReady(id);
  const leaves = P.leaves(c.topicId);
  const idx = leaves.findIndex((l) => l.id === id);
  const prev = leaves[idx - 1], next = leaves[idx + 1];
  const units = c.units || [];

  view().innerHTML = `
    <nav class="crumbs"><a href="#topic-${t.id}">${esc(t.name)}</a>${path.slice(0, -1).map((p) => ` › <span>${esc(p)}</span>`).join('')}</nav>
    <header class="page-head">
      <div><h1>${esc(c.title)}</h1>
        <div class="chips">
          <span class="chip blue">${m.empty ? 'Not started' : `${pct(m.value)} mastery${m.mastered ? ' · mastered' : ''}`}</span>
          ${m.cards ? `<span class="chip">${m.cards} card${m.cards === 1 ? '' : 's'} · ${m.seen} learned</span>` : ''}
          ${scen.length ? `<span class="chip">${scen.length} scenario question${scen.length === 1 ? '' : 's'}</span>` : ''}
        </div></div>
      <div class="row gap wrap">
        ${m.cards ? `<button class="btn" id="drill">Drill</button>` : ''}
        <button class="btn primary" id="add-here">${icon('plus')} Add knowledge</button>
      </div>
    </header>

    ${units.length ? `<section class="panel units">
      <div class="row between wrap"><h3>Read on Learn</h3>${c.url ? `<a class="sub" href="${esc(c.url)}" target="_blank" rel="noopener">Module page ↗</a>` : ''}</div>
      <ol>${units.map((u, i) => `<li><span class="u-title">${esc(u.title)}</span>
        ${u.url ? `<a class="btn small ghost" href="${esc(u.url)}" target="_blank" rel="noopener">Read ↗</a>${canFetchPages() ? `<button class="btn small ghost" data-unit="${i}">Make cards from it</button>` : ''}` : ''}</li>`).join('')}</ol>
    </section>` : c.url ? `<p><a class="btn" href="${esc(c.url)}" target="_blank" rel="noopener">Read on Learn ↗</a></p>` : ''}

    ${(c.concepts || []).length ? `<section class="sec-concepts">
      <h2 class="h2">Concepts <span class="count">${c.concepts.length}</span>${c.pages ? `<span class="sub">pages ${c.pages[0]}–${c.pages[1]}</span>` : ''}</h2>
      <ul class="concept-list">${c.concepts.map((k) => { const mine = cards.filter((x) => (x.concept || '').toLowerCase() === k.title.toLowerCase()); const seen = mine.filter((x) => !isNew(x)).length;
        return `<li><span class="cl-dot" style="--m:${mine.length ? Math.round((seen / mine.length) * 100) : 0}%"></span><span class="cl-title">${esc(k.title)}</span><span class="cl-meta">${k.page ? `p. ${k.page}` : ''}${mine.length ? `${k.page ? ' · ' : ''}${seen}/${mine.length} learned` : ''}</span></li>`; }).join('')}</ul>
    </section>` : ''}

    <section class="cards-section">
      <h2 class="h2">Cards <span class="count">${cards.length}</span></h2>
      ${cards.length ? `<div class="card-grid">${cards.map(cardRow).join('')}</div>` : emptyCardsHint(c)}
    </section>

    <details class="panel fold"><summary><h3>Scenario questions <span class="count">${scen.length}</span></h3><span class="sub">${ready ? 'Part of your daily session' : 'Join your daily session once you know the cards'}</span></summary>
      ${scen.length ? `<div class="card-grid">${scen.map(cardRow).join('')}</div>` : `<p class="sub">${ready ? 'They are written for you automatically.' : 'Written automatically as soon as you have learned every card of this module.'}</p>`}
    </details>

    <details class="panel fold"><summary><h3>Saved material <span class="count">${snippets.length}</span></h3><span class="sub">What your cards were made from</span></summary>
      ${snippets.length ? snippets.map(snippetHtml).join('') : '<p class="sub">Nothing saved yet.</p>'}
    </details>

    <details class="panel fold" ${editingNote ? 'open' : ''}><summary><h3>Summary note <span class="count">optional</span></h3><span class="sub">${c.note ? 'Written' : 'Only if you want an overview'}</span></summary>
      <div class="row end gap">
        ${editingNote ? '' : `<button class="btn small" id="edit-note">${c.note ? 'Edit' : 'Write by hand'}</button>`}
        ${editingNote ? '' : `<button class="btn small" id="distill" ${AI.aiReady() && snippets.length ? '' : 'disabled title="Needs saved material and AI"'}>${c.note ? 'Rewrite with AI' : 'Summarize material with AI'}</button>`}
      </div>
      ${editingNote
        ? `<textarea id="note-text" rows="12" class="mono">${esc(c.note || '')}</textarea><div class="row end gap"><button class="btn ghost" id="note-cancel">Cancel</button><button class="btn primary" id="note-save">Save note</button></div>`
        : c.note ? `<div class="md note">${md(c.note)}</div>` : ''}
    </details>

    <nav class="row between pager">${prev ? `<a href="#concept-${prev.id}">← ${esc(prev.title)}</a>` : '<span></span>'}${next ? `<a href="#concept-${next.id}">${esc(next.title)} →</a>` : '<span></span>'}</nav>`;

  $('#add-here').onclick = () => openAdd({ conceptId: id });
  $('#gen-now') && ($('#gen-now').onclick = async () => { if (!AI.aiReady()) return toast('Set up an AI key in the settings first.', { type: 'bad' }); if (c.gen?.state === 'paused') await Q.resume({ force: true }); else { if (c.gen?.state === 'done') await M.setGen(id, null); await Q.enqueue(id); } toast('Writing the cards. They show up here for a check.'); rerender(); });
  $$('[data-unit]').forEach((b) => (b.onclick = () => { const u = units[Number(b.dataset.unit)]; openAdd({ conceptId: id, url: u.url }); }));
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
  bindSnippetActions();
  bindCardActions();
}

// =====================================================================
// Add knowledge: the one way in. Paste text, a screenshot or a link,
// the AI picks the module, choose a depth, check the cards, save.
// =====================================================================
const addMode = () => { try { return localStorage.getItem('addMode') === 'cards' ? 'cards' : 'quiz'; } catch { return 'quiz'; } };
const setAddMode = (m) => { try { localStorage.setItem('addMode', m); } catch { /* ignore */ } };


function conceptSelect(topicId, selected, id = 'concept', { auto = false, quiet = false } = {}) {
  const tops = P.childrenOf(topicId, null);
  let html = `<select id="${id}" name="concept" ${quiet ? 'class="quiet" aria-label="Module"' : ''}>${auto ? `<option value="">${quiet ? 'Module: AI picks' : '✦ Let AI choose'}</option>` : '<option value="">Choose a module…</option>'}`;
  for (const top of tops) {
    const ls = P.descendantLeaves(top);
    if (ls.length === 1 && ls[0].id === top.id) { html += `<option value="${top.id}" ${top.id === selected ? 'selected' : ''}>${esc(top.title)}</option>`; continue; }
    html += `<optgroup label="${esc(top.title)}">${ls.map((l) => `<option value="${l.id}" ${l.id === selected ? 'selected' : ''}>${esc(l.title)}</option>`).join('')}</optgroup>`;
  }
  return html + '</select>';
}

function openAdd({ conceptId = '', url = '' } = {}) {
  const topics = all('topics');
  if (!topics.length) return toast('Create a topic first.');
  const from = conceptId ? get('concepts', conceptId) : null;
  const lastTopic = localStorage.getItem('lastTopic');
  let tId = from?.topicId || (topics.some((t) => t.id === lastTopic) ? lastTopic : topics[0].id);
  const aiOn = AI.aiReady();
  let images = [];
  let source = { title: '', url: '' };
  let candidates = [];
  let manual = !aiOn;
  const keep = { text: '', sourceHtml: '' }; // what was pasted survives switching between quiz and flashcards

  const pill = (name, items, on) => `<div class="pill" role="radiogroup">${items.map(([v, label]) => `<label><input type="radio" name="${name}" value="${v}" ${v === on ? 'checked' : ''}><span>${label}</span></label>`).join('')}</div>`;
  const box = modal(`<div class="add-sheet">
    <div class="row between"><h2>${get('topics', tId)?.template === 'pl300' ? 'Add a module' : 'Add knowledge'}</h2><button class="icon" id="add-close" title="Close (Esc)">✕</button></div>
    <div id="add-body"></div>
    <div class="add-bar" id="add-bar">
      ${pill('add-mode', [['quiz', 'Quiz'], ['cards', 'Flashcards']], addMode())}
      <span id="depth-slot"></span>
      <span class="add-where">
        ${topics.length > 1 ? `<select id="add-topic" class="quiet" aria-label="Topic">${topics.map((t) => `<option value="${t.id}" ${t.id === tId ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select>` : ''}
        <span id="add-slot">${conceptSelect(tId, conceptId, 'add-concept', { auto: aiOn, quiet: true })}</span>
      </span>
    </div>
    <p class="sub" id="add-reason"></p>
    <div class="row between gap add-actions" id="add-actions"></div>
    <div id="add-preview"></div>
  </div>`, { wide: true });
  $('#add-close', box).onclick = closeModal;
  const conceptOf = () => get('concepts', $('#add-concept', box).value);

  // actions and the depth switch follow the mode; the pasted text stays where it is
  const drawControls = () => {
    const mode = addMode();
    const c = conceptOf();
    $('#depth-slot', box).innerHTML = mode === 'cards' ? pill('depth', [['core', 'Core'], ['exam', 'Exam'], ['deep', 'Deep']], c?.depth || 'core') : '';
    $('#add-actions', box).innerHTML = mode === 'quiz'
      ? '<span></span><button type="button" class="btn primary" id="quiz-save">Add to training</button>'
      : '<button type="button" class="linkish muted" id="to-manual">Write it myself</button><button type="button" class="btn primary" id="make-many">Make cards</button>';
    if (mode === 'quiz') {
      $('#quiz-save', box).onclick = (e) => quizMe(e.currentTarget, false);
    } else {
      $('#to-manual', box).onclick = () => { manual = true; draw(); };
      $('#make-many', box).onclick = (e) => make(e.currentTarget, 0);
    }
  };

  const draw = () => {
    const body = $('#add-body', box);
    $('#add-bar', box).hidden = manual;
    $('#add-actions', box).hidden = manual;
    if (manual) {
      body.innerHTML = `
        <form class="form" id="add-manual">
          <label>Question <textarea name="front" rows="2" required></textarea></label>
          <label>Answer <textarea name="back" rows="4" required></textarea></label>
          <div class="row between wrap gap">${aiOn ? '<button type="button" class="linkish muted" id="to-ai">← Back</button>' : '<span class="sub">Set up an AI in Settings to let it write cards.</span>'}
            <button class="btn primary">Save card</button></div>
        </form>`;
      $('#to-ai', body) && ($('#to-ai', body).onclick = () => { manual = false; draw(); });
      $('#add-manual', body).onsubmit = async (e) => {
        e.preventDefault();
        const c = conceptOf();
        if (!c) return toast('Choose a module first.', { type: 'error' });
        const f = new FormData(e.target);
        await M.addManualCard(c, { type: 'flashcard', front: f.get('front').trim(), back: f.get('back').trim() });
        done(c, 1);
      };
      setTimeout(() => $('textarea', body)?.focus(), 30);
      return;
    }
    body.innerHTML = `
      <textarea id="add-text" rows="7" placeholder="${get('topics', tId)?.template === 'pl300' ? 'Paste a link to a Learn module, its text or a screenshot' : 'Paste a text, a link or a screenshot'}"></textarea>
      <div class="thumbs" id="add-imgs"></div>
      <p class="sub" id="add-source"></p>`;
    const ta = $('#add-text', body);
    if (keep.text) ta.value = keep.text;
    if (keep.sourceHtml) $('#add-source', body).innerHTML = keep.sourceHtml;
    attachSmartPaste(ta, (src) => { images.push(src); drawImgs(); });
    ta.addEventListener('paste', (e) => {
      const txt = e.clipboardData?.getData('text/plain')?.trim() || '';
      if (isUrl(txt) && !ta.value.trim()) setTimeout(() => loadLink(txt), 0);
    });
    ta.addEventListener('input', () => { keep.text = ta.value; });
    drawControls();
    drawImgs();
    setTimeout(() => ta.focus(), 30);
  };
  const drawImgs = () => {
    const el = $('#add-imgs', box);
    if (!el) return;
    el.innerHTML = images.map((src, i) => `<span class="thumb"><img src="${esc(src)}" alt="pasted image"><button type="button" data-rm="${i}" title="Remove">✕</button></span>`).join('');
    $$('[data-rm]', el).forEach((b) => (b.onclick = () => { images.splice(Number(b.dataset.rm), 1); drawImgs(); }));
  };
  const isUrl = (v) => /^https?:\/\/\S+$/i.test((v || '').trim());
  const loadLink = async (link) => {
    if (!canFetchPages()) { toast(isWeb() ? 'Loading pages needs a Gemini key or a Claude API key in Settings. Copy the page text in instead.' : 'Loading pages is not available here. Copy the text in instead.', { type: 'error', ms: 7000 }); return false; }
    const ta = $('#add-text', box);
    const src = $('#add-source', box);
    src.innerHTML = '<span class="spin"></span> Loading the page…';
    ta.disabled = true;
    try {
      const page = await fetchPage(link.trim());
      ta.value = page.text;
      keep.text = page.text;
      source = { title: page.title.replace(/ - Training \| Microsoft Learn$/, ''), url: link.trim() };
      src.innerHTML = `Loaded <a href="${esc(source.url)}" target="_blank" rel="noopener">${esc(source.title)}</a>. Delete what you do not need, or use all of it.`;
      keep.sourceHtml = src.innerHTML;
      ta.scrollTop = 0;
      return true;
    } catch (err) { src.textContent = ''; toast(err.message, { type: 'error', ms: 7000 }); return false; }
    finally { ta.disabled = false; }
  };

  const make = async (btn, exactly) => {
    const ta = $('#add-text', box);
    if (!ta.value.trim() && !images.length) return toast('Paste something first.', { type: 'error' });
    if (isUrl(ta.value) && !images.length && !(await loadLink(ta.value))) return;
    busy(btn, true, 'Writing…');
    try {
      const c = await resolveConcept(btn, 'Writing…');
      if (!c) return busy(btn, false);
      const depth = $('input[name=depth]:checked', box).value;
      const existing = all('cards').filter((x) => x.conceptId === c.id && P.isKnowledge(x)).map((x) => x.front);
      candidates = await AI.makeCards({ topic: get('topics', c.topicId), path: P.pathOf(c), concept: c, text: ta.value, images, depth, exactly, existing });
      if (!candidates.length) toast('No card came back. Try again or add more material.', { type: 'error' });
      drawPreview();
    } catch (err) { toast(err.message, { type: 'error', ms: 7000 }); }
    busy(btn, false);
  };

  /** The chosen module, or (when set to automatic) the one the AI picks. null when none can be found. */
  const resolveConcept = async (btn, nextLabel) => {
    let c = conceptOf();
    if (c) return c;
    const ta = $('#add-text', box);
    btn.innerHTML = '<span class="spin"></span>Finding the module…';
    const list = P.leaves(tId).map((l) => ({ id: l.id, path: P.pathOf(l).join(' > ') }));
    const hit = await AI.routeSnippet({ topic: get('topics', tId), text: ta.value, images, concepts: list });
    if (!hit) { toast('Could not tell where this belongs. Pick the module above.', { type: 'error' }); return null; }
    $('#add-concept', box).value = hit.conceptId;
    c = conceptOf();
    $('#add-reason', box).innerHTML = `The AI put this into <b>${esc(c.title)}</b>. Change it below if that is wrong.`;
    btn.innerHTML = `<span class="spin"></span>${esc(nextLabel)}`;
    return c;
  };

  // ---- Quiz questions: written from the pasted module, saved to the deck, then answered as a study session ----
  const quizMe = async (btn, start) => {
    const ta = $('#add-text', box);
    if (!ta.value.trim() && !images.length) return toast('Paste the link to the module (or its text) first.', { type: 'error' });
    if (isUrl(ta.value) && !images.length && !(await loadLink(ta.value))) return;
    busy(btn, true, 'Writing questions…');
    try {
      const c = await resolveConcept(btn, 'Writing questions…');
      if (!c) return busy(btn, false);
      const existing = all('cards').filter((x) => x.conceptId === c.id && P.isQuiz(x)).map((x) => x.front);
      const qs = await AI.generateModuleQuiz({ topic: get('topics', c.topicId), concept: c, text: ta.value, images, existing });
      if (!qs.length) { busy(btn, false); return toast('No questions came back. Try again or paste more of the module.', { type: 'error' }); }
      const material = ta.value.trim();
      const stored = await Promise.all(images.map(saveImage));
      const snip = (material || stored.length) ? await M.addSnippet({ topicId: c.topicId, conceptId: c.id, kind: source.url ? 'link' : 'text', url: source.url, title: source.title, text: material, images: stored }) : null;
      const rows = await M.addQuizQuestions(c.topicId, qs.map((q) => ({ ...q, conceptId: c.id, fromModule: true, sourceIds: snip ? [snip.id] : [] })));
      try { localStorage.setItem('lastTopic', c.topicId); } catch { /* ignore */ }
      closeModal();
      if (start) {
        session = newSession(c.topicId, rows.map((r) => r.id), false, `Quiz · ${c.title}`);
        go(`#study-${c.topicId}`);
      } else {
        toast(`${rows.length} questions for ${c.title} added to your training.`, { type: 'ok', ms: 6000 });
        rerender();
      }
    } catch (err) { busy(btn, false); toast(err.message, { type: 'error', ms: 7000 }); }
  };

  const drawPreview = () => {
    const el = $('#add-preview', box);
    if (!candidates.length) { el.innerHTML = ''; return; }
    el.innerHTML = `<div class="preview">
      <p class="sub">${candidates.length === 1 ? 'Check the card, edit it if needed, then save.' : 'Untick what you do not want, edit if needed, then save.'}</p>
      ${candidates.map((cd, i) => `<div class="cand">
        ${candidates.length > 1 ? `<input type="checkbox" data-pick="${i}" checked aria-label="Keep card ${i + 1}">` : ''}
        <div class="cand-body"><textarea data-front="${i}" rows="2" aria-label="Question">${esc(cd.front)}</textarea><textarea data-back="${i}" rows="${Math.min(8, Math.max(2, cd.back.split('\n').length + 1))}" aria-label="Answer">${esc(cd.back)}</textarea></div></div>`).join('')}
      <div class="row end gap"><button type="button" class="btn ghost" id="discard">Discard</button><button type="button" class="btn dark" id="save">Save</button></div></div>`;
    const count = () => { const n = candidates.length === 1 ? 1 : $$('[data-pick]:checked', el).length; $('#save', el).textContent = `Save ${n === 1 ? 'card' : `${n} cards`}`; $('#save', el).disabled = !n; };
    $$('[data-pick]', el).forEach((cb) => (cb.onchange = count));
    $('#discard', el).onclick = () => { candidates = []; drawPreview(); };
    $('#save', el).onclick = async (e) => {
      const c = conceptOf(); if (!c) return toast('Choose a module first.', { type: 'error' });
      const picked = candidates.map((cd, i) => ({ type: 'flashcard', front: $(`[data-front="${i}"]`, el).value.trim(), back: $(`[data-back="${i}"]`, el).value.trim(), keep: candidates.length === 1 || $(`[data-pick="${i}"]`, el).checked }))
        .filter((x) => x.keep && x.front && x.back);
      if (!picked.length) return;
      busy(e.target, true, 'Saving…');
      try {
        const ta = $('#add-text', box);
        let snip = null;
        if (ta.value.trim() || images.length) {
          const stored = await Promise.all(images.map(saveImage));
          snip = await M.addSnippet({ topicId: c.topicId, conceptId: c.id, kind: source.url ? 'link' : 'text', url: source.url, title: source.title, text: ta.value.trim(), images: stored });
        }
        await M.addCards(c, picked, { sourceIds: snip ? [snip.id] : [] });
        done(c, picked.length);
      } catch (err) { busy(e.target, false); toast(err.message, { type: 'error' }); }
    };
    count();
    $('textarea', el)?.focus();
  };

  const done = (c, n) => {
    try { localStorage.setItem('lastTopic', c.topicId); } catch { /* ignore */ }
    closeModal();
    const here = location.hash === `#concept-${c.id}`;
    toast(`${n} card${n === 1 ? '' : 's'} added to ${c.title}`, { type: 'ok', action: here ? null : { label: 'Open', run: () => go(`#concept-${c.id}`) } });
    rerender();
  };

  box.addEventListener('change', async (e) => {
    if (e.target.name === 'add-mode') { setAddMode(e.target.value); candidates = []; drawPreview(); drawControls(); return; }
    if (e.target.name === 'depth') { const cc = conceptOf(); if (cc && cc.depth !== e.target.value) await M.setDepth(cc.id, e.target.value); return; }
    if (e.target.id === 'add-topic') { tId = e.target.value; $('#add-slot', box).innerHTML = conceptSelect(tId, '', 'add-concept', { auto: aiOn, quiet: true }); }
    if (e.target.id === 'add-concept') {
      $('#add-reason', box).textContent = '';
      const c = conceptOf();
      const radio = c && $(`input[name=depth][value=${c.depth || 'core'}]`, box);
      if (radio) radio.checked = true;
    }
  });
  draw();
  if (url) loadLink(url);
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
    const card = modal(`<h2>Move material</h2><label>To module ${conceptSelect(s.topicId, s.conceptId, 'mv')}</label><div class="row end gap"><button class="btn ghost" id="c">Cancel</button><button class="btn primary" id="ok">Move</button></div>`);
    $('#c', card).onclick = closeModal;
    $('#ok', card).onclick = async () => { if (!$('#mv', card).value) return; await M.moveSnippet(s.id, $('#mv', card).value); closeModal(); toast('Moved'); rerender(); };
  }));
}

function cardFaceHtml(c) {
  if (c.type === 'mc') return `<div class="md card-q">${md(c.front)}</div><ol class="opts">${c.options.map((o, i) => `<li class="${correctSet(c).includes(i) ? 'right' : ''}">${esc(o)}</li>`).join('')}</ol>${c.explanation ? `<div class="sub md">${md(c.explanation)}</div>` : ''}`;
  const img = c.image ? `<img class="card-img" src="${esc(c.image)}" alt="">` : '';
  return `<div class="md card-q">${md(c.front)}</div>${c.imageOnBack ? '' : img}<div class="md card-a">${md(c.back)}</div>${c.imageOnBack ? img : ''}`;
}

function cardRow(c) {
  let chip, meta = '';
  if (c.status === 'suspended') chip = '<span class="chip">Suspended</span>';
  else if (isNew(c)) { chip = `<span class="chip yellow">${P.isQuiz(c) ? 'Scenario · new' : 'New'}</span>`; meta = 'not studied yet'; }
  else { chip = `<span class="chip blue">${P.isQuiz(c) ? 'Scenario' : 'Learned'}</span>`; meta = `${pct(recall(c.srs))} · ${relDue(c.srs.due)}`; }
  return `<article class="card-row ${c.status}">
    <div class="card-top">${chip}<span class="grow"></span><span class="sub">${meta}</span></div>
    <div class="card-body">${cardFaceHtml(c)}</div>
    <div class="card-actions">
      <button class="linkish" data-edit-card="${c.id}">Edit</button>
      ${!isNew(c) ? `<button class="linkish muted" data-reset="${c.id}" title="Forget all answers to this card and start it as new">Reset</button>` : ''}
      <button class="linkish muted" data-suspend="${c.id}">${c.status === 'suspended' ? 'Unsuspend' : 'Suspend'}</button>
      <button class="linkish danger" data-del-card="${c.id}">Delete</button>
    </div></article>`;
}

function bindCardActions(after = rerender) {
  $$('[data-del-card]').forEach((b) => (b.onclick = async () => { await M.deleteCards([b.dataset.delCard]); after(); }));
  $$('[data-reset]').forEach((b) => (b.onclick = async () => {
    const c = get('cards', b.dataset.reset);
    if (await confirmBox('Reset this card? It forgets its learning history and comes back as new.', { ok: 'Reset' })) { await M.resetCard(c.id); toast('Card reset'); after(); }
  }));
  $$('[data-suspend]').forEach((b) => (b.onclick = async () => { const c = get('cards', b.dataset.suspend); await M.updateCard(c.id, { status: c.status === 'suspended' ? 'active' : 'suspended' }); after(); }));
  $$('[data-edit-card]').forEach((b) => (b.onclick = () => { const c = get('cards', b.dataset.editCard); cardEditor({ concept: get('concepts', c.conceptId), card: c, after }); }));
}

function cardEditor({ concept, card, after = rerender }) {
  const c = card;
  const opts = c.options?.length ? c.options : ['', '', '', ''];
  const mc = c.type === 'mc';
  const box = modal(`
    <h2>Edit ${mc ? 'scenario question' : 'card'}</h2>
    <p class="sub">${esc(concept.title)}</p>
    <form class="form" id="cf">
      <label>${mc ? 'Question' : 'Question'} <textarea name="front" rows="3" required autofocus>${esc(c.front)}</textarea><span class="hint">Markdown works. Paste a screenshot to put an image on the card.</span></label>
      <div id="img-slot"></div>
      ${mc ? `${opts.map((o, i) => `<label class="opt"><input type="checkbox" name="correct" value="${i}" ${correctSet(c).includes(i) ? 'checked' : ''} title="Correct answer"><input name="opt${i}" value="${esc(o)}" placeholder="Option ${i + 1}"></label>`).join('')}
        <span class="hint">Tick the correct option. Tick several for a multiple-answer question.</span>
        <label>Explanation <textarea name="explanation" rows="2">${esc(c.explanation || '')}</textarea></label>`
        : `<label>Answer <textarea name="back" rows="4">${esc(c.back)}</textarea></label>`}
      <div class="row end gap"><button type="button" class="btn ghost" id="cancel">Cancel</button><button class="btn primary">Save</button></div>
    </form>`, { wide: true });
  let image = c.image || '';
  const form = $('#cf', box);
  const setImg = (src) => { image = src; $('#img-slot', box).innerHTML = src ? `<div class="thumbs"><img src="${esc(src)}"><button type="button" class="btn small ghost" id="rm-img">Remove image</button></div>` : ''; $('#rm-img', box) && ($('#rm-img', box).onclick = () => setImg('')); };
  setImg(image);
  attachSmartPaste(form.front, setImg);
  $('#cancel', box).onclick = closeModal;
  form.onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    let img = image;
    if (img && img.startsWith('data:')) { try { img = await saveImage(img); } catch (err) { return toast(`Image could not be saved: ${err.message}`, { type: 'error' }); } }
    const data = { front: f.get('front').trim(), image: img };
    if (mc) {
      const options = opts.map((_, i) => (f.get(`opt${i}`) || '').trim());
      const filled = options.filter(Boolean);
      const ticked = f.getAll('correct').map(Number).filter((i) => options[i]).map((i) => options.slice(0, i).filter(Boolean).length).sort((a, b) => a - b);
      if (filled.length < 2 || !ticked.length || ticked.length >= filled.length) return toast('Give at least two options and tick the correct one (not all of them).', { type: 'error' });
      data.options = filled; data.correct = ticked[0]; data.correctSet = ticked.length > 1 ? ticked : null; data.explanation = f.get('explanation').trim();
    } else data.back = f.get('back').trim();
    await M.updateCard(c.id, data);
    closeModal();
    after();
  };
}

// =====================================================================
// Scenario questions: written in the background once a module is known
// =====================================================================
let writingScenarios = false;

async function autoScenarios(topicId) {
  if (writingScenarios || !AI.aiReady() || !navigator.onLine) return;
  const t = get('topics', topicId);
  if (!t) return;
  const targets = P.needScenarios(topicId).slice(0, 2);
  if (!targets.length) return;
  writingScenarios = true;
  let made = 0;
  try {
    for (const c of targets) made += (await writeScenarios(t, c, 3)).length;
  } catch (e) { console.warn('scenario questions', e); }
  writingScenarios = false;
  if (made) toast(`${made} new scenario questions for ${targets.map((c) => c.title).join(' and ')}. They show up in your daily session.`, { type: 'ok', ms: 6000 });
}

async function writeScenarios(t, concept, count) {
  const own = all('cards').filter((c) => c.conceptId === concept.id && c.status === 'active' && P.isKnowledge(c));
  if (!own.length) return [];
  // neighbouring modules give material for tempting wrong options
  const sibs = concept.parentId ? P.childrenOf(t.id, concept.parentId).filter((s) => s.id !== concept.id).map((s) => s.id) : [];
  const near = all('cards').filter((c) => sibs.includes(c.conceptId) && c.status === 'active' && P.isKnowledge(c)).slice(0, 20);
  const cards = [...own, ...near].map((c) => ({ id: c.id, conceptId: c.conceptId, concept: get('concepts', c.conceptId).title, front: c.front, back: c.back }));
  const existing = all('cards').filter((c) => c.conceptId === concept.id && P.isQuiz(c)).map((c) => c.front);
  const qs = await AI.generateQuiz({ topic: t, scope: `${concept.title}. Every question must test the cards of "${concept.title}"; cards of other modules are only for wrong options.`, cards, count, existing });
  const mine = qs.map((q) => ({ ...q, conceptId: concept.id }));
  return mine.length ? M.addQuizQuestions(t.id, mine) : [];
}

// =====================================================================
// Study session: knowledge cards plus scenario questions
// =====================================================================
function startDrill(conceptIds) {
  const q = P.drillQueue(conceptIds);
  if (!q.length) return toast('These modules have no active cards.');
  const first = get('concepts', conceptIds[0]);
  session = newSession(first.topicId, q, true);
  go(`#study-${first.topicId}`);
}

function renderStudy(topicId) {
  const t = get('topics', topicId);
  if (!t) return go('#today');
  if (!session || session.topicId !== topicId) session = newSession(topicId, P.buildQueue(t), false);
  drawStudy();
}

function drawStudy() {
  const s = session;
  const t = get('topics', s.topicId);
  if (!s.queue.length) {
    const p = P.topicPlan(t);
    const later = nextDueToday(t);
    setFocus(false);
    view().innerHTML = `<div class="study-done panel"><h1>Done for now</h1>
      <p>${s.done} answers · ${s.stats.ok} remembered · ${s.stats.again} to repeat</p>
      ${later ? `<p class="sub">${later.n} card${later.n === 1 ? '' : 's'} come${later.n === 1 ? 's' : ''} back at ${later.at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })} for one more quick check.</p>` : ''}
      <p class="sub">Topic mastery ${pct(p.mastery.value)} · ${p.mastery.mastered} of ${p.mastery.leaves} modules mastered</p>
      <div class="row gap center">${p.newLeft ? `<button class="btn" id="more">Learn 10 more new cards</button>` : ''}<a class="btn primary" href="#today">Back to Today</a></div></div>`;
    session = null;
    $('#more') && ($('#more').onclick = () => startAhead(t.id));
    autoScenarios(t.id);
    return;
  }
  const card = get('cards', s.queue[0]);
  if (!card || card.status !== 'active') { s.queue.shift(); return drawStudy(); }
  const concept = get('concepts', card.conceptId);
  const fresh = isNew(card);
  const now = new Date();
  const mc = card.type === 'mc';
  const multi = mc && isMulti(card);
  const checked = mc && s.chosen != null;
  const picks = checked ? s.chosen : (s.picks || []);
  let answer = '';
  if (mc) {
    const order = s.order[card.id] || (s.order[card.id] = shuffle([...card.options.keys()]));
    const want = correctSet(card);
    const ok = checked && isRight(card, picks);
    answer = `<ol class="mc">${order.map((oi, pos) => {
      const st = checked ? (want.includes(oi) ? 'right' : picks.includes(oi) ? 'wrong' : 'dim') : (picks.includes(oi) ? 'picked' : '');
      const mark = st === 'right' ? '✓' : st === 'wrong' ? '✕' : 'ABCDEF'[pos];
      return `<li><button class="mc-opt ${st}" data-opt="${oi}" ${checked ? 'disabled' : ''}><span class="badge">${mark}</span><span>${esc(card.options[oi])}</span><kbd>${pos + 1}</kbd></button></li>`;
    }).join('')}</ol>
    ${checked ? `<div class="feedback ${ok ? 'ok' : 'bad'}"><b>${ok ? 'Correct.' : 'Not quite.'}</b> ${card.explanation ? `<span class="md inline">${md(card.explanation)}</span>` : ''}</div>` : ''}`;
  }
  let below = '';
  if (mc) below = checked ? `<button class="btn reveal-btn" id="continue">Continue <kbd>Space</kbd></button>` : multi ? `<button class="btn reveal-btn" id="check" ${picks.length ? '' : 'disabled'}>Check answer <kbd>Space</kbd></button>` : '';
  else if (!s.revealed) below = `<button class="btn reveal-btn" id="reveal">Show answer <kbd>Space</kbd></button>`;
  else {
    const intervals = preview(card.srs);
    below = `<div class="grades" role="group" aria-label="How well did you know it?">${GRADES.map((g) => `<button class="grade g${g.grade}" data-grade="${g.grade}"><b>${g.label}</b><span>${humanInterval(now, intervals[g.grade])}</span><kbd>${g.key}</kbd></button>`).join('')}</div>`;
  }
  const total = s.done + s.queue.length;
  setFocus(true);
  view().innerHTML = `
    <div class="study">
      <div class="study-top">
        <a href="#today" class="end-link" aria-label="End session" title="End session">✕</a>
        <div class="progress" role="progressbar" aria-label="Progress" aria-valuenow="${s.done}" aria-valuemin="0" aria-valuemax="${total}"><span style="width:${(s.done / Math.max(1, total)) * 100}%"></span></div>
        <span class="sub nowrap">${s.label ? `${esc(s.label)} · ` : s.drill ? 'Drill · ' : ''}${s.done + 1} of ${total}</span>
        ${s.undo.length ? '<button class="linkish" id="undo">Undo <kbd>Z</kbd></button>' : ''}
      </div>
      <div class="study-stage">
        <div class="stack" aria-hidden="true"></div>
        <article class="study-card">
          <div class="row between wrap gap"><a class="chip blue" href="#concept-${concept.id}">${esc(P.pathOf(concept).slice(-2).join(' › '))}</a>${mc ? `<span class="chip yellow">${card.beyond ? 'Beyond the module' : 'Question'}</span>${multi ? '<span class="chip">Multiple answers</span>' : ''}` : fresh ? '<span class="chip yellow">New card</span>' : ''}</div>
          <div class="question md">${md(card.front)}</div>
          ${card.image && !card.imageOnBack ? `<img class="card-img" src="${esc(card.image)}" alt="">` : ''}
          ${!mc && s.revealed ? `<div class="answer md">${md(card.back)}</div>${card.image && card.imageOnBack ? `<img class="card-img" src="${esc(card.image)}" alt="">` : ''}` : ''}
          ${answer}
        </article>
      </div>
      <div class="study-below">${below}</div>
      <div class="row center gap study-tools"><button class="linkish muted" id="edit-cur">Edit (E)</button><button class="linkish muted" id="susp-cur">Suspend</button><button class="linkish muted" id="reset-cur">Reset</button></div>
    </div>`;
  { const sc = $('.study-card'); if (sc && s.enteredId !== card.id) { sc.classList.add('enter'); s.enteredId = card.id; }
    const bar = $('.progress span'); if (bar && s.prevPct != null) { const to = bar.style.width; bar.style.width = `${s.prevPct}%`; requestAnimationFrame(() => requestAnimationFrame(() => { bar.style.width = to; })); }
    s.prevPct = (s.done / Math.max(1, total)) * 100; }
  s.cardId = card.id;
  $('#reveal') && ($('#reveal').onclick = reveal);
  $('#continue') && ($('#continue').onclick = () => grade(isRight(card, s.chosen) ? Rating.Good : Rating.Again));
  $('#check') && ($('#check').onclick = checkPicks);
  $$('[data-opt]').forEach((b) => (b.onclick = () => choose(Number(b.dataset.opt))));
  $$('[data-grade]').forEach((b) => (b.onclick = () => grade(Number(b.dataset.grade))));
  $('#undo') && ($('#undo').onclick = undo);
  $('#edit-cur').onclick = () => cardEditor({ concept, card, after: drawStudy });
  $('#susp-cur').onclick = async () => { await M.updateCard(card.id, { status: 'suspended' }); s.queue.shift(); s.chosen = null; s.picks = []; toast('Card suspended'); drawStudy(); };
  $('#reset-cur').onclick = async () => { if (await confirmBox('Reset this card? It forgets its learning history and comes back as new.', { ok: 'Reset' })) { await M.resetCard(card.id); toast('Card reset'); drawStudy(); } };
}

function reveal() { session.revealed = true; drawStudy(); }
function choose(i) {
  const card = get('cards', session.cardId);
  if (session.chosen != null || card.type !== 'mc' || i >= card.options.length) return;
  if (isMulti(card)) {
    const p = session.picks || (session.picks = []);
    const k = p.indexOf(i);
    if (k >= 0) p.splice(k, 1); else p.push(i);
    return drawStudy();
  }
  session.chosen = [i]; drawStudy();
}
function checkPicks() {
  const s = session;
  if (!s || s.chosen != null || !s.picks?.length) return;
  s.chosen = [...s.picks]; drawStudy();
}

async function grade(g) {
  const s = session;
  const id = s.queue.shift();
  const undoFn = await M.answerCard(id, g, Date.now() - s.shownAt);
  s.undo.push({ id, undoFn, g });
  s.done++;
  if (g === Rating.Again) s.stats.again++; else s.stats.ok++;
  // only a card you got wrong comes back later in this session; a correct answer is done for today
  const card = get('cards', id);
  if (g === Rating.Again && new Date(card.srs.due).getTime() - Date.now() < 20 * 60000) s.queue.splice(Math.min(s.queue.length, 4), 0, id);
  s.revealed = false; s.chosen = null; s.picks = []; s.shownAt = Date.now();
  delete s.order[id];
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
  s.revealed = false; s.chosen = null; s.picks = []; s.shownAt = Date.now();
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
    const order = s.order[card.id] || [];
    if (s.chosen == null && /^[1-9]$/.test(e.key)) { const oi = order[Number(e.key) - 1]; if (oi != null) { e.preventDefault(); return choose(oi); } }
    if (s.chosen == null && isMulti(card) && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); return checkPicks(); }
    if (s.chosen != null && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); return grade(isRight(card, s.chosen) ? Rating.Good : Rating.Again); }
    return;
  }
  if (!s.revealed && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); return reveal(); }
  if (s.revealed) {
    const g = GRADES.find((x) => x.key === e.key);
    if (g) { e.preventDefault(); return grade(g.grade); }
    if (e.key === ' ') { e.preventDefault(); return grade(Rating.Good); }
  }
}

function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

// =====================================================================
// Mock exam: mixed scenario questions, a timer, results at the end
// =====================================================================
let quiz = null; // running mock exam
const SEC_PER_Q = 90;

/** Exam questions of a topic that the script answers. */
const examQs = (t) => (t.examQuestions || []).filter((q) => q.inScript !== false && (q.moduleIds || []).length);

/**
 * Past exam questions one by one: the question, then the cards that answer it (the cards written for it,
 * else the cards of its sections). Nothing is graded; it is a rehearsal for open questions.
 */
function practiseExamQuestions(t) {
  const qs = examQs(t).slice().sort(() => Math.random() - 0.5);
  let i = 0, shown = false;
  const answerCards = (q) => {
    const live = all('cards').filter((c) => c.topicId === t.id && c.status === 'active' && P.isKnowledge(c));
    const direct = live.filter((c) => (c.questionIds || []).includes(q.qid));
    return direct.length ? direct : live.filter((c) => q.moduleIds.includes(c.conceptId)).slice(0, 8);
  };
  const box = modal('<div id="xq"></div>', { wide: true });
  const draw = () => {
    const q = qs[i];
    const cards = shown ? answerCards(q) : [];
    $('#xq', box).innerHTML = `
      <div class="row between"><p class="eyebrow">Question ${i + 1} of ${qs.length} · ${esc(q.doc || '')}</p><button class="icon" id="xq-close" title="Close" aria-label="Close">${ico('x')}</button></div>
      <h2 class="xq-q">${esc(q.text)}</h2>
      <p class="sub">${esc(q.moduleIds.map((id) => get('concepts', id)).filter(Boolean).map((c) => P.pathOf(c).slice(-2).join(' › ')).join(' · '))}</p>
      ${shown ? (cards.length ? `<div class="xq-cards">${cards.map((c) => `<div class="xq-card"><div class="md card-q">${md(c.front)}</div><div class="md card-a">${md(c.back)}</div>${c.image ? `<img class="card-img" src="${esc(c.image)}" alt="">` : ''}</div>`).join('')}</div>` : '<p class="sub">No cards for this question yet. They come with the cards of its section.</p>') : ''}
      <div class="nt-go">${shown ? '' : `<button class="btn primary" id="xq-show">${ico('check')}Show the answer</button>`}
        <button class="btn ${shown ? 'primary' : 'ghost'}" id="xq-next" ${i + 1 < qs.length ? '' : 'disabled'}>${ico('arrow')}Next question</button></div>`;
    $('#xq-close', box).onclick = closeModal;
    $('#xq-show', box) && ($('#xq-show', box).onclick = () => { shown = true; draw(); });
    $('#xq-next', box).onclick = () => { if (i + 1 < qs.length) { i++; shown = false; draw(); } };
  };
  draw();
}

function renderExam(topicId) {
  const topics = all('topics');
  const t = get('topics', topicId) || topics[0];
  if (!t) return go('#today');
  if (quiz && quiz.topicId === t.id) return drawExam();
  const leafIds = P.leaves(t.id).map((l) => l.id);
  const pool = P.quizStats(leafIds).questions;
  const withCards = P.leaves(t.id).filter((l) => all('cards').filter((c) => c.conceptId === l.id && c.status === 'active' && P.isKnowledge(c)).length >= 2);
  const mocks = (t.mocks || []).slice().reverse();
  const full = Math.min(40, pool);
  view().innerHTML = `
    <header class="page-head"><div><p class="eyebrow"><a href="#topic-${t.id}">← ${esc(t.name)}</a></p><h1>Mock exam</h1>
      <p class="sub">Mixed scenario questions from all modules, against the clock. You see the answers at the end, like in the real exam. ${t.examProfile?.text ? 'New questions follow your exam profile.' : `Add sample exams on the <a href="#topic-${t.id}">topic page</a> so new questions match the real exam.`}</p></div>
    </header>
    <section class="stat-tiles">
      <div class="panel"><p class="sub">Questions available</p><p class="big">${pool}</p><p class="sub">from ${new Set(all('cards').filter((c) => P.isQuiz(c) && c.topicId === t.id && c.status === 'active').map((c) => c.conceptId)).size} modules</p></div>
      <div class="panel"><p class="sub">Last mock</p><p class="big">${mocks[0] ? pct(mocks[0].right / mocks[0].n) : '–'}</p><p class="sub">${mocks[0] ? `${mocks[0].right} of ${mocks[0].n} · ${fmtDate(mocks[0].at)}` : 'None taken yet'}</p></div>
      ${t.template === 'pl300' ? '<div class="panel tile-yellow"><p class="sub">Pass mark</p><p class="big">70%</p><p class="sub">PL-300 needs 700 of 1000 points</p></div>'
        : `<div class="panel tile-yellow"><p class="sub">Past exam questions</p><p class="big">${examQs(t).length}</p><p class="sub">${examQs(t).length ? 'Practise them below' : 'Add a past exam when you create a topic'}</p></div>`}
    </section>
    ${examQs(t).length ? `<section class="panel"><div class="row between wrap gap"><div><h3>Past exam questions</h3><p class="sub">The questions of your past exams and catalogues. Answer in your head or on paper, then compare with your cards.</p></div><button class="btn primary" id="practise-exam">${ico('exam')}Practise</button></div></section>` : ''}
    <section class="panel exam-start">
      ${pool >= 5 ? `<div class="row gap wrap">
          <button class="btn primary big" id="start-full">Start · ${full} questions · ${Math.round((full * SEC_PER_Q) / 60)} min</button>
          ${pool > 12 ? `<button class="btn big" id="start-short">Short round · 10 questions · 15 min</button>` : ''}
        </div>` : `<p><b>Not enough questions yet.</b> Scenario questions are written for a module once you have learned its cards. You can also write them now for every module that has cards.</p>`}
      ${AI.aiReady() && withCards.length ? `<p class="sub top-gap">${withCards.length} module${withCards.length === 1 ? ' has' : 's have'} cards. <button class="btn small" id="write-all">Write 3 more questions for each</button></p>` : ''}
    </section>
    ${mocks.length ? `<section class="panel"><h3>Earlier mocks</h3><ul class="mock-list">${mocks.map((m) => `<li><span>${fmtDate(m.at)}</span>${bar(m.right / m.n)}<b>${pct(m.right / m.n)}</b><span class="sub">${m.right} of ${m.n} · ${m.minutes} min</span></li>`).join('')}</ul></section>` : ''}`;
  $('#practise-exam') && ($('#practise-exam').onclick = () => practiseExamQuestions(t));
  $('#start-full') && ($('#start-full').onclick = () => startExam(t.id, full));
  $('#start-short') && ($('#start-short').onclick = () => startExam(t.id, 10));
  $('#write-all') && ($('#write-all').onclick = async (e) => {
    const btn = e.target;
    busy(btn, true);
    let made = 0;
    for (const [i, c] of withCards.entries()) {
      btn.innerHTML = `<span class="spin"></span>${i + 1} of ${withCards.length}`;
      try { made += (await writeScenarios(t, c, 3)).length; } catch (err) { toast(`${c.title}: ${err.message}`, { type: 'error', ms: 6000 }); if (err instanceof AI.AIError && /key|reach|provider|allowed|limit/i.test(err.message)) break; }
    }
    toast(`${made} questions written`, { type: 'ok' });
    renderExam(t.id);
  });
}

function startExam(topicId, n) {
  const leafIds = P.leaves(topicId).map((l) => l.id);
  const ids = P.quizQueue(leafIds, n);
  if (!ids.length) return toast('No questions yet.');
  quiz = { topicId, ids, i: 0, answers: {}, flagged: new Set(), start: Date.now(), limit: ids.length * SEC_PER_Q * 1000, order: ids.map((id) => shuffle([...get('cards', id).options.keys()])), finished: false };
  clearInterval(examTimer);
  examTimer = setInterval(tickExam, 1000);
  go(`#exam-${topicId}`);
  drawExam();
}

let examTimer = null;

/** Pick an option in the mock exam: replaces the pick for one-answer questions, toggles it for multiple-answer ones. */
function pickExam(card, oi) {
  const q = quiz;
  const cur = q.answers[card.id] || [];
  q.answers[card.id] = isMulti(card) ? (cur.includes(oi) ? cur.filter((x) => x !== oi) : [...cur, oi]) : [oi];
  drawExam();
}
const rightIn = (q, id) => { const c = get('cards', id); return !!c && isRight(c, q.answers[id]); };
function tickExam() {
  if (!quiz || quiz.finished) { clearInterval(examTimer); return; }
  const left = quiz.limit - (Date.now() - quiz.start);
  const el = $('#exam-clock');
  if (el) { el.textContent = clock(left); el.classList.toggle('low', left < 5 * 60000); }
  if (left <= 0) finishExam();
}
const clock = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

function drawExam() {
  const q = quiz;
  if (q.finished) return drawExamResult();
  const card = get('cards', q.ids[q.i]);
  if (!card) { q.ids.splice(q.i, 1); q.order.splice(q.i, 1); if (!q.ids.length) { quiz = null; return renderExam(q.topicId); } q.i = Math.min(q.i, q.ids.length - 1); return drawExam(); }
  const chosen = q.answers[card.id] || [];
  setFocus(true);
  view().innerHTML = `
    <div class="study exam">
      <div class="study-top">
        <button class="end-link linkish" id="end-exam" aria-label="Stop" title="Stop">✕</button>
        <span class="exam-clock" id="exam-clock">${clock(q.limit - (Date.now() - q.start))}</span>
        <span class="sub nowrap">Question ${q.i + 1} of ${q.ids.length}</span>
        <button class="btn small" id="finish">Finish</button>
      </div>
      <article class="study-card">
        ${isMulti(card) ? '<div class="row"><span class="chip">Multiple answers</span></div>' : ''}
        <div class="question md">${md(card.front)}</div>
        <ol class="mc">${q.order[q.i].map((oi, pos) => `<li><button class="mc-opt ${chosen.includes(oi) ? 'picked' : ''}" data-opt="${oi}"><span class="badge">${'ABCDEF'[pos]}</span><span>${esc(card.options[oi])}</span><kbd>${pos + 1}</kbd></button></li>`).join('')}</ol>
      </article>
      <div class="row between exam-nav">
        <button class="btn" id="prev" ${q.i ? '' : 'disabled'}>← Back</button>
        <button class="btn ghost ${q.flagged.has(card.id) ? 'flagged' : ''}" id="flag">${q.flagged.has(card.id) ? '⚑ Marked for review' : '⚐ Mark for review'}</button>
        <button class="btn primary" id="next">${q.i + 1 < q.ids.length ? 'Next →' : 'Review answers'}</button>
      </div>
      <div class="exam-grid" aria-label="Questions">${q.ids.map((id, n) => `<button class="${n === q.i ? 'cur' : ''} ${q.answers[id]?.length ? 'done' : ''} ${q.flagged.has(id) ? 'flag' : ''}" data-jump="${n}">${n + 1}</button>`).join('')}</div>
    </div>`;
  $$('[data-opt]').forEach((b) => (b.onclick = () => pickExam(card, Number(b.dataset.opt))));
  $('#prev').onclick = () => { q.i--; drawExam(); };
  $('#next').onclick = () => { if (q.i + 1 < q.ids.length) { q.i++; drawExam(); } else confirmFinish(); };
  $('#flag').onclick = () => { q.flagged.has(card.id) ? q.flagged.delete(card.id) : q.flagged.add(card.id); drawExam(); };
  $('#finish').onclick = confirmFinish;
  $$('[data-jump]').forEach((b) => (b.onclick = () => { q.i = Number(b.dataset.jump); drawExam(); }));
  $('#end-exam').onclick = async () => { if (await confirmBox('Stop this mock exam? Your answers are not saved.', { ok: 'Stop' })) { const id = q.topicId; quiz = null; clearInterval(examTimer); renderExam(id); } };
}

async function confirmFinish() {
  const q = quiz;
  const open = q.ids.filter((id) => !q.answers[id]?.length).length;
  const flagged = q.flagged.size;
  const msg = open || flagged ? `${open ? `${open} question${open === 1 ? ' is' : 's are'} unanswered. ` : ''}${flagged ? `${flagged} marked for review. ` : ''}Finish anyway?` : 'Finish and see your result?';
  if (await confirmBox(msg, { ok: 'Finish', danger: false })) finishExam();
}

async function finishExam() {
  const q = quiz;
  if (!q || q.finished) return;
  q.finished = true;
  clearInterval(examTimer);
  q.minutes = Math.max(1, Math.round((Date.now() - q.start) / 60000));
  q.right = q.ids.filter((id) => rightIn(q, id)).length;
  for (const id of q.ids) if (q.answers[id]?.length && get('cards', id)) await M.recordQuizAnswer(id, rightIn(q, id));
  await M.saveMock(q.topicId, { n: q.ids.length, right: q.right, minutes: q.minutes });
  drawExamResult();
}

function drawExamResult() {
  const q = quiz;
  setFocus(false);
  const share = q.right / q.ids.length;
  const byMod = new Map();
  for (const id of q.ids) {
    const c = get('cards', id);
    if (!c) continue;
    const e = byMod.get(c.conceptId) || { n: 0, right: 0 };
    e.n++; if (rightIn(q, id)) e.right++;
    byMod.set(c.conceptId, e);
  }
  const mods = [...byMod.entries()].sort((a, b) => a[1].right / a[1].n - b[1].right / b[1].n);
  const weak = mods.filter(([, e]) => e.right < e.n).map(([cid]) => cid);
  const missed = q.ids.filter((id) => !rightIn(q, id));
  view().innerHTML = `
    <div class="exam-result">
      <section class="panel result-head ${share >= 0.7 ? 'pass' : 'fail'}">
        <h1>${pct(share)}</h1><p><b>${share >= 0.7 ? 'Above the pass mark.' : 'Below the 70% pass mark.'}</b> ${q.right} of ${q.ids.length} right in ${q.minutes} min.</p>
        <div class="row gap wrap">${weak.length ? `<button class="btn primary" id="drill-weak">Drill the ${weak.length} weakest module${weak.length === 1 ? '' : 's'}</button>` : ''}<button class="btn" id="back-exam">Back</button></div>
      </section>
      <section class="panel"><h3>By module</h3><ul class="weak">${mods.map(([cid, e]) => `<li><a href="#concept-${cid}">${esc(get('concepts', cid)?.title || '')}</a>${bar(e.right / e.n)}<span class="num">${e.right}/${e.n}</span></li>`).join('')}</ul></section>
      ${missed.length ? `<section class="panel"><h3>Review your misses <span class="count">${missed.length}</span></h3>${missed.map((id) => {
        const c = get('cards', id);
        const a = q.answers[id];
        return `<div class="miss"><div class="md">${md(c.front)}</div>
          <p class="sub">${!a?.length ? 'Not answered' : `Your answer: <s>${a.map((i) => esc(c.options[i])).join(' · ')}</s>`}</p>
          <p><b>Right: ${correctSet(c).map((i) => esc(c.options[i])).join(' · ')}</b></p>${c.explanation ? `<div class="sub md">${md(c.explanation)}</div>` : ''}</div>`;
      }).join('')}</section>` : ''}
    </div>`;
  const topicId = q.topicId;
  $('#back-exam').onclick = () => { quiz = null; renderExam(topicId); };
  $('#drill-weak') && ($('#drill-weak').onclick = () => { quiz = null; startDrill(weak); });
}

function examKeys(e) {
  const q = quiz;
  if (!q || q.finished) return;
  const card = get('cards', q.ids[q.i]);
  if (/^[1-9]$/.test(e.key)) { const oi = q.order[q.i][Number(e.key) - 1]; if (oi != null) { e.preventDefault(); pickExam(card, oi); } }
  else if (e.key === 'ArrowRight' || e.key === 'Enter') { e.preventDefault(); if (q.i + 1 < q.ids.length) { q.i++; drawExam(); } }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); if (q.i) { q.i--; drawExam(); } }
  else if (e.key === 'f' || e.key === 'F') { e.preventDefault(); q.flagged.has(card.id) ? q.flagged.delete(card.id) : q.flagged.add(card.id); drawExam(); }
}

// =====================================================================
// Settings
// =====================================================================
const IC = {
  plus: '<path d="M12 5v14M5 12h14"/>', clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4"/>', moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z"/>', auto: '<circle cx="12" cy="12" r="9"/><path d="M12 3v18"/><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor" stroke="none"/>',
  palette: '<path d="M12 3a9 9 0 1 0 0 18c1.4 0 2-1 1.6-2-.4-1 .2-2 1.4-2H17a4 4 0 0 0 4-4c0-5-4-10-9-10z"/>',
  up: '<path d="M12 19V5M6 11l6-6 6 6"/>', down: '<path d="M12 5v14M6 13l6 6 6-6"/>', more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>', tag: '<path d="M4 4h7l9 9-7 7-9-9z"/><circle cx="8.5" cy="8.5" r="1.2"/>', calendar: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/>',
  book: '<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z"/><path d="M4 19V5M8 7h7"/>', exam: '<path d="M7 3h10l2 2v16H5V5z"/><path d="M9 9l1.5 1.5L13 8M9 15h6"/>', list: '<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>',
  file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>', cap: '<path d="M2 9l10-5 10 5-10 5z"/><path d="M6 11v5c3 2 9 2 12 0v-5"/>', arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>', refresh: '<path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5"/>', back: '<path d="M19 12H5M11 6l-6 6 6 6"/>', check: '<path d="M5 12l5 5 9-10"/>',
  download: '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>', upload: '<path d="M12 20V9M7 13l5-5 5 5M5 4h14"/>', trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
};
const ico = (n) => `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${IC[n]}</svg>`;
const lbl = (n, t) => `<span class="set-lbl">${ico(n)}<b>${t}</b></span>`;
const THEMES = [['auto', 'Auto', 'auto'], ['light', 'Light', 'sun'], ['dark', 'Dark', 'moon']];
const LEARN = {
  relaxed: { label: 'Relaxed', r: 0.85, m: 0.85, hint: 'Fewer reviews. You forget a little more between them.' },
  normal: { label: 'Normal', r: 0.9, m: 0.9, hint: 'A solid balance. You should remember about 9 of 10 cards when they come up.' },
  intensive: { label: 'Intensive', r: 0.95, m: 0.95, hint: 'More reviews. Best for the last weeks before the exam.' },
};
const MODE_HINT = {
  free: 'Free tiers of Gemini, Groq and others. They are tried from top to bottom, and the app moves on when a limit is reached or a service is busy.',
  claude: 'Pay per use at Anthropic. Best quality and no daily limits.',
  ollama: 'A model that runs on this computer. Needs the local helper.',
  builtin: 'Claude on your own Claude account. No key needed.',
  none: 'Nothing is written by AI. You can still add cards by hand.',
};

function applyTheme(t) {
  const theme = t === 'light' || t === 'dark' ? t : 'auto';
  if (theme === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = theme;
  try { localStorage.setItem('lt-theme', theme); } catch { /* private mode */ }
  try { localStorage.removeItem('lt-look'); } catch { /* private mode */ }
  const dark = theme === 'dark' || (theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#0E1014' : '#1D3BD1');
}

function renderSettings() {
  const s = settings();
  const near = (a, b) => Math.abs(a - b) < 0.001;
  // everything you can change lives in st; every change is saved a moment later
  const st = {
    provider: s.provider, theme: s.theme, chain: s.chain.map((e) => ({ ...e })),
    claudeKey: s.claudeKey, claudeModel: s.claudeModel, ollamaModel: s.ollamaModel,
    dailyMaxMinutes: s.dailyMaxMinutes, newPerDay: s.newPerDay, targetRetention: s.targetRetention, masteryThreshold: s.masteryThreshold,
  };
  const modes = isArtifact() ? [['builtin', 'Claude account'], ['none', 'Off']] : [['free', 'Free AIs'], ['claude', 'Paid API'], ...(isWeb() ? [] : [['ollama', 'Local model']]), ['none', 'Off']];
  if (!modes.some(([v]) => v === st.provider)) st.provider = 'none';
  const ui = { details: new Set(), suggest: !st.chain.length && st.provider === 'free', testing: false, note: '' };
  const clamp = (v, lo, hi, d) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);
  const payload = () => ({
    provider: st.provider, theme: st.theme,
    chain: st.chain.map((e) => ({ ...e, key: String(e.key || '').trim(), base: String(e.base || '').trim(), model: String(e.model || '').trim() })),
    claudeKey: String(st.claudeKey || '').trim(), claudeModel: String(st.claudeModel || '').trim() || s.claudeModel, ollamaModel: String(st.ollamaModel || '').trim() || s.ollamaModel,
    dailyMaxMinutes: clamp(st.dailyMaxMinutes, 5, 600, 60), newPerDay: Math.round(clamp(st.newPerDay, 0, 500, 20)), targetRetention: clamp(st.targetRetention, 0.7, 0.97, 0.9), masteryThreshold: clamp(st.masteryThreshold, 0.5, 0.99, 0.9),
    geminiKey: '', oaiKey: '', // the list of free AIs replaces the two single keys of older versions
  });
  let timer = null, flashTimer = null;
  const saveNow = async () => {
    clearTimeout(timer); timer = null;
    await saveSettings(payload());
    renderNav('settings');
    const el = $('#set-saved'); if (el) { el.textContent = 'Saved'; clearTimeout(flashTimer); flashTimer = setTimeout(() => { const e2 = $('#set-saved'); if (e2) e2.textContent = ''; }, 1600); }
  };
  const save = () => { clearTimeout(timer); timer = setTimeout(saveNow, 350); };

  view().innerHTML = `
    ${helperBanner()}
    <header class="page-head"><h1>Settings</h1><span class="sub saved" id="set-saved" aria-live="polite"></span></header>
    <p class="sub app-version">Version ${VERSION} · ${VERSION_DATE}</p>
    <div class="settings" id="settings-root">
      <section class="set-sec">
        <div class="set-head"><h2>AI</h2><p>Writes your cards and questions. Keys stay on this device. They are never synced and never in backups.</p></div>
        <div class="set-body" id="ai-body"></div>
      </section>
      <section class="set-sec">
        <div class="set-head"><h2>Learning</h2></div>
        <div class="set-body flat" id="learn-body"></div>
      </section>
      <section class="set-sec">
        <div class="set-head"><h2>Appearance</h2></div>
        <div class="set-body flat" id="theme-body"></div>
      </section>
      ${isWeb() ? `<section class="set-sec"><div class="set-head"><h2>Sync</h2><p>Keep your cards the same on phone and computer.</p></div><div class="set-body pad" id="sync-panel"></div></section>` : ''}
      <section class="set-sec">
        <div class="set-head"><h2>Your data</h2><p>${store.status.mode === 'cloud' ? 'Stored privately in your Claude account, inside this app.' : (isWeb() ? 'Stored on this device and, when you are signed in, synced to your own database.' : 'Stored in this browser on this computer.')}</p></div>
        <div class="set-body">
          <div class="set-row set-line"><div><b>Backup</b><p class="sub">Export now and then. Keys are not included.</p></div><div class="row gap wrap"><button class="btn small" id="export">${ico('download')}Export</button><label class="btn small">${ico('upload')}Import<input type="file" id="import" accept="application/json" hidden></label></div></div>
          <div class="set-row set-line danger-row"><div><b>Delete all data</b><p class="sub">Topics, material, cards and history. Export a backup first.</p></div><button class="btn small danger ghost" id="wipe">${ico('trash')}Delete…</button></div>
        </div>
      </section>
    </div>`;

  // ---- AI ----
  const statusOf = (e) => {
    const h = AI.health.get(e.id);
    if (!e.key) return { c: 'idle', t: 'Needs a key', m: '' };
    if (!h) return { c: 'idle', t: 'Not tested', m: '' };
    return ({ ok: { c: 'ok', t: 'Works' }, limit: { c: 'warn', t: 'Limit reached' }, busy: { c: 'warn', t: 'Busy right now' }, auth: { c: 'bad', t: 'Key rejected' }, error: { c: 'bad', t: 'Problem' } }[h.state] || { c: 'idle', t: '' });
  };
  const aiRow = (e, i) => {
    const p = AI.presetOf(e), stt = statusOf(e), h = AI.health.get(e.id), open = ui.details.has(e.id);
    return `<div class="ai-row" data-id="${esc(e.id)}">
      <div class="ai-main">
        <span class="st-dot ${stt.c}" aria-hidden="true"></span>
        <div class="ai-name"><b>${esc(p.label)}</b><span class="sub ai-status">${esc(stt.t)}</span></div>
        <input class="ai-key" type="password" data-f="key" value="${esc(e.key)}" autocomplete="off" placeholder="Paste your key" aria-label="${esc(p.label)} key">
        <label class="switch" title="Switch on or off"><input type="checkbox" data-f="on" ${e.on !== false ? 'checked' : ''} aria-label="${esc(p.label)} on"></label>
        <button type="button" class="icon-btn" data-act="up" ${i === 0 ? 'disabled' : ''} aria-label="Try earlier" title="Try earlier">${ico('up')}</button>
        <button type="button" class="icon-btn" data-act="down" ${i === st.chain.length - 1 ? 'disabled' : ''} aria-label="Try later" title="Try later">${ico('down')}</button>
        <button type="button" class="icon-btn" data-act="details" aria-expanded="${open}" aria-label="Details" title="Details">${ico('more')}</button>
      </div>
      ${stt.c === 'warn' || stt.c === 'bad' ? `<p class="ai-msg ${stt.c}">${esc(h?.msg || '')}</p>` : ''}
      ${open ? `<div class="ai-details">
        <div class="grid2">
          ${p.kind === 'gemini' ? '' : `<label>Address <input data-f="base" value="${esc(e.base)}" placeholder="https://…/v1"></label>`}
          <label>Model <input data-f="model" value="${esc(e.model)}"></label>
        </div>
        <div class="row gap mobile-only"><button type="button" class="btn small ghost" data-act="up" ${i === 0 ? 'disabled' : ''}>↑ Try earlier</button><button type="button" class="btn small ghost" data-act="down" ${i === st.chain.length - 1 ? 'disabled' : ''}>↓ Try later</button></div>
        <div class="row between wrap gap"><span class="sub">${p.keyUrl ? `<a href="${p.keyUrl}" target="_blank" rel="noopener">Get a free key ↗</a> · ` : ''}${esc(p.note || '')}</span><button type="button" class="btn small ghost danger" data-act="del">Remove</button></div>
      </div>` : ''}
    </div>`;
  };
  const suggestHtml = () => `<div class="ai-suggest">
    ${Object.entries(AI.PRESETS).map(([k, p]) => `<div class="sg">
      <div class="sg-text"><b>${esc(p.label)}</b>${k === 'gemini' ? ' <span class="chip blue">Start here</span>' : ''}${st.chain.some((e) => e.preset === k) ? ' <span class="chip">Added</span>' : ''}<p class="sub">${esc(p.blurb)}</p></div>
      <div class="sg-actions">${p.keyUrl ? `<a class="btn small ghost" href="${p.keyUrl}" target="_blank" rel="noopener">Get free key ↗</a>` : ''}<button type="button" class="btn small ${st.chain.some((e) => e.preset === k) ? '' : 'primary'}" data-add="${k}">${st.chain.some((e) => e.preset === k) ? 'Add another' : 'Add'}</button></div>
    </div>`).join('')}
  </div>`;
  const drawAI = () => {
    const body = $('#ai-body'); if (!body) return;
    const modeBar = `<div class="set-row"><div class="segmented" role="radiogroup" aria-label="Where the AI comes from">${modes.map(([v, l]) => `<button type="button" role="radio" aria-checked="${st.provider === v}" data-mode="${v}" class="${st.provider === v ? 'on' : ''}">${l}</button>`).join('')}</div><p class="sub mode-hint">${MODE_HINT[st.provider] || ''}</p></div>`;
    let inner = '';
    if (st.provider === 'free') {
      inner = (st.chain.map(aiRow).join('') || `<div class="set-row"><p class="sub">No AI yet. Add Gemini first. It also reads screenshots and links.</p></div>`)
        + `<div class="set-row ai-foot"><button type="button" class="btn small" id="ai-add" aria-expanded="${ui.suggest}">${ui.suggest ? 'Close' : '＋ Add AI'}</button>
            <button type="button" class="btn small ghost" id="test" ${ui.testing || !st.chain.length ? 'disabled' : ''}>${ui.testing ? 'Testing…' : 'Test all'}</button><span class="sub" id="test-out">${esc(ui.note)}</span></div>`
        + (ui.suggest ? `<div class="set-row">${suggestHtml()}</div>` : '');
    } else if (st.provider === 'claude') {
      inner = `<div class="set-row form">
          <label>API key <input type="password" data-k="claudeKey" value="${esc(st.claudeKey)}" placeholder="sk-ant-…" autocomplete="off"><span class="hint"><a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener">Create a key ↗</a>${isWeb() ? ' Enter it once on each device.' : ''}</span></label>
          <label>Model <input data-k="claudeModel" value="${esc(st.claudeModel)}"><span class="hint">claude-sonnet-5-5 is a good balance. claude-haiku-5-5 is cheaper and faster.</span></label>
        </div>
        <div class="set-row ai-foot"><button type="button" class="btn small ghost" id="test" ${ui.testing ? 'disabled' : ''}>${ui.testing ? 'Testing…' : 'Test connection'}</button><span class="sub" id="test-out">${esc(ui.note)}</span></div>`;
    } else if (st.provider === 'ollama') {
      inner = `<div class="set-row form"><label>Model <input data-k="ollamaModel" value="${esc(st.ollamaModel)}"><span class="hint">Any model you pulled with Ollama, for example llama3.1. For screenshots use a vision model such as llava.</span></label></div>
        <div class="set-row ai-foot"><button type="button" class="btn small ghost" id="test" ${ui.testing ? 'disabled' : ''}>${ui.testing ? 'Testing…' : 'Test connection'}</button><span class="sub" id="test-out">${esc(ui.note)}</span></div>`;
    } else if (st.provider === 'builtin') {
      inner = `<div class="set-row ai-foot"><button type="button" class="btn small ghost" id="test" ${ui.testing ? 'disabled' : ''}>${ui.testing ? 'Testing…' : 'Test connection'}</button><span class="sub" id="test-out">${esc(ui.note)}</span></div>`;
    }
    body.innerHTML = modeBar + inner;
  };

  // ---- Learning and appearance ----
  const drawLearn = () => {
    const cur = Object.entries(LEARN).find(([, v]) => near(v.r, st.targetRetention) && near(v.m, st.masteryThreshold))?.[0] || 'custom';
    const step = (k, min, max, by, unit, label, icon) => `<div class="set-row set-line">${lbl(icon, label)}<div class="step"><button type="button" data-step="${-by}" data-for="${k}" aria-label="Less">−</button><span class="mid"><input type="number" data-k="${k}" min="${min}" max="${max}" value="${esc(st[k])}" aria-label="${label}"><span class="unit">${unit}</span></span><button type="button" data-step="${by}" data-for="${k}" aria-label="More">+</button></div></div>`;
    $('#learn-body').innerHTML = step('newPerDay', 0, 500, 5, 'new', 'New per day', 'plus') + step('dailyMaxMinutes', 5, 600, 5, 'min', 'Daily time', 'clock') + `
      <div class="set-row set-line"><span class="set-lbl" title="${cur === 'custom' ? 'Your own values' : esc(LEARN[cur].hint)}">${ico('target')}<b>Memory goal</b></span>
        <div class="segmented" role="radiogroup" aria-label="Memory goal">${Object.entries(LEARN).map(([k, v]) => `<button type="button" role="radio" aria-checked="${cur === k}" data-learn="${k}" class="${cur === k ? 'on' : ''}">${v.label}</button>`).join('')}${cur === 'custom' ? '<button type="button" role="radio" aria-checked="true" class="on" disabled>Custom</button>' : ''}</div></div>
      <details class="fine"><summary>Fine-tune</summary>
        <div class="grid2 form">
          <label>Target recall <input name="targetRetention" data-k="targetRetention" type="number" min="0.7" max="0.97" step="0.01" value="${esc(st.targetRetention)}"></label>
          <label>Mastery threshold <input name="masteryThreshold" data-k="masteryThreshold" type="number" min="0.5" max="0.99" step="0.01" value="${esc(st.masteryThreshold)}"></label>
        </div></details>`;
  };
  const drawTheme = () => {
    $('#theme-body').innerHTML = `<div class="set-row set-line">${lbl('palette', 'Theme')}<div class="segmented" role="radiogroup" aria-label="Theme">${THEMES.map(([v, l, i]) => `<button type="button" role="radio" aria-checked="${st.theme === v}" data-theme-set="${v}" class="${st.theme === v ? 'on' : ''}">${ico(i)}${l}</button>`).join('')}</div></div>`;
  };
  drawAI(); drawLearn(); drawTheme();

  // ---- events ----
  const root = $('#settings-root');
  const rowOf = (el) => { const r = el.closest('.ai-row'); return r ? st.chain.find((e) => e.id === r.dataset.id) : null; };
  root.addEventListener('input', (e) => {
    const t = e.target;
    const item = t.dataset.f ? rowOf(t) : null;
    if (item) { item[t.dataset.f] = t.type === 'checkbox' ? t.checked : t.value; if (t.dataset.f === 'key') AI.forgetRests(); }
    else if (t.dataset.k) { st[t.dataset.k] = t.value; if (t.dataset.k === 'claudeKey') ui.note = ''; }
    else return;
    save();
  });
  root.addEventListener('change', (e) => { if (e.target.dataset.k === 'targetRetention' || e.target.dataset.k === 'masteryThreshold') drawLearn(); if (e.target.dataset.f === 'on') drawAI(); });
  root.addEventListener('click', async (e) => {
    const b = e.target.closest('button'); if (!b || b.disabled) return;
    const d = b.dataset;
    if (d.step) {
      const inp = $(`input[data-k="${d.for}"]`, root); const lo = Number(inp.min), hi = Number(inp.max);
      inp.value = Math.min(hi, Math.max(lo, (Number(inp.value) || 0) + Number(d.step)));
      inp.dispatchEvent(new Event('input', { bubbles: true })); return;
    }
    if (d.mode) { st.provider = d.mode; ui.note = ''; if (d.mode === 'free' && !st.chain.length) ui.suggest = true; drawAI(); await saveNow(); return; }
    if (d.themeSet) { st.theme = d.themeSet; applyTheme(st.theme); drawTheme(); await saveNow(); return; }
    if (d.learn) { st.targetRetention = LEARN[d.learn].r; st.masteryThreshold = LEARN[d.learn].m; drawLearn(); await saveNow(); return; }
    if (b.id === 'ai-add') { ui.suggest = !ui.suggest; drawAI(); return; }
    if (d.add) {
      const p = AI.PRESETS[d.add];
      const entry = { id: `e${Math.random().toString(36).slice(2, 8)}`, preset: d.add, key: '', base: p.base, model: p.model, on: true };
      if (d.add === 'mistral') st.chain.unshift(entry); else st.chain.push(entry); /* Mistral carries the long steps best, so it goes first */ ui.suggest = false; if (d.add === 'custom') ui.details.add(entry.id);
      drawAI(); $(`.ai-row[data-id="${entry.id}"] input[data-f=key]`)?.focus(); await saveNow(); return;
    }
    const item = rowOf(b);
    if (item && d.act) {
      const i = st.chain.indexOf(item);
      if (d.act === 'details') { ui.details.has(item.id) ? ui.details.delete(item.id) : ui.details.add(item.id); }
      else if (d.act === 'del') { st.chain.splice(i, 1); AI.health.delete(item.id); }
      else { const j = d.act === 'up' ? i - 1 : i + 1; if (j >= 0 && j < st.chain.length) [st.chain[i], st.chain[j]] = [st.chain[j], st.chain[i]]; }
      drawAI(); if (d.act !== 'details') await saveNow(); return;
    }
    if (b.id === 'test') {
      await saveNow(); ui.testing = true; ui.note = ''; drawAI();
      try {
        if (st.provider === 'free') {
          AI.forgetRests();
          const rows = await AI.testChain();
          ui.note = rows.length ? `${rows.filter((r) => r.ok).length} of ${rows.length} work.` : 'Add an AI and its key first.';
        } else { const out = await AI.testConnection(); ui.note = `Works. Answer: "${out.slice(0, 40)}"`; }
      } catch (err) { ui.note = err.message; }
      ui.testing = false; drawAI();
    }
  });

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
