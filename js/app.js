// Controller: owns the state, renders the current screen, handles events.
import { load, save, defaultState, encodeShare, decodeShare } from './store.js';
import { recommend, explain } from './engine/recommend.js';
import { buildSchedule, replan, firstOpenRound, joinOffset } from './engine/replan.js';
import { FORMATS, roundMinutes } from './engine/timing.js';
import { validateScore, roundDone } from './engine/scoring.js';
import { setupView, normalizePlayers, parseRating, MAX_PLAYERS, MAX_COURTS } from './ui/setup.js';
import { planView } from './ui/plan.js';
import { playView, measuredRoundMinutes, timeLeft, progressText } from './ui/play.js';
import { currentRoundIndex } from './ui/rounds.js';
import { shareText } from './ui/share.js';
import { toast, copyText, plural } from './ui/util.js';

const root = document.getElementById('app');
let state = load() || defaultState();
let setupErrors = [];
let adjust = null; // unsaved edits on the Adjust tab

async function importFromHash() {
  if (!/^#[sz]=/.test(location.hash)) return;
  const shared = await decodeShare(location.hash);
  history.replaceState(null, '', location.pathname + location.search);
  if (!shared) { toast('That link could not be read.'); return; }
  const busy = state.plan && state.plan.rounds.some((r) => r.matches.some((x) => x.score));
  if (busy && !confirm('Open the shared session? It replaces the session saved on this phone.')) return;
  state = shared;
  if (state.plan) state.plan.tab = 'rounds';
  adjust = null;
  save(state);
}

function planView_() {
  const p = state.plan;
  const rec = recommend(p.basePlayers, p.cfg);
  return { rec, ex: explain(rec, p.formatId, p.cfg, p.basePlayers) };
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
  let html = '';
  if (state.screen !== 'setup' && !state.plan) state.screen = 'setup';
  if (state.screen === 'setup') html = setupView(state, setupErrors);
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

function newSeed() {
  return Math.floor(Math.random() * 1e9) + 1;
}

// ---------- setup -> plan ----------

function buildPlan(formatId, seed = newSeed()) {
  const s = state.setup;
  const { players, errors } = normalizePlayers(s.players);
  const cfg = {
    minMinutes: s.minMinutes, maxMinutes: Math.max(s.minMinutes, s.maxMinutes),
    courts: s.courts, pace: s.pace, warmup: s.warmup,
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
  const cand = rec.candidates.find((c) => c.format.id === formatId) || rec.candidates[0];
  const rounds = buildSchedule({
    players, courts: cfg.courts, kind: cand.format.kind,
    coreRounds: cand.coreRounds, bonusRounds: cand.bonusRounds, seed,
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

function applyReplan() {
  const p = state.plan;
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
  const coreFit = Math.max(0, Math.floor((leftMin - used) / rm));
  const totalFit = Math.max(coreFit, Math.floor((leftMax - used) / rm));

  const res = replan({
    players, rounds: p.rounds, courts: p.cfg.courts, kind: format.kind,
    coreFit, totalFit, seed: newSeed(), keep,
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
}

function addLate() {
  const name = adjust.lateName.trim().replace(/\s+/g, ' ');
  const rating = parseRating(adjust.lateRating);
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
}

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
  'edit-setup'() { state.screen = 'setup'; commit(); },
  'use-format'(el) { buildPlan(el.dataset.format || undefined, state.plan.seed); },
  reshuffle() { buildPlan(state.plan.formatId); toast('New pairings'); },
  start() {
    state.plan.startedAt = Date.now();
    state.plan.tab = 'rounds';
    state.screen = 'play';
    adjust = null;
    commit();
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
    if (!confirm('End this session? The schedule and scores are cleared. Player names are kept.')) return;
    state.plan = null;
    state.screen = 'setup';
    adjust = null;
    commit();
  },
  async 'share-text'() {
    const text = shareText(state.plan);
    if (navigator.share) {
      try { await navigator.share({ text }); return; } catch (e) { if (e?.name === 'AbortError') return; }
    }
    toast((await copyText(text)) ? 'Copied. Paste it in your group chat.' : 'Could not copy on this browser.');
  },
  async 'share-link'() {
    const url = `${location.origin}${location.pathname}#${await encodeShare(state)}`;
    toast((await copyText(url)) ? 'Link copied' : 'Could not copy on this browser.');
  },
};

root.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || el.disabled) return;
  actions[el.dataset.action]?.(el);
});

root.addEventListener('input', (e) => {
  const el = e.target;
  if (el.dataset.score) { onScoreInput(el); return; }
  if (el.dataset.field) {
    const row = state.setup.players.find((p) => p.id === el.closest('.prow').dataset.pid);
    if (row) row[el.dataset.field] = el.value;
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
  if (e.key !== 'Enter' || e.target.tagName !== 'INPUT' || e.target.type === 'checkbox') return;
  const inputs = [...root.querySelectorAll('input[type="text"]')];
  const next = inputs[inputs.indexOf(e.target) + 1];
  e.preventDefault();
  if (next) next.focus(); else e.target.blur();
});

importFromHash().finally(() => render());

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
