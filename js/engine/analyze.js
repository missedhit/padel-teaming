// Group analysis: how many sit out, how long a fair block is, how spread the ratings are.
export const OUTLIER_GAP = 1.25;
export const WIDE_SPREAD = 2.0;
export const CLOSE_SPREAD = 1.0;

export function gcd(a, b) {
  while (b) [a, b] = [b, a % b];
  return a;
}

export function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function analyzeGroup(players, courts) {
  const n = players.length;
  const usableCourts = Math.max(0, Math.min(courts, Math.floor(n / 4)));
  const slots = usableCourts * 4;
  const sitOut = n - slots;
  const g = slots ? gcd(n, slots) : 1;
  // Playing time is exactly equal every cycleLen rounds.
  const cycleLen = slots ? n / g : 0;
  const playsPerCycle = slots ? slots / g : 0;
  // Exact multiples of court capacity (8 on one court) need an occasional double
  // sit-out, otherwise the same foursomes would play each other all session.
  const fixedGroups = sitOut > 0 && slots > 0 && n % slots === 0;
  let maxSitRun = sitOut === 0 || !slots ? 0 : Math.ceil(sitOut / slots);
  if (fixedGroups) maxSitRun = Math.max(2, maxSitRun);

  const sorted = [...players].sort((a, b) => a.rating - b.rating);
  const ratings = sorted.map((p) => p.rating);
  const min = ratings[0] ?? 0;
  const max = ratings[n - 1] ?? 0;
  const spread = max - min;
  const mean = n ? ratings.reduce((s, x) => s + x, 0) / n : 0;

  const outliers = [];
  let clusters = null;
  if (n >= 4) {
    if (ratings[n - 1] - ratings[n - 2] >= OUTLIER_GAP) {
      outliers.push({ id: sorted[n - 1].id, dir: 'high', gap: ratings[n - 1] - ratings[n - 2] });
    }
    if (ratings[1] - ratings[0] >= OUTLIER_GAP) {
      outliers.push({ id: sorted[0].id, dir: 'low', gap: ratings[1] - ratings[0] });
    }
    for (let i = 1; i < n - 2; i++) {
      const gap = ratings[i + 1] - ratings[i];
      if (gap >= OUTLIER_GAP && (!clusters || gap > clusters.gap)) {
        clusters = { low: i + 1, high: n - i - 1, gap };
      }
    }
  }

  let level = spread > WIDE_SPREAD ? 'wide' : spread >= CLOSE_SPREAD ? 'mixed' : 'close';
  if (outliers.length || clusters) level = 'wide';

  return {
    n, courts, usableCourts, slots, sitOut, cycleLen, playsPerCycle,
    sitsPerCycle: cycleLen - playsPerCycle, maxSitRun, fixedGroups,
    min, max, spread, mean, level, outliers, clusters,
    pairsTotal: (n * (n - 1)) / 2,
  };
}
