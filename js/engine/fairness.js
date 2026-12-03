// Per-player fairness numbers and a structural check of a schedule.

export function computeReport(players, rounds) {
  const byId = new Map(players.map((p) => [p.id, p]));
  const rows = new Map(players.map((p) => [p.id, {
    id: p.id, name: p.name, rating: p.rating,
    matches: 0, sits: 0, maxSitRun: 0, run: 0,
    partners: new Map(), partnerSum: 0, oppSum: 0, edgeSum: 0,
  }]));
  let imbalanceSum = 0;
  let matchCount = 0;

  for (const round of rounds) {
    const sitting = new Set(round.sit);
    for (const m of round.matches) {
      const ids = [...m.a, ...m.b];
      if (!ids.every((id) => byId.has(id))) continue;
      const r = (id) => byId.get(id).rating;
      const diff = r(m.a[0]) + r(m.a[1]) - r(m.b[0]) - r(m.b[1]);
      imbalanceSum += Math.abs(diff);
      matchCount++;
      const sides = [[m.a, m.b, diff], [m.b, m.a, -diff]];
      for (const [team, opp, edge] of sides) {
        team.forEach((id, k) => {
          const row = rows.get(id);
          const partner = team[1 - k];
          row.matches++;
          row.partners.set(partner, (row.partners.get(partner) || 0) + 1);
          row.partnerSum += r(partner);
          row.oppSum += (r(opp[0]) + r(opp[1])) / 2;
          row.edgeSum += edge;
        });
      }
    }
    for (const row of rows.values()) {
      if (sitting.has(row.id)) {
        row.sits++;
        row.run++;
        row.maxSitRun = Math.max(row.maxSitRun, row.run);
      } else {
        row.run = 0;
      }
    }
  }

  const list = [...rows.values()].map((row) => {
    const counts = [...row.partners.values()];
    return {
      id: row.id, name: row.name, rating: row.rating,
      matches: row.matches, sits: row.sits, maxSitRun: row.maxSitRun,
      distinctPartners: row.partners.size,
      maxSamePartner: counts.length ? Math.max(...counts) : 0,
      avgPartner: row.matches ? row.partnerSum / row.matches : 0,
      avgOpponent: row.matches ? row.oppSum / row.matches : 0,
      // Positive: on the stronger pair on average. Near zero is fair.
      avgEdge: row.matches ? row.edgeSum / row.matches : 0,
    };
  });

  const matches = list.map((r) => r.matches);
  return {
    rows: list,
    minMatches: Math.min(...matches),
    maxMatches: Math.max(...matches),
    avgImbalance: matchCount ? imbalanceSum / matchCount : 0,
    matchCount,
  };
}

// Returns a list of problems. Empty means the schedule is structurally sound.
export function validateSchedule(players, rounds, usableCourts) {
  const errors = [];
  const ids = players.map((p) => p.id);
  rounds.forEach((round, i) => {
    const seen = new Map();
    const add = (id) => seen.set(id, (seen.get(id) || 0) + 1);
    for (const m of round.matches) [...m.a, ...m.b].forEach(add);
    round.sit.forEach(add);
    for (const id of ids) {
      const c = seen.get(id) || 0;
      if (c !== 1) errors.push(`round ${i + 1}: ${id} appears ${c} times`);
    }
    for (const id of seen.keys()) if (!ids.includes(id)) errors.push(`round ${i + 1}: unknown player ${id}`);
    if (round.matches.length !== usableCourts) errors.push(`round ${i + 1}: ${round.matches.length} matches for ${usableCourts} courts`);
  });
  return errors;
}
