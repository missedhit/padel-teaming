// Classic Americano without ratings: build rounds so that every player partners
// every other player at least once, in as few rounds as possible, while play
// counts never differ by more than one.
//
// The search is a randomised greedy: each round takes the least-played players,
// tries many line-ups and pairings, and keeps the one that creates the most new
// partnerships. Whole schedules are restarted from different seeds and the best
// one kept. ROTATION holds, for every group size and court count, the shortest
// full rotation this search has found and the seed that reproduces it.
import { mulberry32 } from './rng.js';
import { createState, applyRound } from './schedule.js';
import { ROTATION } from './rotation-table.js';

const pairKey = (a, b) => (a < b ? a * 64 + b : b * 64 + a);

function perfectMatchings(items) {
  if (items.length === 0) return [[]];
  const [first, ...rest] = items;
  const out = [];
  rest.forEach((partner, i) => {
    const others = rest.filter((_, j) => j !== i);
    for (const m of perfectMatchings(others)) out.push([[first, partner], ...m]);
  });
  return out;
}

function shuffleInPlace(arr, rnd) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// Uncovered partners still needed by each player.
function degrees(state) {
  return state.pc.map((row, i) => row.reduce((n, c, j) => n + (i !== j && c === 0 ? 1 : 0), 0));
}

function scoreMatching(state, deg, pairs, rnd) {
  let score = 0;
  for (const [a, b] of pairs) {
    const c = state.pc[a][b];
    // A new partnership is worth far more than anything else; among those,
    // serve the players who still have the most partners to get through.
    score += c === 0 ? 1000 + deg[a] + deg[b] : -40 * c;
  }
  return score + rnd();
}

function bestMatching(state, deg, playing, rnd) {
  if (playing.length <= 8) {
    let best = null;
    let bestScore = -Infinity;
    for (const m of perfectMatchings(playing)) {
      const s = scoreMatching(state, deg, m, rnd);
      if (s > bestScore) { best = m; bestScore = s; }
    }
    return { pairs: best, score: bestScore };
  }
  // Larger line-ups: randomised greedy matching, best of several.
  let best = null;
  let bestScore = -Infinity;
  for (let t = 0; t < 24; t++) {
    const left = shuffleInPlace([...playing], rnd).sort((x, y) => deg[y] - deg[x] + (rnd() - 0.5) * 2);
    const pairs = [];
    while (left.length) {
      const a = left.shift();
      let pick = 0;
      let pickScore = -Infinity;
      left.forEach((b, i) => {
        const s = (state.pc[a][b] === 0 ? 1000 + deg[b] : -40 * state.pc[a][b]) + rnd();
        if (s > pickScore) { pick = i; pickScore = s; }
      });
      pairs.push([a, left.splice(pick, 1)[0]]);
    }
    const s = scoreMatching(state, deg, pairs, rnd);
    if (s > bestScore) { best = pairs; bestScore = s; }
  }
  return { pairs: best, score: bestScore };
}

// Group the chosen pairs into courts so that people meet new opponents.
function groupIntoCourts(state, pairs, rnd) {
  const cost = (p, q) => state.oc[p[0]][q[0]] + state.oc[p[0]][q[1]] + state.oc[p[1]][q[0]] + state.oc[p[1]][q[1]];
  let best = null;
  let bestCost = Infinity;
  const options = pairs.length <= 8 ? perfectMatchings(pairs) : null;
  const tries = options ? options.length : 40;
  for (let t = 0; t < tries; t++) {
    let courts;
    if (options) courts = options[t];
    else {
      const sh = shuffleInPlace([...pairs], rnd);
      courts = [];
      for (let i = 0; i < sh.length; i += 2) courts.push([sh[i], sh[i + 1]]);
    }
    const c = courts.reduce((s, [p, q]) => s + cost(p, q) ** 2 + cost(p, q), 0) + rnd() * 0.01;
    if (c < bestCost) { best = courts; bestCost = c; }
  }
  return best;
}

function cloneState(s) {
  return {
    ...s,
    eff: [...s.eff], satLast: [...s.satLast], sitRun: [...s.sitRun], adv: [...s.adv],
    pc: s.pc.map((r) => [...r]), oc: s.oc.map((r) => [...r]),
  };
}

function oneRound(state, slots, rnd, lineups) {
  const n = state.n;
  const deg = degrees(state);
  const min = Math.min(...state.eff);
  const lowest = [];
  const rest = [];
  for (let i = 0; i < n; i++) (state.eff[i] === min ? lowest : rest).push(i);
  const must = lowest.length <= slots ? lowest : [];
  const pool = lowest.length <= slots ? rest : lowest;
  const need = slots - must.length;
  const forceRested = n - slots < slots;

  let best = null;
  let bestScore = -Infinity;
  const tries = pool.length === need ? 1 : lineups;
  for (let t = 0; t < tries; t++) {
    // Prefer people who sat last round and people with many partners still to meet.
    // When fewer sit than play, nobody has to sit twice in a row: last round's sitters go first.
    const ranked = pool
      .map((i) => ({ i, w: (state.satLast[i] ? (forceRested ? 1e6 : 3) : 0) + deg[i] * 0.5 + rnd() * 4 }))
      .sort((x, y) => y.w - x.w);
    const playing = [...must, ...ranked.slice(0, need).map((o) => o.i)];
    const res = bestMatching(state, deg, playing, rnd);
    const inPlay = new Set(playing);
    let repeatSits = 0;
    for (let i = 0; i < n; i++) if (!inPlay.has(i) && state.satLast[i]) repeatSits++;
    const score = res.score - repeatSits * 30;
    if (score > bestScore) { best = { pairs: res.pairs, inPlay }; bestScore = score; }
  }

  const courts = groupIntoCourts(state, best.pairs, rnd);
  const round = { matches: [], sit: [], bonus: false, fairStop: false };
  for (const [p, q] of courts) {
    round.matches.push({ a: [state.ids[p[0]], state.ids[p[1]]], b: [state.ids[q[0]], state.ids[q[1]]], score: null });
  }
  for (let i = 0; i < n; i++) if (!best.inPlay.has(i)) round.sit.push(state.ids[i]);
  applyRound(state, round);
  return round;
}

export function uncoveredPairs(state) {
  const out = [];
  for (let i = 0; i < state.n; i++) for (let j = i + 1; j < state.n; j++) if (state.pc[i][j] === 0) out.push([state.ids[i], state.ids[j]]);
  return out;
}

function quality(state) {
  let uncovered = 0;
  let repeats = 0;
  let oppSpread = 0;
  for (let i = 0; i < state.n; i++) {
    for (let j = i + 1; j < state.n; j++) {
      if (state.pc[i][j] === 0) uncovered++;
      else repeats += (state.pc[i][j] - 1) ** 2;
      oppSpread += state.oc[i][j] ** 2;
    }
  }
  return uncovered * 1e6 + repeats * 100 + oppSpread;
}

// One seeded attempt at `count` rounds, continuing from `base` if given.
export function attemptRotation({ players, usableCourts, count, seed, base = null, lineups = 12 }) {
  const state = base ? cloneState(base) : createState(players);
  const rnd = mulberry32(seed);
  const rounds = [];
  for (let r = 0; r < count; r++) rounds.push(oneRound(state, usableCourts * 4, rnd, lineups));
  return { rounds, state, uncovered: uncoveredPairs(state).length, quality: quality(state) };
}

// Best of several attempts. Stops early once every pair is covered.
// Best of several attempts. The number of attempts is capped by the size of the
// problem so a phone never waits long, and the search stops early once nothing
// better is possible: every pair covered, or no partnership wasted on a repeat.
const WORK_BUDGET = 9000;
export function searchRotation({ players, usableCourts, count, seed = 1, base = null, attempts = 40, stopWhenFull = false }) {
  const n = players.length;
  const cap = Math.floor(WORK_BUDGET / Math.max(1, n * count * usableCourts));
  attempts = Math.max(4, Math.min(attempts, cap));
  const before = base ? uncoveredPairs(base).length : (n * (n - 1)) / 2;
  const floor = Math.max(0, before - count * usableCourts * 2);
  let best = null;
  for (let t = 0; t < attempts; t++) {
    const res = attemptRotation({ players, usableCourts, count, seed: seed + t * 7919, base });
    res.seed = seed + t * 7919;
    if (!best || res.quality < best.quality) best = res;
    if (stopWhenFull && best.uncovered === 0) break;
    if (t >= 3 && best.uncovered <= floor) break;
  }
  return best;
}

export function lowerBound(n, usableCourts) {
  return Math.ceil((n * (n - 1)) / 2 / (usableCourts * 2));
}

export function rotationRounds(n, usableCourts) {
  return ROTATION[`${n}x${usableCourts}`]?.rounds ?? null;
}

function seededOrder(players, seed) {
  return shuffleInPlace([...players], mulberry32(seed * 31 + 7));
}

// The schedule for a session without ratings.
// If enough rounds are available it starts with the shortest known full rotation
// (relabelled by seed so a reshuffle gives different pairings), then keeps rotating.
// Otherwise it covers as many partnerships as the rounds allow.
export function buildRotation({ players, usableCourts, count, seed = 1 }) {
  if (count <= 0 || !usableCourts) return [];
  const entry = ROTATION[`${players.length}x${usableCourts}`];
  const order = seededOrder(players, seed);
  if (entry && count >= entry.rounds) {
    const first = attemptRotation({ players: order, usableCourts, count: entry.rounds, seed: entry.seed });
    if (first.uncovered === 0) {
      const extra = count - entry.rounds;
      if (!extra) return first.rounds;
      const more = searchRotation({ players: order, usableCourts, count: extra, seed, base: first.state, attempts: 12 });
      return [...first.rounds, ...more.rounds];
    }
  }
  const attempts = usableCourts >= 3 ? 30 : usableCourts === 2 ? 80 : 200;
  return searchRotation({ players: order, usableCourts, count, seed, attempts, stopWhenFull: true }).rounds;
}

// Where a list of rounds stands on "everyone partners everyone".
export function rotationReport(players, rounds) {
  const state = createState(players);
  const total = (players.length * (players.length - 1)) / 2;
  let completeAt = null;
  rounds.forEach((round, i) => {
    applyRound(state, round);
    if (completeAt === null && uncoveredPairs(state).length === 0) completeAt = i + 1;
  });
  const missing = uncoveredPairs(state);
  return { total, covered: total - missing.length, completeAt, missing };
}
