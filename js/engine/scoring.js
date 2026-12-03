// Score validation and the individual leaderboard.

// Returns { ok, error?, partial? }.
export function validateScore(format, a, b) {
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0) {
    return { ok: false, error: 'Enter a whole number for both pairs.' };
  }
  const t = format.target;
  if (format.kind === 'americano') {
    if (a + b > t) return { ok: false, error: `Points must add up to ${t}, not ${a + b}.` };
    if (a + b === 0) return { ok: false, error: 'Enter the points for each pair.' };
    return { ok: true, partial: a + b < t };
  }
  const hi = Math.max(a, b);
  const lo = Math.min(a, b);
  if (hi > t) return { ok: false, error: `This is a race to ${t}: nobody can have more than ${t} games.` };
  if (hi === t && lo === t) return { ok: false, error: `Only one pair can reach ${t}.` };
  if (hi === 0) return { ok: false, error: 'Enter the games for each pair.' };
  return { ok: true, partial: hi < t };
}

export function roundDone(round) {
  return round.matches.length > 0 && round.matches.every((m) => m.score);
}

export function leaderboard(players, rounds) {
  const rows = new Map(players.map((p) => [p.id, {
    id: p.id, name: p.name, active: p.active !== false,
    played: 0, pts: 0, against: 0, wins: 0, draws: 0, losses: 0,
  }]));
  for (const round of rounds) {
    for (const m of round.matches) {
      if (!m.score) continue;
      const [sa, sb] = m.score;
      const apply = (team, mine, theirs) => {
        for (const id of team) {
          const row = rows.get(id);
          if (!row) continue;
          row.played++;
          row.pts += mine;
          row.against += theirs;
          if (mine > theirs) row.wins++;
          else if (mine < theirs) row.losses++;
          else row.draws++;
        }
      };
      apply(m.a, sa, sb);
      apply(m.b, sb, sa);
    }
  }
  const list = [...rows.values()].map((r) => ({
    ...r,
    diff: r.pts - r.against,
    avg: r.played ? r.pts / r.played : 0,
    avgDiff: r.played ? (r.pts - r.against) / r.played : 0,
  }));
  const counts = list.filter((r) => r.played > 0).map((r) => r.played);
  // If people have played different numbers of matches, totals are unfair: rank on averages.
  const byAverage = counts.length > 0 && Math.min(...counts) !== Math.max(...counts);
  list.sort((x, y) => {
    if ((y.played > 0) !== (x.played > 0)) return (y.played > 0) - (x.played > 0);
    if (byAverage) return y.avg - x.avg || y.avgDiff - x.avgDiff || y.wins - x.wins || x.name.localeCompare(y.name);
    return y.pts - x.pts || y.diff - x.diff || y.wins - x.wins || x.name.localeCompare(y.name);
  });
  let rank = 0;
  list.forEach((row, i) => {
    const prev = list[i - 1];
    const same = prev && (byAverage
      ? prev.avg === row.avg && prev.avgDiff === row.avgDiff
      : prev.pts === row.pts && prev.diff === row.diff);
    if (!same) rank = i + 1;
    row.rank = row.played ? rank : null;
  });
  return { rows: list, byAverage };
}
