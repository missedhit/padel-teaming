// Sit-out rotation and pairing optimizer.
// A round is { matches: [{ a: [id, id], b: [id, id], score: null }], sit: [id], bonus, fairStop }.
import { mulberry32 } from './rng.js';

const BACK_TO_BACK_PENALTY = 50;
// Low enough that a foursome is remixed once it has used up its three pairings.
const REMIX_SIT_PENALTY = 2;

// Balance matters more in set play (a lopsided set is long) than in Americano,
// where rotating partners and individual scoring even things out over the session.
export function weightsFor(level, kind, usableCourts) {
  const balance = kind === 'race'
    ? { close: 0.4, mixed: 0.8, wide: 1.5 }
    : { close: 0.3, mixed: 0.45, wide: 0.6 };
  return {
    partner: 1,
    opponent: 0.25,
    balance: balance[level] ?? 0.45,
    strength: 0.1,
    courtLevel: level === 'wide' && usableCourts > 1 ? 0.15 : 0,
  };
}

function matrix(n) {
  return Array.from({ length: n }, () => new Array(n).fill(0));
}

// players: [{ id, rating, offset? }]. offset is a head start in the play count,
// used for late arrivals so they do not have to play every round to catch up.
export function createState(players) {
  const n = players.length;
  return {
    n,
    ids: players.map((p) => p.id),
    index: new Map(players.map((p, i) => [p.id, i])),
    rating: players.map((p) => p.rating),
    eff: players.map((p) => p.offset || 0),
    satLast: new Array(n).fill(false),
    sitRun: new Array(n).fill(0),
    pc: matrix(n),
    oc: matrix(n),
    adv: new Array(n).fill(0),
  };
}

function applyMatch(state, a, b, c, d) {
  const present = [a, b, c, d].filter((x) => x !== undefined);
  for (const x of present) state.eff[x]++;
  if (a !== undefined && b !== undefined) { state.pc[a][b]++; state.pc[b][a]++; }
  if (c !== undefined && d !== undefined) { state.pc[c][d]++; state.pc[d][c]++; }
  for (const x of [a, b]) {
    for (const y of [c, d]) {
      if (x !== undefined && y !== undefined) { state.oc[x][y]++; state.oc[y][x]++; }
    }
  }
  if (present.length === 4) {
    const diff = state.rating[a] + state.rating[b] - state.rating[c] - state.rating[d];
    state.adv[a] += diff; state.adv[b] += diff;
    state.adv[c] -= diff; state.adv[d] -= diff;
  }
}

// Feed an already-played round into the state. Players no longer in the state are ignored.
export function applyRound(state, round) {
  const ix = (id) => state.index.get(id);
  const sitting = new Set(round.sit.map(ix).filter((x) => x !== undefined));
  const playing = new Set();
  for (const m of round.matches) {
    const [a, b, c, d] = [ix(m.a[0]), ix(m.a[1]), ix(m.b[0]), ix(m.b[1])];
    applyMatch(state, a, b, c, d);
    for (const x of [a, b, c, d]) if (x !== undefined) playing.add(x);
  }
  for (let i = 0; i < state.n; i++) {
    if (sitting.has(i)) { state.satLast[i] = true; state.sitRun[i]++; }
    else if (playing.has(i)) { state.satLast[i] = false; state.sitRun[i] = 0; }
  }
}

function matchCost(state, w, a, b, c, d) {
  const { pc, oc, rating, adv } = state;
  let cost = w.partner * (2 * pc[a][b] + 1 + 2 * pc[c][d] + 1);
  cost += w.opponent * (2 * (oc[a][c] + oc[a][d] + oc[b][c] + oc[b][d]) + 4);
  const diff = rating[a] + rating[b] - rating[c] - rating[d];
  cost += w.balance * diff * diff;
  // Nobody should be on the stronger (or weaker) side all session.
  cost += w.strength * (4 * diff * diff + 2 * diff * (adv[a] + adv[b] - adv[c] - adv[d]));
  if (w.courtLevel) {
    const rs = [rating[a], rating[b], rating[c], rating[d]];
    const range = Math.max(...rs) - Math.min(...rs);
    cost += w.courtLevel * range * range;
  }
  return cost;
}

const TEAM_SPLITS = [[0, 1, 2, 3], [0, 2, 1, 3], [0, 3, 1, 2]];

function bestSplit(state, w, four, rnd) {
  let best = null;
  let bestCost = Infinity;
  let ties = 0;
  for (const s of TEAM_SPLITS) {
    const cand = [four[s[0]], four[s[1]], four[s[2]], four[s[3]]];
    const cost = matchCost(state, w, ...cand);
    if (cost < bestCost - 1e-9) { best = cand; bestCost = cost; ties = 1; }
    else if (Math.abs(cost - bestCost) <= 1e-9 && rnd() < 1 / ++ties) best = cand;
  }
  return { arr: best, cost: bestCost };
}

function arrangementCost(state, w, arr) {
  let cost = 0;
  for (let k = 0; k < arr.length; k += 4) cost += matchCost(state, w, arr[k], arr[k + 1], arr[k + 2], arr[k + 3]);
  return cost;
}

function combinations(items, k) {
  const out = [];
  const pick = (start, acc) => {
    if (acc.length === k) { out.push([...acc]); return; }
    for (let i = start; i <= items.length - (k - acc.length); i++) {
      acc.push(items[i]); pick(i + 1, acc); acc.pop();
    }
  };
  pick(0, []);
  return out;
}

// Returns a flat array: every 4 entries are one court, as [a1, a2, b1, b2].
function bestArrangement(state, w, playing, rnd) {
  if (playing.length === 4) return bestSplit(state, w, playing, rnd);
  if (playing.length === 8) {
    // Exhaustive: 35 court splits x 3 x 3 team splits.
    const [first, ...rest] = playing;
    let best = null;
    let bestCost = Infinity;
    let ties = 0;
    for (const trio of combinations(rest, 3)) {
      const one = bestSplit(state, w, [first, ...trio], rnd);
      const two = bestSplit(state, w, rest.filter((x) => !trio.includes(x)), rnd);
      const cost = one.cost + two.cost;
      if (cost < bestCost - 1e-9) { best = [...one.arr, ...two.arr]; bestCost = cost; ties = 1; }
      else if (Math.abs(cost - bestCost) <= 1e-9 && rnd() < 1 / ++ties) best = [...one.arr, ...two.arr];
    }
    return { arr: best, cost: bestCost };
  }
  // 3+ courts: hill climb on player swaps from a few random starts.
  let best = null;
  let bestCost = Infinity;
  for (let restart = 0; restart < 6; restart++) {
    const arr = [...playing];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    let cost = arrangementCost(state, w, arr);
    let improved = true;
    while (improved) {
      improved = false;
      for (let i = 0; i < arr.length; i++) {
        for (let j = i + 1; j < arr.length; j++) {
          if (Math.floor(i / 2) === Math.floor(j / 2)) continue; // same team: no change
          [arr[i], arr[j]] = [arr[j], arr[i]];
          const next = arrangementCost(state, w, arr);
          if (next < cost - 1e-9) { cost = next; improved = true; }
          else [arr[i], arr[j]] = [arr[j], arr[i]];
        }
      }
    }
    if (cost < bestCost) { best = [...arr]; bestCost = cost; }
  }
  return { arr: best, cost: bestCost };
}

// Fewest plays first, then whoever sat last round, then random.
//
// "Trap" case: when the group is an exact multiple of the court capacity (8 on one
// court, 16 on two), always letting last round's sitters play freezes the group into
// fixed foursomes that never mix. There we also offer other equally-rested line-ups
// and let the cost decide when a remix is worth two people sitting twice in a row.
function playingCandidates(state, slots, rnd, trap) {
  const order = state.ids.map((_, i) => ({ i, eff: state.eff[i], sat: state.satLast[i] ? 0 : 1, r: rnd() }));
  order.sort((x, y) => x.eff - y.eff || x.sat - y.sat || x.r - y.r);
  const base = order.slice(0, slots).map((o) => o.i);
  if (!trap) return [base];
  const cut = order[slots - 1].eff;
  const must = order.filter((o) => o.eff < cut).map((o) => o.i);
  const tied = order.filter((o) => o.eff === cut).map((o) => o.i);
  const need = slots - must.length;
  const out = [base];
  if (tied.length > need) {
    for (let k = 0; k < 6; k++) {
      const pool = [...tied];
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      out.push([...must, ...pool.slice(0, need)]);
    }
  }
  return out;
}

function cloneState(s) {
  return {
    ...s,
    eff: [...s.eff], satLast: [...s.satLast], sitRun: [...s.sitRun], adv: [...s.adv],
    pc: s.pc.map((r) => [...r]), oc: s.oc.map((r) => [...r]),
  };
}

function attempt(base, w, slots, count, rnd) {
  const state = cloneState(base);
  const rounds = [];
  let total = 0;
  const sitOut = state.n - slots;
  const trap = sitOut > 0 && state.n % slots === 0;
  const sitPenalty = trap ? REMIX_SIT_PENALTY : sitOut < slots ? BACK_TO_BACK_PENALTY : 0;
  for (let r = 0; r < count; r++) {
    let pick = null;
    for (const playing of playingCandidates(state, slots, rnd, trap)) {
      const inPlay = new Set(playing);
      let repeatSits = 0;
      for (let i = 0; i < state.n; i++) if (!inPlay.has(i) && state.satLast[i]) repeatSits++;
      const res = bestArrangement(state, w, playing, rnd);
      const cost = res.cost + sitPenalty * repeatSits;
      if (!pick || cost < pick.cost - 1e-9) pick = { cost, arr: res.arr, inPlay };
    }
    const { arr, inPlay } = pick;
    total += pick.cost;
    const sit = [];
    for (let i = 0; i < state.n; i++) {
      if (inPlay.has(i)) { state.satLast[i] = false; state.sitRun[i] = 0; continue; }
      sit.push(i);
      state.satLast[i] = true;
      state.sitRun[i]++;
    }
    const matches = [];
    for (let k = 0; k < arr.length; k += 4) {
      applyMatch(state, arr[k], arr[k + 1], arr[k + 2], arr[k + 3]);
      matches.push({
        a: [state.ids[arr[k]], state.ids[arr[k + 1]]],
        b: [state.ids[arr[k + 2]], state.ids[arr[k + 3]]],
        score: null,
      });
    }
    rounds.push({ matches, sit: sit.map((i) => state.ids[i]), bonus: false, fairStop: false });
  }
  return { rounds, total };
}

function attemptsFor(n, usableCourts) {
  if (usableCourts >= 3) return 6;
  if (usableCourts === 2) return 16;
  return 60;
}

// Generates `count` rounds continuing from `state` (or from scratch).
export function generateRounds({ players, usableCourts, count, seed = 1, weights, state }) {
  const slots = usableCourts * 4;
  if (!slots || count <= 0) return [];
  const base = state || createState(players);
  const rnd = mulberry32(seed);
  let best = null;
  const tries = attemptsFor(base.n, usableCourts);
  for (let t = 0; t < tries; t++) {
    const res = attempt(base, weights, slots, count, rnd);
    if (!best || res.total < best.total - 1e-9) best = res;
  }
  return best.rounds;
}

// A round is a fair stopping point when every active player has played the same amount.
export function markFairStops(rounds, players, fromIndex = 0) {
  const state = createState(players);
  rounds.forEach((round, i) => {
    applyRound(state, round);
    if (i < fromIndex) return;
    const lo = Math.min(...state.eff);
    const hi = Math.max(...state.eff);
    round.fairStop = lo === hi;
  });
  return rounds;
}
