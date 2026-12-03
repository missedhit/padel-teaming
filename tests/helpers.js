export const mk = (ratings) => ratings.map((r, i) => ({ id: `p${i + 1}`, name: `P${i + 1}`, rating: r }));

export const cfg = (minMinutes, maxMinutes, courts = 1, extra = {}) => ({
  minMinutes, maxMinutes, courts, pace: 'normal', warmup: 5, ...extra,
});

// Rating profiles used across tests, generated for any group size.
export const PROFILES = {
  flat: (n) => Array.from({ length: n }, () => 3.5),
  close: (n) => Array.from({ length: n }, (_, i) => 3.25 + (i % 4) * 0.25),
  wide: (n) => Array.from({ length: n }, (_, i) => 2 + (3.5 * i) / (n - 1)),
  outlier: (n) => Array.from({ length: n }, (_, i) => (i === 0 ? 6 : 3 + (i % 3) * 0.25)),
  clusters: (n) => Array.from({ length: n }, (_, i) => (i < n / 2 ? 5 - (i % 2) * 0.25 : 2.5 + (i % 2) * 0.25)),
};

export function partnerCounts(players, rounds) {
  const counts = new Map();
  for (const round of rounds) {
    for (const m of round.matches) {
      for (const team of [m.a, m.b]) {
        const key = [...team].sort().join('|');
        counts.set(key, (counts.get(key) || 0) + 1);
      }
    }
  }
  const all = [];
  for (let i = 0; i < players.length; i++) {
    for (let j = i + 1; j < players.length; j++) {
      all.push(counts.get([players[i].id, players[j].id].sort().join('|')) || 0);
    }
  }
  return all;
}
