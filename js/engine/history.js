// Session records and the statistics built from them. Players are matched
// across sessions by name (case-insensitive).
import { FORMATS } from './timing.js';
import { leaderboard } from './scoring.js';

export const keyOf = (name) => String(name ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

// Compact record of a finished session, or null if nothing was scored.
export function sessionRecord(plan, now = Date.now()) {
  const keys = new Map(plan.players.map((p) => [p.id, keyOf(p.name)]));
  const matches = [];
  plan.rounds.forEach((round, r) => {
    for (const m of round.matches) {
      if (!m.score) continue;
      matches.push({ r: r + 1, a: m.a.map((id) => keys.get(id)), b: m.b.map((id) => keys.get(id)), s: m.score });
    }
  });
  if (!matches.length) return null;
  const inPlay = new Set(matches.flatMap((m) => [...m.a, ...m.b]));
  const lb = leaderboard(plan.players, plan.rounds);
  return {
    id: `s${now}`,
    endedAt: now,
    startedAt: plan.startedAt || now,
    formatId: plan.formatId,
    rated: plan.cfg?.rated !== false,
    players: plan.players
      .filter((p) => inPlay.has(keyOf(p.name)))
      .map((p) => ({ key: keyOf(p.name), name: p.name, rating: plan.cfg?.rated === false ? null : p.rating, ...(p.pid ? { pid: p.pid } : {}) })),
    matches,
    byAverage: lb.byAverage,
    standings: lb.rows.filter((r) => r.played).map((r) => ({
      key: keyOf(r.name), name: r.name, rank: r.rank, played: r.played, wins: r.wins, pts: r.pts, diff: r.diff, avg: r.avg,
    })),
  };
}

// Maps every player in the history to who they are today, so a renamed player keeps
// one row. Order of trust: the stable player id, then the current name, then a former name.
export function resolveHistory(history, roster = []) {
  const byId = new Map(roster.filter((r) => r.id).map((r) => [r.id, r]));
  const byKey = new Map(roster.map((r) => [r.key, r]));
  const byAlias = new Map();
  for (const r of roster) for (const a of r.aliases || []) if (!byKey.has(a)) byAlias.set(a, r);
  return history.map((s) => {
    const to = new Map();
    const names = new Map();
    for (const p of s.players) {
      const row = (p.pid && byId.get(p.pid)) || byKey.get(p.key) || byAlias.get(p.key);
      to.set(p.key, row ? row.key : p.key);
      names.set(p.key, row ? row.name : p.name);
    }
    const k = (key) => to.get(key) ?? byKey.get(key)?.key ?? byAlias.get(key)?.key ?? key;
    const n = (key, fallback) => names.get(key) ?? byKey.get(key)?.name ?? byAlias.get(key)?.name ?? fallback;
    return {
      ...s,
      players: s.players.map((p) => ({ ...p, key: k(p.key), name: n(p.key, p.name) })),
      standings: s.standings.map((st) => ({ ...st, key: k(st.key), name: n(st.key, st.name) })),
      matches: s.matches.map((m) => ({ ...m, a: m.a.map(k), b: m.b.map(k) })),
    };
  });
}

// The headline numbers for one player's personal card.
export function personalStats(history, key) {
  const me = aggregate(history).find((r) => r.key === key);
  if (!me || !me.played) return null;
  const h2h = headToHead(history, key);
  const partners = h2h.filter((r) => r.withPlayed >= 2).sort((x, y) => y.withWins / y.withPlayed - x.withWins / x.withPlayed || y.withPlayed - x.withPlayed);
  const rivals = h2h.filter((r) => r.vsPlayed >= 2).sort((x, y) => x.vsWins / x.vsPlayed - y.vsWins / y.vsPlayed || y.vsPlayed - x.vsPlayed);
  return { ...me, bestPartner: partners[0] || null, toughest: rivals[0] || null };
}

export function historyMatches(history) {
  const out = [];
  for (const s of history) {
    const kind = FORMATS[s.formatId]?.kind || 'americano';
    for (const m of s.matches) out.push({ a: m.a, b: m.b, score: m.s, kind });
  }
  return out;
}

function blank(key, name) {
  return { key, name, sessions: 0, sessionWins: 0, played: 0, wins: 0, draws: 0, losses: 0, pts: 0, against: 0 };
}

// All-time table, best points share first.
export function aggregate(history) {
  const rows = new Map();
  const row = (key, name) => {
    if (!rows.has(key)) rows.set(key, blank(key, name || key));
    const r = rows.get(key);
    if (name) r.name = name;
    return r;
  };
  for (const s of [...history].sort((x, y) => x.endedAt - y.endedAt)) {
    for (const p of s.players) row(p.key, p.name).sessions++;
    for (const st of s.standings) if (st.rank === 1) row(st.key, st.name).sessionWins++;
    for (const m of s.matches) {
      const add = (team, mine, theirs) => team.forEach((key) => {
        const r = row(key);
        r.played++;
        r.pts += mine;
        r.against += theirs;
        if (mine > theirs) r.wins++; else if (mine < theirs) r.losses++; else r.draws++;
      });
      add(m.a, m.s[0], m.s[1]);
      add(m.b, m.s[1], m.s[0]);
    }
  }
  return [...rows.values()]
    .map((r) => ({
      ...r,
      winRate: r.played ? r.wins / r.played : 0,
      share: r.pts + r.against ? r.pts / (r.pts + r.against) : 0,
    }))
    .sort((x, y) => y.share - x.share || y.played - x.played || x.name.localeCompare(y.name));
}

// One player's record with and against everyone else.
export function headToHead(history, key) {
  const names = new Map();
  for (const s of history) for (const p of s.players) names.set(p.key, p.name);
  const rows = new Map();
  const row = (other) => {
    if (!rows.has(other)) {
      rows.set(other, { key: other, name: names.get(other) || other, withPlayed: 0, withWins: 0, vsPlayed: 0, vsWins: 0, vsLosses: 0 });
    }
    return rows.get(other);
  };
  for (const s of history) {
    for (const m of s.matches) {
      for (const [team, opp, mine, theirs] of [[m.a, m.b, m.s[0], m.s[1]], [m.b, m.a, m.s[1], m.s[0]]]) {
        if (!team.includes(key)) continue;
        const partner = team.find((k) => k !== key);
        if (partner) {
          const r = row(partner);
          r.withPlayed++;
          if (mine > theirs) r.withWins++;
        }
        for (const o of opp) {
          const r = row(o);
          r.vsPlayed++;
          if (mine > theirs) r.vsWins++;
          else if (mine < theirs) r.vsLosses++;
        }
      }
    }
  }
  return [...rows.values()].sort((x, y) => (y.withPlayed + y.vsPlayed) - (x.withPlayed + x.vsPlayed) || x.name.localeCompare(y.name));
}
