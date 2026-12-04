// Builds the initial schedule, and rebuilds the remaining rounds mid-session
// (someone left, someone arrived, or time is running short).
import { analyzeGroup } from './analyze.js';
import { createState, applyRound, generateRounds, markFairStops, weightsFor } from './schedule.js';
import { buildRotation, searchRotation } from './rotation.js';

export function buildSchedule({ players, courts, kind, coreRounds, bonusRounds, seed, rated = true }) {
  const g = analyzeGroup(players, courts);
  const rounds = !rated
    ? buildRotation({ players, usableCourts: g.usableCourts, count: coreRounds + bonusRounds, seed })
    : generateRounds({
    players,
    usableCourts: g.usableCourts,
    count: coreRounds + bonusRounds,
    seed,
    weights: weightsFor(g.level, kind, g.usableCourts),
  });
  rounds.forEach((r, i) => { r.bonus = i >= coreRounds; });
  markFairStops(rounds, players);
  return rounds;
}

// Everything up to the last round with a score entered is history and is never touched.
export function firstOpenRound(rounds) {
  for (let i = rounds.length - 1; i >= 0; i--) {
    if (rounds[i].matches.some((m) => m.score)) return i + 1;
  }
  return 0;
}

// Head start for a late arrival: one match behind the least-played active player,
// so they get on court soon without playing every round to catch up.
export function lateOffset(activePlayers, rounds) {
  if (!activePlayers.length) return 0;
  const state = createState(activePlayers);
  rounds.forEach((r) => applyRound(state, r));
  return Math.max(0, Math.min(...state.eff) - 1);
}

// Same idea for someone who already has matches (a player who stepped out and came back).
export function joinOffset(player, others, rounds) {
  const target = lateOffset(others, rounds);
  const played = rounds.reduce((n, r) => n + r.matches.filter((m) => [...m.a, ...m.b].includes(player.id)).length, 0);
  return Math.max(player.offset || 0, target - played);
}

// players: everyone ever in the session, { id, name, rating, active, offset }.
// coreFit / totalFit: how many more rounds fit in the minimum / maximum time left.
// keep: how many rounds from the start are fixed (defaults to everything with a score).
export function replan({ players, rounds, courts, kind, coreFit, totalFit, seed, keep = firstOpenRound(rounds), rated = true }) {
  keep = Math.max(0, Math.min(rounds.length, keep));
  const kept = rounds.slice(0, keep);
  const active = players.filter((p) => p.active !== false);
  const g = analyzeGroup(active, courts);
  if (g.n < 4) return { ok: false, error: 'Fewer than 4 players are left, so no more doubles can be scheduled.' };

  totalFit = Math.max(coreFit, totalFit);
  if (totalFit <= 0) return { ok: true, rounds: kept, added: 0, core: 0, analysis: g };

  const state = createState(active);
  kept.forEach((r) => applyRound(state, r));
  const fresh = !rated
    ? searchRotation({ players: active, usableCourts: g.usableCourts, count: totalFit, seed, base: state, attempts: g.usableCourts >= 3 ? 12 : 40 }).rounds
    : generateRounds({
    players: active,
    usableCourts: g.usableCourts,
    count: totalFit,
    seed,
    weights: weightsFor(g.level, kind, g.usableCourts),
    state,
  });
  const all = [...kept, ...fresh];
  markFairStops(all, active, keep);

  // Cut at fair stopping points where there are any; otherwise use the time that fits.
  const lastFair = (limit, after) => {
    for (let i = limit; i > after; i--) if (fresh[i - 1].fairStop) return i;
    return 0;
  };
  const core = lastFair(coreFit, 0) || coreFit;
  const total = lastFair(totalFit, core) || core;
  const out = fresh.slice(0, total);
  out.forEach((r, i) => { r.bonus = i >= core; });
  return { ok: true, rounds: [...kept, ...out], added: out.length, core, analysis: g };
}
