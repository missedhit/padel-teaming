// Estimates how far each player's real level is from the rating they entered,
// using the scores played so far.
//
// Model (an assumption, not a measurement): the share of points a pair wins is
// logistic in the difference between the two pairs' combined ratings. With
// K = 0.4 a pair that is 1.0 rating points stronger in total (0.5 per player)
// is expected to win about 60% of the points; games in a set swing harder.
// The estimate is pulled hard toward the entered rating and only shifts of half
// a point or more are reported. Tuned by simulation (6 players, 24-point matches
// with streaky scoring): about 2-4% of correctly rated players get flagged, and
// a player who is 1.5 points off is caught about 60% of the time after 9 rounds.
// One session is thin evidence; the all-time check over many sessions is stronger.
export const K = { americano: 0.4, race: 0.6 };
const EFFECTIVE_SAMPLES = { americano: 0.5, race: 1 }; // points within a match are not independent
const PRIOR_SD = 0.4;
const MAX_SHIFT = 1;
export const MIN_MATCHES = 3;
export const MIN_SHIFT = 0.5;

const sigmoid = (x) => 1 / (1 + Math.exp(-x));
const quarter = (x) => Math.round(x * 4) / 4;

export function expectedShare(diff, kind = 'americano') {
  return sigmoid((K[kind] || K.americano) * diff);
}

// players: [{ id, rating }]
// matches: [{ a: [id, id], b: [id, id], score: [x, y], kind }]
// Returns Map id -> { played, delta, suggested, shift, significant }
export function fitRatings(players, matches, opts = {}) {
  const { minMatches = MIN_MATCHES, minShift = MIN_SHIFT, priorSd = PRIOR_SD, samples = EFFECTIVE_SAMPLES } = opts;
  const index = new Map(players.map((p, i) => [p.id, i]));
  const n = players.length;
  const delta = new Array(n).fill(0);
  const played = new Array(n).fill(0);

  const usable = [];
  for (const m of matches) {
    if (!m.score) continue;
    const ids = [...m.a, ...m.b].map((id) => index.get(id));
    const total = m.score[0] + m.score[1];
    if (ids.some((i) => i === undefined) || total <= 0) continue;
    const kind = m.kind === 'race' ? 'race' : 'americano';
    usable.push({ ids, share: m.score[0] / total, weight: total * samples[kind], k: K[kind] });
    ids.forEach((i) => played[i]++);
  }

  if (usable.length) {
    const rate = 0.03;
    for (let iter = 0; iter < 800; iter++) {
      const grad = delta.map((d) => d / (priorSd * priorSd));
      for (const m of usable) {
        const [a, b, c, d] = m.ids;
        const r = (i) => players[i].rating + delta[i];
        const e = sigmoid(m.k * (r(a) + r(b) - r(c) - r(d)));
        const g = m.weight * (e - m.share) * m.k;
        grad[a] += g; grad[b] += g; grad[c] -= g; grad[d] -= g;
      }
      for (let i = 0; i < n; i++) delta[i] -= rate * grad[i];
    }
    // Scores only tell us about differences, so keep the group average where it was.
    const active = played.map((c, i) => (c ? i : -1)).filter((i) => i >= 0);
    const mean = active.reduce((s, i) => s + delta[i], 0) / active.length;
    for (const i of active) delta[i] = Math.max(-MAX_SHIFT, Math.min(MAX_SHIFT, delta[i] - mean));
  }

  const out = new Map();
  players.forEach((p, i) => {
    const suggested = Math.max(0, Math.min(7, quarter(p.rating + delta[i])));
    const shift = played[i] ? suggested - quarter(p.rating) : 0;
    out.set(p.id, {
      played: played[i],
      delta: played[i] ? delta[i] : 0,
      suggested: played[i] ? suggested : p.rating,
      shift,
      significant: played[i] >= minMatches && Math.abs(shift) >= minShift,
    });
  });
  return out;
}

export function matchesOf(rounds, kind) {
  const out = [];
  for (const round of rounds) for (const m of round.matches) if (m.score) out.push({ a: m.a, b: m.b, score: m.score, kind });
  return out;
}
