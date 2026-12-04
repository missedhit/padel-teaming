// Controller: owns the state, renders the current screen, handles events.
import { load, save, defaultState, encodeShare, decodeShare, loadLibrary, saveLibrary } from './store.js';
import { recommend, explain } from './engine/recommend.js';
import { buildSchedule, replan, firstOpenRound, joinOffset } from './engine/replan.js';
import { FORMATS, roundMinutes } from './engine/timing.js';
import { validateScore, roundDone } from './engine/scoring.js';
import { setupView, normalizePlayers, parseRating, MAX_PLAYERS, MAX_COURTS } from './ui/setup.js';
import { planView } from './ui/plan.js';
import { playView, measuredRoundMinutes, timeLeft, progressText, meText } from './ui/play.js';
import { currentRoundIndex } from './ui/rounds.js';
import { shareText } from './ui/share.js';
import { liveForm, formBanner } from './ui/form.js';
import { historyView, historyForm } from './ui/history.js';
import { sessionRecord, keyOf } from './engine/history.js';
import { toast, copyText, plural } from './ui/util.js';
import { account } from './sync/account.js';
import { request, liveStream } from './sync/api.js';
import { outbox } from './sync/outbox.js';
import { accountView } from './ui/account.js';
import { watchView } from './ui/watch.js';

const root = document.getElementById('app');
let state = load() || defaultState();
let setupErrors = [];
let adjust = null; // unsaved edits on the Adjust tab
const localLib = loadLibrary(); // this phone's own saved players and past sessions
let lib = localLib; // the library in use: the group's when signed in, otherwise the phone's
const freshAcctUi = () => ({ mode: 'login', message: '', error: false, busy: false, detail: null, tempPassword: null, offline: false, pendingJoin: null, local: null });
let acctUi = freshAcctUi();
let groupLive = null; // the active group's session in progress, if any
let stream = null; // live updates for the open shared session
let streamUp = false;
let streamSeen = false; // has the live connection opened at least once
let watch = null; // read-only view opened from a watch link
let watchStream = null;
let rosterEditing = false;
let historyPick = null;
let backTo = 'setup'; // screen that History or Account was opened from

async function importFromHash() {
  const special = location.hash.match(/^#(watch|join)=([A-Za-z0-9_-]{6,64})$/);
  if (special && special[1] === 'watch') { startWatch(special[2]); return; }
  if (special) {
    history.replaceState(null, '', location.pathname + location.search);
    acctUi.pendingJoin = special[2];
    if (account.signedIn) joinGroup(special[2]); else state.screen = 'account';
    return;
  }
  if (!/^#[sz]=/.test(location.hash)) return;
  const shared = await decodeShare(location.hash);
  history.replaceState(null, '', location.pathname + location.search);
  if (!shared) { toast('That link could not be read.'); return; }
  const busy = state.plan && state.plan.rounds.some((r) => r.matches.some((x) => x.score));
  if (busy && !confirm('Open the shared session? It replaces the session saved on this phone.')) return;
  leaveShared();
  state = shared;
  if (state.plan) { state.plan.tab = 'rounds'; delete state.plan.cloud; }
  adjust = null;
  save(state);
}

function planView_() {
  const p = state.plan;
  const rec = recommend(p.basePlayers, p.cfg);
  const c = p.cloud;
  const cloud = c
    ? { shared: true, groupName: account.group?.name || 'your group', status: syncStatus() }
    : account.active && p.startedAt ? { canShare: true, groupName: account.group.name } : null;
  return { rec, ex: explain(rec, p.formatId, p.cfg, p.basePlayers), cloud, me: mePlayerId(p) };
}

function freshAdjust() {
  const left = timeLeft(state.plan);
  return {
    leftMin: left.min, leftMax: left.max, keepCurrent: false,
    inactive: new Set(state.plan.players.filter((p) => p.active === false).map((p) => p.id)),
    added: [], lateName: '', lateRating: '', message: '', error: false,
  };
}

function render(keepScroll = false) {
  const y = window.scrollY;
  if (watch) {
    root.innerHTML = watchView(watch);
    root.dataset.screen = 'watch';
    window.scrollTo(0, keepScroll ? y : 0);
    return;
  }
  let html = '';
  if (!['setup', 'history', 'account'].includes(state.screen) && !state.plan) state.screen = 'setup';
  if (state.screen === 'account') {
    const uploaded = account.active && localStorage.getItem(`padel-uploaded-${account.group.id}`);
    acctUi.local = uploaded ? null : { roster: localLib.roster.length, history: localLib.history.length };
    html = accountView(account, acctUi);
  }
  if (state.screen === 'setup') {
    html = setupView(state, setupErrors, lib, rosterEditing, {
      label: account.signedIn ? account.group?.name || account.user.name : '',
      groupName: account.group?.name,
      live: !!groupLive && !state.plan?.cloud,
      userId: account.active ? account.user.id : null,
      owner: account.active && account.group.role === 'owner',
    });
  }
  if (state.screen === 'history') html = historyView(lib, historyPick, meRow()?.key ?? null);
  if (state.screen === 'plan') html = planView(state, planView_());
  if (state.screen === 'play') {
    if (!adjust) adjust = freshAdjust();
    html = playView(state, planView_(), adjust);
  }
  root.innerHTML = html;
  root.dataset.screen = state.screen;
  window.scrollTo(0, keepScroll ? y : 0);
}

function commit(keepScroll = false) {
  save(state);
  render(keepScroll);
}

// Leaves History or Account for the screen it was opened from.
function goBack() {
  const live = state.plan?.startedAt;
  if (live) state.screen = 'play';
  else state.screen = backTo === 'plan' && state.plan ? 'plan' : 'setup';
  commit();
}

function newSeed() {
  return Math.floor(Math.random() * 1e9) + 1;
}

// ---------- saved players and history ----------

// The saved player linked to the signed-in member, and that player in a plan.
function meRow() {
  return account.active ? lib.roster.find((r) => r.userId === account.user.id) || null : null;
}
function mePlayerId(plan) {
  const row = meRow();
  if (!row || !plan) return null;
  const hit = plan.players.find((p) => p.pid && p.pid === row.id) || plan.players.find((p) => !p.pid && keyOf(p.name) === row.key);
  return hit && hit.active !== false ? hit.id : null;
}
// Linked to another member: only they or the group owner may change this saved player.
const isLocked = (row) => account.active && !!row?.userId && row.userId !== account.user.id && account.group.role !== 'owner';
const localId = () => `l${Math.random().toString(36).slice(2, 10)}`;

const groupLibKey = () => `padel-library-g-${account.group.id}`;
function useLibrary() {
  lib = account.active ? loadLibrary(groupLibKey()) : localLib;
}
function persistLib() {
  if (account.active) saveLibrary(lib, groupLibKey()); else saveLibrary(lib);
}

// Sends a saved-players change to the group. The server's list is the truth.
function pushRoster(body) {
  if (!account.active) return;
  const gid = account.group.id;
  account.call('PUT', `/groups/${gid}/roster`, body)
    .then((res) => { if (account.group?.id === gid) { lib.roster = res.roster; persistLib(); } })
    .catch((err) => cloudError(err, 'That change to the saved players was not shared with the group.'));
}

// keepRatings: only add people who are missing; never overwrite a saved rating.
function rememberPlayers(players, keepRatings = false, noRatings = false) {
  const shared = [];
  for (const p of players) {
    const key = keyOf(p.name);
    if (!key || /^player \d+$/.test(key)) continue;
    const row = lib.roster.find((r) => r.key === key);
    const rating = p.guessed || noRatings ? null : p.rating;
    if (!/ \(\d+\)$/.test(p.name)) shared.push({ name: p.name, rating, keep: keepRatings });
    if (row) {
      row.name = p.name.replace(/ \(\d+\)$/, '');
      if (rating !== null && !keepRatings && !isLocked(row)) row.rating = rating;
      if (!row.id && !account.active) row.id = localId();
    } else if (!/ \(\d+\)$/.test(p.name)) {
      lib.roster.push({ key, name: p.name, rating, ...(account.active ? {} : { id: localId() }) });
    }
  }
  persistLib();
  if (shared.length) pushRoster({ players: shared });
}

function setRosterRating(key, rating) {
  const row = lib.roster.find((r) => r.key === key);
  if (isLocked(row)) return false;
  if (row) { row.rating = rating; pushRoster({ players: [{ name: row.name, rating }] }); }
  for (const p of state.setup.players) if (keyOf(p.name) === key) p.rating = String(rating);
  return true;
}

function archiveSession() {
  const record = state.plan && sessionRecord(state.plan);
  if (!record) return false;
  lib.history.push(record);
  if (account.active) {
    account.call('POST', `/groups/${account.group.id}/history`, { records: [record] })
      .then(() => refreshGroup())
      .catch((err) => cloudError(err, 'This session was saved on this phone but not shared with the group.'));
  }
  rememberPlayers(state.plan.players, true, state.plan.cfg.rated === false);
  persistLib();
  return true;
}

// ---------- setup -> plan ----------

function buildPlan(formatId, seed = newSeed()) {
  const s = state.setup;
  const rated = s.rated !== false;
  const { players, errors } = normalizePlayers(s.players, rated);
  const cfg = {
    minMinutes: s.minMinutes, maxMinutes: Math.max(s.minMinutes, s.maxMinutes),
    courts: s.courts, pace: s.pace, warmup: s.warmup, rated,
  };
  let rec = null;
  if (!errors.length) {
    rec = recommend(players, cfg);
    if (!rec.ok) errors.push(rec.error);
  }
  if (errors.length) {
    setupErrors = errors;
    state.screen = 'setup';
    render(true);
    document.querySelector('.card.warn')?.scrollIntoView({ block: 'center' });
    return;
  }
  setupErrors = [];
  rememberPlayers(players, !rated, !rated);
  // The stable player id travels with the session, so results stay with the player after a rename.
  for (const p of players) {
    const row = lib.roster.find((r) => r.key === keyOf(p.name));
    if (row?.id) p.pid = row.id;
  }
  const cand = rec.candidates.find((c) => c.format.id === formatId) || rec.candidates[0];
  const rounds = buildSchedule({
    players, courts: cfg.courts, kind: cand.format.kind,
    coreRounds: cand.coreRounds, bonusRounds: cand.bonusRounds, seed, rated,
  });
  state.plan = {
    formatId: cand.format.id, seed, cfg,
    basePlayers: players,
    players: players.map((p) => ({ ...p, active: true, offset: 0 })),
    rounds, startedAt: null, doneAt: [], tab: 'rounds',
  };
  state.screen = 'plan';
  adjust = null;
  commit();
}

// ---------- live session ----------

// fixed: { core, total } keeps that many rounds instead of fitting to the time left.
function applyReplan(fixed = null) {
  const p = state.plan;
  const before = p.cloud ? JSON.parse(JSON.stringify(p)) : null;
  const format = FORMATS[p.formatId];
  const open = firstOpenRound(p.rounds);
  const keep = Math.min(p.rounds.length, open + (adjust.keepCurrent ? 1 : 0));
  const kept = p.rounds.slice(0, keep);

  const players = p.players.map((pl) => ({ ...pl }));
  const staying = players.filter((pl) => pl.active !== false && !adjust.inactive.has(pl.id));
  for (const pl of players) {
    const wasOut = pl.active === false;
    pl.active = !adjust.inactive.has(pl.id);
    if (wasOut && pl.active) pl.offset = joinOffset(pl, staying, kept); // came back
  }
  let nextId = Math.max(0, ...players.map((pl) => Number(pl.id.slice(1)) || 0)) + 1;
  for (const add of adjust.added) {
    const fallback = staying.length ? staying.reduce((s, x) => s + x.rating, 0) / staying.length : 3.5;
    const pl = {
      id: `p${nextId++}`, name: add.name, rating: add.guessed ? Math.round(fallback * 4) / 4 : add.rating,
      guessed: add.guessed, active: true, offset: 0, late: true,
    };
    pl.offset = joinOffset(pl, staying, kept);
    players.push(pl);
  }

  const rm = measuredRoundMinutes(p) || roundMinutes(format, p.cfg.pace);
  const used = adjust.keepCurrent ? rm : 0;
  const leftMin = Math.max(0, Number(adjust.leftMin) || 0);
  const leftMax = Math.max(leftMin, Number(adjust.leftMax) || 0);
  const coreFit = fixed ? fixed.core : Math.max(0, Math.floor((leftMin - used) / rm));
  const totalFit = fixed ? fixed.total : Math.max(coreFit, Math.floor((leftMax - used) / rm));

  // The scheduler balances on the entered rating plus what the results have shown.
  const form = p.form || {};
  const effective = players.map((pl) => ({ ...pl, rating: Math.max(0, Math.min(7, pl.rating + (form[pl.id] || 0))) }));
  const res = replan({
    players: effective, rounds: p.rounds, courts: p.cfg.courts, kind: format.kind,
    coreFit, totalFit, seed: newSeed(), keep, rated: p.cfg.rated !== false,
  });
  if (!res.ok) {
    adjust.message = res.error;
    adjust.error = true;
    render(true);
    return;
  }
  p.players = players;
  p.rounds = res.rounds;
  p.doneAt = p.doneAt.slice(0, keep);
  const bonus = res.added - res.core;
  const message = res.added
    ? `Done. ${plural(keep, 'round', 'rounds')} kept, ${plural(res.added, 'new round', 'new rounds')} planned${bonus ? ` (${res.core} core + ${bonus} bonus)` : ''}.`
    : `No more rounds fit in the time left. ${plural(keep, 'round', 'rounds')} kept.`;
  adjust = freshAdjust();
  adjust.leftMin = leftMin;
  adjust.leftMax = leftMax;
  adjust.message = message;
  commit(true);
  toast(res.added ? 'Remaining rounds re-planned' : 'No rounds left');
  if (before) pushDoc(before);
}

function addLate() {
  const name = adjust.lateName.trim().replace(/\s+/g, ' ');
  const rating = state.plan.cfg.rated === false ? { value: 3.5 } : parseRating(adjust.lateRating);
  adjust.error = true;
  if (!name) adjust.message = 'Give the late arrival a name.';
  else if (rating.error) adjust.message = 'Rating must be a number from 0 to 7.';
  else if (state.plan.players.length + adjust.added.length >= MAX_PLAYERS) adjust.message = `The limit is ${MAX_PLAYERS} players.`;
  else {
    const taken = [...state.plan.players, ...adjust.added].some((p) => p.name.toLowerCase() === name.toLowerCase());
    adjust.added.push({ name: taken ? `${name} (2)` : name, rating: rating.value ?? null, guessed: !!rating.blank });
    adjust.lateName = '';
    adjust.lateRating = '';
    adjust.message = 'Added. Tap "Re-plan now" to bring them into the schedule.';
    adjust.error = false;
  }
  render(true);
}

// Updates badges and the header in place, so typing a score never loses focus.
function refreshProgress() {
  const p = state.plan;
  const current = currentRoundIndex(p.rounds);
  root.querySelectorAll('[data-round-card]').forEach((card) => {
    const i = Number(card.dataset.roundCard);
    const done = roundDone(p.rounds[i]);
    card.classList.toggle('done', done);
    card.classList.toggle('now', i === current);
    const badge = card.querySelector('.badge.state');
    if (badge) badge.textContent = done ? 'Done' : i === current ? 'Now' : '';
  });
  const prog = document.getElementById('progress');
  if (prog) prog.textContent = progressText(p);
  const meline = document.getElementById('meline');
  if (meline) meline.textContent = meText(p, mePlayerId(p));
  const banner = document.getElementById('formBanner');
  if (banner) banner.innerHTML = formBanner(p);
  const meter = document.getElementById('meter');
  if (meter) meter.style.width = `${p.rounds.length ? (p.rounds.filter(roundDone).length / p.rounds.length) * 100 : 0}%`;
}

function onScoreInput(input) {
  const p = state.plan;
  const format = FORMATS[p.formatId];
  const matchEl = input.closest('.match');
  const r = Number(matchEl.dataset.round);
  const j = Number(matchEl.dataset.match);
  const a = matchEl.querySelector('[data-score="a"]');
  const b = matchEl.querySelector('[data-score="b"]');
  const other = input === a ? b : a;
  const err = matchEl.querySelector('.err');

  input.value = input.value.replace(/\D/g, '').slice(0, 2);
  delete input.dataset.auto;
  if (format.kind === 'americano' && (other.value === '' || other.dataset.auto)) {
    const v = Number(input.value);
    if (input.value !== '' && v <= format.target) {
      other.value = String(format.target - v);
      other.dataset.auto = '1';
    } else if (other.dataset.auto) {
      other.value = '';
    }
  }

  const match = p.rounds[r].matches[j];
  let message = '';
  let partial = false;
  if (a.value === '' || b.value === '') {
    match.score = null;
  } else {
    const res = validateScore(format, Number(a.value), Number(b.value));
    if (res.ok) {
      match.score = [Number(a.value), Number(b.value)];
      partial = res.partial;
    } else {
      match.score = null;
      message = res.error;
    }
  }
  err.textContent = message || (partial ? `Short of ${format.target}: saved as an unfinished ${format.kind === 'americano' ? 'match' : 'set'}.` : '');
  err.classList.toggle('soft', !message && partial);
  matchEl.classList.toggle('scored', !!match.score);
  matchEl.classList.toggle('invalid', !!message);

  if (roundDone(p.rounds[r])) { if (!p.doneAt[r]) p.doneAt[r] = Date.now(); }
  else p.doneAt[r] = null;
  save(state);
  refreshProgress();
  if (p.cloud) {
    outbox.add({ sid: p.cloud.sid, r, m: j, a: match.a, b: match.b, score: match.score });
    updateSyncBadge();
    clearTimeout(flushTimer);
    flushTimer = setTimeout(flushScores, 600);
  }
}

// ---------- accounts, groups and shared sessions ----------

let flushTimer = null;
let flushing = false;
let lastRefresh = 0;

const cloudOf = () => state.plan?.cloud || null;
const docOf = (plan) => { const { tab, cloud, ...doc } = plan; return doc; };
const sameIds = (x, y) => Array.isArray(x) && Array.isArray(y) && x[0] === y[0] && x[1] === y[1];

// Stable text form: the database does not keep the order of keys.
function canon(v) {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}
// Everything about a plan except the scores: if this differs, the schedule itself changed.
const shapeOf = (p) => canon([p.formatId, p.players, p.form || {}, p.rounds.map((r) => [r.matches.map((m) => [m.a, m.b]), r.sit, !!r.bonus])]);

function syncStatus() {
  const c = cloudOf();
  if (!c) return '';
  const waiting = outbox.count(c.sid);
  if (waiting) return `${waiting} to send`;
  return streamUp ? 'Live' : streamSeen ? 'Offline' : 'Connecting';
}
function updateSyncBadge() {
  const el = document.getElementById('sync');
  if (!el) return;
  el.textContent = syncStatus();
  el.classList.toggle('wait', el.textContent !== 'Live');
}

function softRender() {
  if (watch || !['setup', 'history', 'account'].includes(state.screen)) return;
  const a = document.activeElement;
  if (a && root.contains(a) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) return; // never interrupt typing
  render(true);
}

function leaveShared() {
  stream?.close();
  stream = null;
  streamUp = false;
  streamSeen = false;
}

function authLost(message = 'Please sign in again.') {
  leaveShared();
  if (state.plan?.cloud) { state.plan = null; state.screen = 'setup'; }
  account.clear();
  useLibrary();
  groupLive = null;
  acctUi = { ...freshAcctUi(), pendingJoin: acctUi.pendingJoin };
  adjust = null;
  save(state);
  render();
  if (message) toast(message);
}

function cloudError(err, offlineText) {
  if (err?.status === 401) { authLost(); return; }
  toast(err?.status === 0 ? `No connection. ${offlineText || ''}`.trim() : err?.message || 'Something went wrong.');
}

// Pulls the signed-in user's groups, and the active group's saved players, history and live session.
async function refreshGroup() {
  if (!account.signedIn || watch) return;
  lastRefresh = Date.now();
  try {
    const me = await account.call('GET', '/me');
    account.data.user = me.user;
    account.setGroups(me.groups);
    if (!account.active) { useLibrary(); groupLive = null; acctUi.detail = null; softRender(); return; }
    const gid = account.group.id;
    const [d, h] = await Promise.all([
      account.call('GET', `/groups/${gid}`),
      account.call('GET', `/groups/${gid}/history`),
    ]);
    if (account.group?.id !== gid) return;
    useLibrary();
    lib.roster = d.roster;
    lib.history = h.history;
    persistLib();
    acctUi.detail = d;
    acctUi.offline = false;
    groupLive = d.live;
    softRender();
  } catch (err) {
    if (err.status === 401) authLost();
    else { acctUi.offline = true; if (state.screen === 'account') softRender(); }
  }
}

async function joinGroup(code) {
  try {
    const res = await account.call('POST', '/groups/join', { code });
    acctUi.pendingJoin = null;
    account.setGroups([...account.groups.filter((g) => g.id !== res.group.id), res.group]);
    state.screen = 'account';
    acctUi.error = false;
    acctUi.message = `You joined ${res.group.name}. Pick who you are under "You play as".`;
    switchGroup(res.group.id);
  } catch (err) {
    acctUi.pendingJoin = null;
    acctUi.message = err.message;
    acctUi.error = true;
    if (err.status === 401) authLost(); else render(true);
  }
}

function switchGroup(gid) {
  if (state.plan?.cloud && state.plan.cloud.gid !== gid) { toast('Finish or end the shared session before switching groups.'); return; }
  account.choose(gid);
  acctUi.detail = null;
  acctUi.tempPassword = null;
  groupLive = null;
  useLibrary();
  render(true);
  refreshGroup();
}

// Takes the server's version of a session as the open plan.
function adopt(session, keepTab = false) {
  const tab = (keepTab && state.plan?.tab) || 'rounds';
  state.plan = {
    ...session.doc, tab,
    cloud: { sid: session.id, rev: session.rev, shareToken: session.shareToken, gid: session.groupId },
  };
  if (!Array.isArray(state.plan.doneAt)) state.plan.doneAt = [];
  // Scores typed on this phone that have not reached the server yet stay on screen.
  for (const op of outbox.for(session.id)) {
    const m = state.plan.rounds[op.r]?.matches[op.m];
    if (m && sameIds(m.a, op.a) && sameIds(m.b, op.b)) m.score = op.score; else outbox.done([op]);
  }
  state.screen = 'play';
  save(state);
}

// Writes server scores into the open score boxes without touching the one being typed in.
function patchScores() {
  if (state.screen !== 'play') return;
  if ((state.plan.tab || 'rounds') !== 'rounds') {
    if (state.plan.tab !== 'adjust') render(true);
    return;
  }
  root.querySelectorAll('.match').forEach((el) => {
    if (el.contains(document.activeElement)) return;
    const m = state.plan.rounds[Number(el.dataset.round)]?.matches[Number(el.dataset.match)];
    const a = el.querySelector('[data-score="a"]');
    const b = el.querySelector('[data-score="b"]');
    if (!m || !a || !b) return;
    if (!m.score && el.classList.contains('invalid')) return; // leave a half-typed local entry alone
    a.value = m.score ? m.score[0] : '';
    b.value = m.score ? m.score[1] : '';
    delete a.dataset.auto;
    delete b.dataset.auto;
    el.classList.toggle('scored', !!m.score);
  });
  refreshProgress();
  updateSyncBadge();
}

function mergeRemote(session) {
  const c = cloudOf();
  if (!c || c.sid !== session.id) return;
  if (session.status !== 'live') { sessionEnded(); return; }
  if (shapeOf(session.doc) !== shapeOf(state.plan)) {
    adopt(session, true);
    adjust = null;
    render(true);
    toast('The plan was changed by another member');
    return;
  }
  session.doc.rounds.forEach((round, r) => round.matches.forEach((m, j) => {
    if (!outbox.has(c.sid, r, j)) state.plan.rounds[r].matches[j].score = m.score ?? null;
  }));
  state.plan.doneAt = Array.isArray(session.doc.doneAt) ? session.doc.doneAt : [];
  if (!state.plan.startedAt) state.plan.startedAt = session.doc.startedAt;
  c.rev = session.rev;
  save(state);
  patchScores();
}

async function resync() {
  const c = cloudOf();
  if (!c) return;
  try {
    const res = await account.call('GET', `/sessions/${c.sid}`);
    mergeRemote(res.session);
  } catch (err) {
    if (err.status === 401) authLost();
    else if (err.status === 403 || err.status === 404) sessionEnded('This shared session is no longer available.');
  }
}

function onLiveEvent(ev) {
  const c = cloudOf();
  if (!c) return;
  if (ev.type === 'ended') { sessionEnded(); return; }
  if (ev.rev <= c.rev) return;
  if (ev.type === 'scores' && ev.rev === c.rev + 1) {
    for (const op of ev.ops) {
      const m = state.plan.rounds[op.r]?.matches[op.m];
      if (m && !outbox.has(c.sid, op.r, op.m)) m.score = op.score;
    }
    for (const [r, at] of Object.entries(ev.doneAt || {})) state.plan.doneAt[Number(r)] = at;
    c.rev = ev.rev;
    save(state);
    patchScores();
    return;
  }
  resync();
}

function connectLive() {
  leaveShared();
  const c = cloudOf();
  if (!c || !account.signedIn) return;
  stream = liveStream(`/sessions/${c.sid}/events`, {
    token: account.token,
    onEvent: onLiveEvent,
    onOpen: () => { flushScores(); resync(); },
    onStatus: (up) => { streamUp = up; streamSeen = true; updateSyncBadge(); },
    onFatal: (status) => {
      if (status === 401) authLost();
      else sessionEnded(status === 409 ? undefined : 'This shared session is no longer available.');
    },
  });
}

// Sends queued scores. Anything that cannot be sent stays queued and is retried.
async function flushScores() {
  const c = cloudOf();
  if (!c || flushing || !account.signedIn) return;
  const ops = outbox.for(c.sid);
  if (!ops.length) { updateSyncBadge(); return; }
  flushing = true;
  let retry = false;
  try {
    const res = await account.call('POST', `/sessions/${c.sid}/scores`, { ops: ops.map(({ sid, ...op }) => op) });
    outbox.done(ops);
    const cur = cloudOf();
    if (cur && cur.sid === c.sid) {
      const gap = res.rev > cur.rev + 1 || res.results.includes(false);
      cur.rev = Math.max(cur.rev, res.rev);
      for (const [r, at] of Object.entries(res.doneAt || {})) state.plan.doneAt[Number(r)] = at;
      save(state);
      if (gap) resync();
    }
  } catch (err) {
    if (err.status === 401) authLost();
    else if (err.status === 409 || err.status === 403 || err.status === 404) { outbox.clear(c.sid); sessionEnded(err.status === 409 ? undefined : 'This shared session is no longer available.'); }
    else if (err.status === 400 || err.status === 413) outbox.done(ops); // cannot ever be accepted
    else retry = true;
  } finally {
    flushing = false;
    updateSyncBadge();
  }
  const left = cloudOf() ? outbox.count(c.sid) : 0;
  if (left) { clearTimeout(flushTimer); flushTimer = setTimeout(flushScores, retry ? 5000 : 300); }
}

// A structural change (re-plan, re-balance) made on this phone. It is shown at once and
// undone if the server refuses it or cannot be reached.
async function pushDoc(before) {
  const c = cloudOf();
  if (!c) return;
  const undo = (message) => {
    if (cloudOf()?.sid !== c.sid) return;
    state.plan = before;
    adjust = null;
    commit(true);
    toast(message);
  };
  await flushScores();
  if (cloudOf()?.sid !== c.sid) return;
  if (outbox.count(c.sid)) { undo('No connection. A shared session can only be re-planned while online.'); return; }
  try {
    const res = await account.call('PUT', `/sessions/${c.sid}`, { doc: docOf(state.plan), rev: cloudOf().rev });
    const cur = cloudOf();
    if (cur && cur.sid === c.sid) { cur.rev = Math.max(cur.rev, res.rev); save(state); }
  } catch (err) {
    if (err.status === 401) authLost();
    else if (err.status === 409 && err.data.session) {
      adopt(err.data.session, true);
      adjust = null;
      render(true);
      toast('Someone else changed the session first. Their version is loaded.');
    } else if (err.status === 409) sessionEnded();
    else undo(err.status === 0 ? 'No connection. A shared session can only be re-planned while online.' : err.message);
  }
}

// Shares the session that was just started on this phone with the active group.
async function goLive(fromStart = false) {
  if (!account.active || !state.plan || state.plan.cloud) return;
  const group = account.group;
  try {
    const res = await account.call('POST', `/groups/${group.id}/sessions`, { doc: docOf(state.plan) });
    if (!state.plan || state.plan.cloud) return;
    adopt(res.session, true);
    groupLive = null;
    adjust = null;
    render(true);
    connectLive();
    toast(`Live for ${group.name}`);
  } catch (err) {
    if (err.status === 401) { authLost(); return; }
    if (err.status === 409 && err.data.session) {
      const scored = state.plan.rounds.some((r) => r.matches.some((m) => m.score));
      const text = `${group.name} already has a session in progress. Open that one?${scored ? ' The session on this phone will be dropped.' : ''}`;
      if (confirm(text)) openShared(err.data.session);
      else toast('This session stays on this phone only');
      return;
    }
    toast(err.status === 0
      ? `No connection: ${fromStart ? 'started' : 'still'} on this phone only. Share it from the Info tab when you are online.`
      : err.message);
  }
}

function openShared(session) {
  adopt(session);
  groupLive = null;
  adjust = null;
  render();
  connectLive();
}

// The shared session is over (ended by someone, or no longer reachable).
function sessionEnded(message = 'The session has ended. Results are in History.') {
  const c = cloudOf();
  if (!c) return;
  leaveShared();
  outbox.clear(c.sid);
  state.plan = null;
  state.screen = 'setup';
  adjust = null;
  groupLive = null;
  commit();
  toast(message);
  refreshGroup();
}

async function endShared() {
  const c = cloudOf();
  if (!confirm('End this session for everyone? Results are saved to the group history.')) return;
  for (let attempt = 0; attempt < 3; attempt++) {
    await flushScores();
    if (!cloudOf()) return;
    if (outbox.count(c.sid)) { toast('No connection. Some scores are still waiting to be sent, so the session cannot be ended yet.'); return; }
    try {
      await account.call('POST', `/sessions/${c.sid}/end`, { rev: cloudOf().rev, record: sessionRecord(state.plan) });
      break;
    } catch (err) {
      if (err.status === 401) { authLost(); return; }
      if (err.status === 409 && err.data.session && attempt < 2) { mergeRemote(err.data.session); if (!cloudOf()) return; continue; }
      if (err.status === 409 && err.data.ended) break;
      toast(err.status === 0 ? 'No connection. The session can only be ended while online.' : err.message);
      return;
    }
  }
  if (!cloudOf()) return;
  rememberPlayers(state.plan.players, true, state.plan.cfg.rated === false);
  sessionEnded('Session saved to the group history');
}

// ---------- watch link (read-only, no account) ----------

function startWatch(token) {
  watch = { token, doc: null, status: 'loading', groupName: '', rev: 0, tab: 'rounds', connected: false };
  const load = async () => {
    try {
      const res = await request('GET', `/watch/${token}`);
      Object.assign(watch, res.session);
      if (watch.status === 'ended') { watchStream?.close(); watch.connected = false; }
    } catch (err) {
      if (err.status === 404) { watch.doc = null; watch.status = 'missing'; watchStream?.close(); } else if (!watch.doc) watch.status = 'offline';
    }
    render(true);
  };
  watchStream = liveStream(`/watch/${token}/events`, {
    onOpen: load,
    onStatus: (up) => { watch.connected = up; render(true); },
    onFatal: load,
    onEvent: (ev) => {
      if (ev.type === 'scores' && watch.doc && ev.rev === watch.rev + 1) {
        for (const op of ev.ops) { const m = watch.doc.rounds[op.r]?.matches[op.m]; if (m) m.score = op.score; }
        watch.rev = ev.rev;
        render(true);
      } else load();
    },
  });
}

// ---------- account screen actions ----------

function formValues(form) {
  return Object.fromEntries([...new FormData(form)].map(([k, v]) => [k, String(v)]));
}

async function signIn(path, body) {
  if (acctUi.busy) return;
  acctUi.busy = true;
  acctUi.message = '';
  render(true);
  try {
    const res = await request('POST', path, { body });
    account.set(res.token, res.user, res.groups || []);
    const pending = acctUi.pendingJoin;
    acctUi = { ...freshAcctUi(), pendingJoin: pending };
    useLibrary();
    render();
    if (pending) await joinGroup(pending); else refreshGroup();
  } catch (err) {
    acctUi.busy = false;
    acctUi.error = true;
    acctUi.message = err.message;
    render(true);
  }
}

async function ownerCall(method, path, body, after) {
  try {
    const res = await account.call(method, path, body);
    await after?.(res);
    await refreshGroup();
    render(true);
  } catch (err) {
    cloudError(err);
  }
}

// Renaming keeps the player's id, so their history and stats stay in one row.
async function renamePlayer(key) {
  const row = lib.roster.find((r) => r.key === key);
  if (!row) return;
  if (isLocked(row)) { toast('Only that member or the group owner can rename this player.'); return; }
  const typed = prompt(`New name for ${row.name}`, row.name);
  const name = (typed || '').trim().replace(/\s+/g, ' ').slice(0, 24);
  if (!name || name === row.name) return;
  const newKey = keyOf(name);
  if (newKey !== row.key && lib.roster.some((r) => r.key === newKey)) { toast('Another saved player already has that name.'); return; }
  const fixSetup = () => { for (const p of state.setup.players) if (keyOf(p.name) === key) p.name = name; save(state); };
  if (account.active) {
    try {
      const res = await account.call('PUT', `/groups/${account.group.id}/roster/${row.id}`, { name });
      lib.roster = res.roster;
      persistLib();
      fixSetup();
      await refreshGroup();
      render(true);
    } catch (err) { cloudError(err, 'The player was not renamed.'); }
    return;
  }
  if (!row.id) row.id = localId();
  if (newKey !== row.key) {
    for (const s of lib.history) for (const p of s.players) if (!p.pid && p.key === row.key) p.pid = row.id;
    row.aliases = [...new Set([...(row.aliases || []).filter((a) => a !== newKey), row.key])];
  }
  row.key = newKey;
  row.name = name;
  persistLib();
  fixSetup();
  render(true);
}

async function linkPlayer(pid, userId) {
  try {
    const res = await account.call('PUT', `/groups/${account.group.id}/roster/${pid}/link`, { userId });
    lib.roster = res.roster;
    persistLib();
    acctUi.message = '';
    await refreshGroup();
    render(true);
  } catch (err) {
    cloudError(err);
    refreshGroup().then(() => render(true));
  }
}

const cloudActions = {
  'link-me'(el) {
    const row = lib.roster.find((r) => r.id === el.dataset.pid);
    if (!row) return;
    linkPlayer(row.id, row.userId === account.user.id ? null : account.user.id);
  },
  async 'link-new'() {
    const name = account.user.name.slice(0, 24);
    try {
      const res = await account.call('PUT', `/groups/${account.group.id}/roster`, { players: [{ name, rating: null, keep: true }] });
      const row = res.roster.find((r) => r.key === keyOf(name));
      if (!row) return;
      if (row.userId && row.userId !== account.user.id) { toast('A player with your name is already linked to another member.'); return; }
      await linkPlayer(row.id, account.user.id);
    } catch (err) { cloudError(err); }
  },
  'acct-mode'(el) { acctUi.mode = el.dataset.mode; acctUi.message = ''; render(true); },
  'acct-login'(form) {
    const v = formValues(form);
    signIn('/auth/login', { email: v.email, password: v.password });
  },
  'acct-signup'(form) {
    const v = formValues(form);
    signIn('/auth/signup', { email: v.email, name: v.name, password: v.password });
  },
  'acct-logout'() {
    const c = cloudOf();
    const waiting = c ? outbox.count(c.sid) : 0;
    if (!confirm(waiting ? `Sign out? ${waiting} scores have not been sent yet and will be lost.` : 'Sign out on this phone?')) return;
    account.call('POST', '/auth/logout').catch(() => {});
    if (c) outbox.clear(c.sid);
    authLost('Signed out');
  },
  async 'acct-delete'() {
    const pw = prompt('Type your password to delete your account. This cannot be undone.');
    if (!pw) return;
    try {
      await account.call('DELETE', '/me', { password: pw });
      authLost('Account deleted');
    } catch (err) { cloudError(err); }
  },
  'pick-group'(el) { switchGroup(el.dataset.gid); },
  async 'group-create'(form) {
    const name = formValues(form).name.trim();
    if (!name) { toast('Give the group a name.'); return; }
    try {
      const res = await account.call('POST', '/groups', { name });
      account.setGroups([...account.groups, res.group]);
      switchGroup(res.group.id);
    } catch (err) { cloudError(err); }
  },
  'group-join'(form) {
    const code = formValues(form).code.trim();
    if (!code) { toast('Enter the invite code.'); return; }
    joinGroup(code);
  },
  async 'copy-invite'() {
    const url = `${location.origin}${location.pathname}#join=${acctUi.detail.group.inviteCode}`;
    toast((await copyText(url)) ? 'Invite link copied' : 'Could not copy on this browser.');
  },
  'renew-invite'() {
    if (!confirm('Make a new invite code? The old link stops working. Current members stay.')) return;
    ownerCall('POST', `/groups/${account.group.id}/invite`);
  },
  'member-remove'(el) {
    if (!confirm(`Remove ${el.dataset.name} from the group?`)) return;
    ownerCall('DELETE', `/groups/${account.group.id}/members/${el.dataset.uid}`);
  },
  'member-reset'(el) {
    if (!confirm(`Give ${el.dataset.name} a new temporary password? Their current password stops working.`)) return;
    ownerCall('POST', `/groups/${account.group.id}/members/${el.dataset.uid}/reset-password`, undefined, (res) => {
      acctUi.tempPassword = { name: el.dataset.name, value: res.tempPassword };
    });
  },
  async 'leave-group'() {
    if (state.plan?.cloud) { toast('End the shared session first.'); return; }
    if (!confirm(`Leave ${account.group.name}? If you are the last member, the group and its history are deleted.`)) return;
    try {
      await account.call('DELETE', `/groups/${account.group.id}/members/me`);
      acctUi.detail = null;
      groupLive = null;
      await refreshGroup();
      useLibrary();
      render(true);
    } catch (err) { cloudError(err); }
  },
  async 'upload-local'() {
    const gid = account.group.id;
    acctUi.busy = true;
    render(true);
    try {
      if (localLib.roster.length) {
        await account.call('PUT', `/groups/${gid}/roster`, { players: localLib.roster.map((r) => ({ name: r.name, rating: r.rating ?? null, keep: true })) });
      }
      let added = 0;
      if (localLib.history.length) added = (await account.call('POST', `/groups/${gid}/history`, { records: localLib.history.map((h) => ({ ...h, players: h.players.map(({ pid, ...p }) => p) })) })).added;
      localStorage.setItem(`padel-uploaded-${gid}`, '1');
      acctUi.busy = false;
      acctUi.error = false;
      acctUi.message = `Added. ${plural(added, 'session was', 'sessions were')} new to the group.`;
      await refreshGroup();
      render(true);
    } catch (err) {
      acctUi.busy = false;
      render(true);
      cloudError(err, 'Nothing was uploaded.');
    }
  },
  async 'open-live'() {
    if (!groupLive) return;
    const scored = state.plan && !state.plan.cloud && state.plan.rounds.some((r) => r.matches.some((m) => m.score));
    if (scored && !confirm('Open the group session? The session on this phone will be dropped.')) return;
    try {
      const res = await account.call('GET', `/sessions/${groupLive.id}`);
      if (res.session.status !== 'live') { groupLive = null; render(true); toast('That session has just ended.'); refreshGroup(); return; }
      openShared(res.session);
    } catch (err) { cloudError(err); }
  },
  'go-live'() { goLive(false); },
  async 'copy-watch'() {
    const url = `${location.origin}${location.pathname}#watch=${state.plan.cloud.shareToken}`;
    toast((await copyText(url)) ? 'Watch link copied' : 'Could not copy on this browser.');
  },
  'watch-tab'(el) { watch.tab = el.dataset.tab; render(); },
  'leave-watch'() { history.replaceState(null, '', location.pathname + location.search); location.reload(); },
};

// ---------- events ----------

const actions = {
  'add-player'() {
    const s = state.setup;
    if (s.players.length >= MAX_PLAYERS) return;
    s.players.push({ id: `p${s.nextId++}`, name: '', rating: '' });
    commit(true);
    root.querySelector('#players .prow:last-child .pname')?.focus();
  },
  'remove-player'(el) {
    const id = el.closest('.prow').dataset.pid;
    state.setup.players = state.setup.players.filter((p) => p.id !== id);
    commit(true);
  },
  courts(el) {
    const s = state.setup;
    s.courts = Math.max(1, Math.min(MAX_COURTS, s.courts + Number(el.dataset.delta)));
    commit(true);
  },
  build() { buildPlan(); },
  rated(el) { state.setup.rated = el.dataset.value === '1'; commit(true); },
  'edit-setup'() { state.screen = 'setup'; commit(); },
  'use-format'(el) { buildPlan(el.dataset.format || undefined, state.plan.seed); },
  reshuffle() { buildPlan(state.plan.formatId); toast('New pairings'); },
  start() {
    state.plan.startedAt = Date.now();
    state.plan.tab = 'rounds';
    state.screen = 'play';
    adjust = null;
    commit();
    if (account.active) goLive(true);
  },
  tab(el) {
    state.plan.tab = el.dataset.tab;
    if (el.dataset.tab === 'adjust') {
      const left = timeLeft(state.plan);
      if (!adjust) adjust = freshAdjust();
      if (!adjust.message) { adjust.leftMin = left.min; adjust.leftMax = left.max; }
    }
    commit();
  },
  'toggle-active'(el) {
    const id = el.dataset.pid;
    if (adjust.inactive.has(id)) adjust.inactive.delete(id); else adjust.inactive.add(id);
    adjust.message = '';
    render(true);
  },
  'add-late'() { addLate(); },
  'remove-added'(el) { adjust.added.splice(Number(el.dataset.index), 1); adjust.message = ''; render(true); },
  replan() { applyReplan(); },
  'new-session'() {
    if (state.plan.cloud) { endShared(); return; }
    if (!confirm('End this session? Results are saved to History and the schedule is cleared.')) return;
    const saved = archiveSession();
    state.plan = null;
    state.screen = 'setup';
    adjust = null;
    commit();
    toast(saved ? 'Session saved to History' : 'Session ended (no scores to save)');
  },
  rebalance() {
    const p = state.plan;
    const form = liveForm(p);
    p.form = Object.fromEntries(form.rows.filter((r) => r.significant).map((r) => [r.id, r.shift]));
    adjust = freshAdjust();
    const open = p.rounds.slice(firstOpenRound(p.rounds));
    applyReplan({ core: open.filter((r) => !r.bonus).length, total: open.length });
    adjust.message = '';
    render(true);
    toast('Remaining rounds re-balanced');
  },
  'save-form'() {
    const form = liveForm(state.plan);
    rememberPlayers(state.plan.players, true);
    const done = form.flagged.filter((r) => setRosterRating(keyOf(r.name), r.suggested));
    const skipped = form.flagged.length - done.length;
    persistLib();
    save(state);
    toast(`${done.length ? `Saved ratings updated for ${done.map((r) => r.name).join(', ')}.` : 'No ratings changed.'}${skipped ? ` ${skipped} linked to other members ${skipped === 1 ? 'was' : 'were'} skipped.` : ''}`);
  },
  'roster-toggle'(el) {
    const s = state.setup;
    const r = lib.roster.find((x) => x.key === el.dataset.key);
    if (!r) return;
    const at = s.players.findIndex((p) => keyOf(p.name) === r.key);
    if (at >= 0) {
      s.players.splice(at, 1);
      if (!s.players.length) s.players.push({ id: `p${s.nextId++}`, name: '', rating: '' });
    } else {
      if (s.players.filter((p) => p.name.trim()).length >= MAX_PLAYERS) { toast(`The limit is ${MAX_PLAYERS} players.`); return; }
      const rating = r.rating === null || r.rating === undefined ? '' : String(r.rating);
      const empty = s.players.find((p) => p.name.trim() === '' && String(p.rating).trim() === '');
      if (empty) { empty.name = r.name; empty.rating = rating; }
      else s.players.push({ id: `p${s.nextId++}`, name: r.name, rating });
    }
    commit(true);
  },
  'roster-edit'() { rosterEditing = !rosterEditing; render(true); },
  'roster-rename'(el) { renamePlayer(el.dataset.key); },
  'roster-remove'(el) {
    const gone = lib.roster.find((r) => r.key === el.dataset.key);
    if (isLocked(gone)) { toast('Only that member or the group owner can remove this player.'); return; }
    if (!confirm(`Forget ${gone?.name}? Past results stay in History.`)) return;
    lib.roster = lib.roster.filter((r) => r.key !== el.dataset.key);
    persistLib();
    pushRoster({ remove: [el.dataset.key] });
    if (!lib.roster.length) rosterEditing = false;
    render(true);
  },
  'open-history'() { backTo = state.screen; state.screen = 'history'; historyPick = null; render(); },
  'close-history'() { goBack(); },
  'open-account'() { backTo = state.screen; state.screen = 'account'; acctUi.message = ''; acctUi.tempPassword = null; commit(); refreshGroup(); },
  'close-account'() { goBack(); },
  'pick-player'(el) { historyPick = historyPick === el.dataset.key ? null : el.dataset.key; render(true); },
  'delete-session'(el) {
    if (!confirm(account.active ? 'Delete this session from the group history, for everyone?' : 'Delete this session from History?')) return;
    const gone = lib.history.find((s) => s.id === el.dataset.id);
    if (account.active && gone?.sid) {
      account.call('DELETE', `/groups/${account.group.id}/history/${gone.sid}`).catch((err) => cloudError(err, 'Could not delete it for the group.'));
    }
    lib.history = lib.history.filter((s) => s.id !== el.dataset.id);
    persistLib();
    render(true);
  },
  'clear-history'() {
    if (account.active && account.group.role !== 'owner') { toast('Only the group owner can clear the whole history.'); return; }
    if (!confirm(account.active ? 'Delete all past sessions for the whole group? Saved players are kept.' : 'Delete all past sessions? Saved players are kept.')) return;
    if (account.active) account.call('DELETE', `/groups/${account.group.id}/history/all`).catch((err) => cloudError(err, 'Could not clear the group history.'));
    lib.history = [];
    persistLib();
    render();
  },
  'apply-history-form'() {
    const rows = historyForm(lib);
    const done = [];
    for (const r of rows) {
      if (!lib.roster.some((x) => x.key === r.key)) lib.roster.push({ key: r.key, name: r.name, rating: r.suggested });
      if (setRosterRating(r.key, r.suggested)) done.push(r);
    }
    const skipped = rows.length - done.length;
    persistLib();
    save(state);
    render(true);
    toast(`${done.length ? `Saved ratings updated for ${done.map((r) => r.name).join(', ')}.` : 'No ratings changed.'}${skipped ? ` ${skipped} linked to other members ${skipped === 1 ? 'was' : 'were'} skipped.` : ''}`);
  },
  async 'share-text'() {
    const text = shareText(state.plan);
    if (navigator.share) {
      try { await navigator.share({ text }); return; } catch (e) { if (e?.name === 'AbortError') return; }
    }
    toast((await copyText(text)) ? 'Copied. Paste it in your group chat.' : 'Could not copy on this browser.');
  },
  async 'share-link'() {
    const copy = JSON.parse(JSON.stringify(state));
    if (copy.plan) delete copy.plan.cloud;
    const url = `${location.origin}${location.pathname}#${await encodeShare(copy)}`;
    toast((await copyText(url)) ? 'Link copied' : 'Could not copy on this browser.');
  },
};

root.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || el.disabled) return;
  actions[el.dataset.action]?.(el);
});

root.addEventListener('submit', (e) => {
  const form = e.target.closest('form[data-submit]');
  if (!form) return;
  e.preventDefault();
  actions[form.dataset.submit]?.(form);
});

root.addEventListener('input', (e) => {
  const el = e.target;
  if (el.dataset.score) { onScoreInput(el); return; }
  if (el.dataset.field) {
    const row = state.setup.players.find((p) => p.id === el.closest('.prow').dataset.pid);
    if (row) row[el.dataset.field] = el.value;
    const count = document.getElementById('pcount');
    if (count) count.textContent = state.setup.players.filter((p) => p.name.trim() !== '' || (state.setup.rated !== false && String(p.rating).trim() !== '')).length;
    save(state);
    return;
  }
  if (el.dataset.adjust && adjust) {
    const key = el.dataset.adjust;
    if (key === 'keepCurrent') adjust.keepCurrent = el.checked;
    else if (key === 'leftMin' || key === 'leftMax') { el.value = el.value.replace(/\D/g, ''); adjust[key] = el.value; }
    else adjust[key] = el.value;
  }
});

root.addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset.linkUser) {
    // Owner assigns a member to a saved player; "Not linked" clears their current one.
    const current = lib.roster.find((r) => r.userId === el.dataset.linkUser);
    if (el.value) linkPlayer(el.value, el.dataset.linkUser);
    else if (current) linkPlayer(current.id, null);
    return;
  }
  const key = el.dataset.setup;
  if (!key) return;
  const s = state.setup;
  s[key] = key === 'pace' ? el.value : Number(el.value);
  if (key === 'minMinutes' && s.maxMinutes < s.minMinutes) s.maxMinutes = s.minMinutes;
  if (key === 'maxMinutes' && s.maxMinutes < s.minMinutes) s.minMinutes = s.maxMinutes;
  commit(true);
});

// Enter moves to the next field instead of doing nothing.
root.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.target.tagName !== 'INPUT' || e.target.type === 'checkbox' || e.target.closest('form')) return;
  const inputs = [...root.querySelectorAll('input[type="text"]')];
  const next = inputs[inputs.indexOf(e.target) + 1];
  e.preventDefault();
  if (next) next.focus(); else e.target.blur();
});

Object.assign(actions, cloudActions);

function boot() {
  useLibrary();
  const c = state.plan?.cloud;
  if (c && (!account.signedIn || !account.groups.some((g) => g.id === c.gid))) { state.plan = null; save(state); }
  render();
  if (watch) return;
  if (state.plan?.cloud) connectLive();
  refreshGroup();
}

function wake() {
  if (document.visibilityState === 'hidden') return;
  if (watch) { watchStream?.kick(); return; }
  stream?.kick();
  flushScores();
  if (Date.now() - lastRefresh > 20000) refreshGroup();
}
document.addEventListener('visibilitychange', wake);
window.addEventListener('online', wake);
window.addEventListener('hashchange', () => { if (/^#(watch|join)=/.test(location.hash)) location.reload(); });

importFromHash().finally(boot);

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
