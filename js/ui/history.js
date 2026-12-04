// History screen: all-time table, head-to-head, long-run rating check, past sessions.
import { FORMATS, shortLabel } from '../engine/timing.js';
import { aggregate, headToHead, historyMatches, resolveHistory, personalStats } from '../engine/history.js';
import { fitRatings } from '../engine/ratings.js';
import { esc, fmtRating, plural } from './util.js';
import { shiftText } from './form.js';

const pct = (x) => `${Math.round(x * 100)}%`;
const day = (ms) => new Date(ms).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

// Long-run suggestions: every recorded match, measured against the saved ratings.
export function historyForm(lib) {
  const history = resolveHistory(lib.history, lib.roster);
  const saved = new Map(lib.roster.map((r) => [r.key, r]));
  const last = new Map();
  // Sessions played without ratings store no rating: keep the last known one.
  for (const s of history) for (const p of s.players) last.set(p.key, { ...p, rating: p.rating ?? last.get(p.key)?.rating ?? null });
  const players = [...last.values()].map((p) => ({
    id: p.key, name: saved.get(p.key)?.name || p.name,
    rating: saved.get(p.key)?.rating ?? p.rating,
  })).map((p) => ({ ...p, known: p.rating !== null && p.rating !== undefined, rating: p.rating ?? 3.5 }));
  const fit = fitRatings(players, historyMatches(history), { minMatches: 6 });
  return players
    .map((p) => ({ ...fit.get(p.id), key: p.id, name: p.name, rating: p.rating }))
    .filter((r) => r.significant && players.find((p) => p.id === r.key).known)
    .sort((a, b) => Math.abs(b.shift) - Math.abs(a.shift));
}

function sessionView(s) {
  const format = FORMATS[s.formatId];
  const names = new Map(s.players.map((p) => [p.key, p.name]));
  const n = (key) => esc(names.get(key) || key);
  const winners = s.standings.filter((r) => r.rank === 1).map((r) => r.name).join(', ');
  let lastRound = 0;
  const results = s.matches.map((m) => {
    const head = m.r !== lastRound ? `<div class="rhead">Round ${m.r}</div>` : '';
    lastRound = m.r;
    return `${head}<div class="result"><span>${n(m.a[0])} + ${n(m.a[1])}</span><b>${m.s[0]} : ${m.s[1]}</b><span>${n(m.b[0])} + ${n(m.b[1])}</span></div>`;
  }).join('');
  const standings = s.standings.map((r) => `<tr>
      <td>${r.rank}</td><th scope="row">${esc(r.name)}</th><td>${r.played}</td><td>${r.wins}</td>
      <td class="strong">${r.pts}</td><td>${r.diff > 0 ? '+' : ''}${r.diff}</td>
    </tr>`).join('');
  return `<details class="card session">
    <summary>
      <div>
        <b>${day(s.endedAt)}</b>
        <span>${esc(format ? shortLabel(format) : s.formatId)}, ${plural(s.players.length, 'player', 'players')}, ${plural(s.matches.length, 'result', 'results')}. Won by ${esc(winners || '-')}</span>
      </div>
    </summary>
    <div class="tablewrap"><table class="data board">
      <thead><tr><th scope="col">#</th><th scope="col">Player</th><th scope="col">Played</th><th scope="col">Won</th>
      <th scope="col">${format?.kind === 'race' ? 'Games' : 'Pts'}</th><th scope="col">+/-</th></tr></thead>
      <tbody>${standings}</tbody>
    </table></div>
    <div>${results}</div>
    <button class="ghost wide danger" data-action="delete-session" data-id="${esc(s.id)}">Delete this session</button>
  </details>`;
}

function myCard(history, meKey) {
  const me = meKey ? personalStats(history, meKey) : null;
  if (!me) return '';
  const stat = (value, label) => `<div class="stat"><b>${value}</b><span>${label}</span></div>`;
  const partner = me.bestPartner ? `Best with <b>${esc(me.bestPartner.name)}</b> (${me.bestPartner.withWins} of ${me.bestPartner.withPlayed} won).` : '';
  const rival = me.toughest ? ` Toughest opponent: <b>${esc(me.toughest.name)}</b> (${me.toughest.vsWins} of ${me.toughest.vsPlayed} won).` : '';
  return `<section class="card mine">
    <h3>My stats</h3>
    <div class="stats">
      ${stat(me.played, 'matches')}
      ${stat(pct(me.winRate), 'won')}
      ${stat(pct(me.share), 'share')}
      ${stat(`${me.sessionWins}/${me.sessions}`, 'sessions won')}
    </div>
    ${partner || rival ? `<p class="hint">${partner}${rival}</p>` : '<p class="hint">Partner and opponent highlights appear after a few more matches.</p>'}
  </section>`;
}

export function historyView(lib, selectedKey, meKey = null) {
  const history = resolveHistory(lib.history, lib.roster);
  const table = aggregate(history);
  const selected = table.find((r) => r.key === selectedKey) || null;
  const rows = table.map((r, i) => `<tr class="pick${selected?.key === r.key ? ' on' : ''}${r.key === meKey ? ' me' : ''}" data-action="pick-player" data-key="${esc(r.key)}">
      <td>${i + 1}</td><th scope="row">${esc(r.name)}${r.key === meKey ? ' <small>you</small>' : ''}</th><td>${r.sessions}</td><td>${r.played}</td>
      <td>${pct(r.winRate)}</td><td class="strong">${pct(r.share)}</td>
    </tr>`).join('');

  let h2h = '';
  if (selected) {
    const list = headToHead(history, selected.key).map((r) => `<tr>
        <th scope="row">${esc(r.name)}</th>
        <td>${r.withPlayed ? `${r.withWins} / ${r.withPlayed}` : '-'}</td>
        <td>${r.vsPlayed ? `${r.vsWins} / ${r.vsPlayed}` : '-'}</td>
      </tr>`).join('');
    h2h = `<section class="card">
      <h3>${esc(selected.name)}: head-to-head</h3>
      <div class="tablewrap"><table class="data">
        <thead><tr><th scope="col">Other player</th><th scope="col">Won as partners</th><th scope="col">Won against</th></tr></thead>
        <tbody>${list}</tbody>
      </table></div>
      <p class="hint">Wins out of matches played. ${esc(selected.name)} has won ${plural(selected.sessionWins, 'session', 'sessions')} of ${selected.sessions}.</p>
    </section>`;
  }

  const form = historyForm(lib);
  const formCard = form.length ? `<section class="card">
      <h3>Rating check, all sessions</h3>
      ${form.map((r) => `<div class="formrow">
        <div><b>${esc(r.name)}</b><br><span>saved ${fmtRating(r.rating)}, plays like ${fmtRating(r.suggested)} over ${r.played} matches</span></div>
        <span class="shift ${r.shift > 0 ? 'up' : 'down'}">${shiftText(r.shift)}</span>
      </div>`).join('')}
      <button class="primary wide" data-action="apply-history-form">Update saved ratings</button>
      <p class="hint">Compares every recorded result with the saved ratings. Needs at least 6 matches per player.</p>
    </section>` : '';

  const sessions = [...history].sort((a, b) => b.endedAt - a.endedAt).map(sessionView).join('');

  return `
  <header class="top slim">
    <button class="link" data-action="close-history">&lsaquo; Back</button>
    <h1>History</h1>
    <span></span>
  </header>
  ${lib.history.length ? `
  ${myCard(history, meKey)}
  <section class="card">
    <h3>All-time table</h3>
    <div class="tablewrap"><table class="data board">
      <thead><tr><th scope="col">#</th><th scope="col">Player</th><th scope="col">Sessions</th><th scope="col">Matches</th>
      <th scope="col">Won</th><th scope="col">Share</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <p class="hint">Share is the part of all points (or games) a player's pairs won. It is comparable across formats and different numbers of matches. Tap a player for their head-to-head.</p>
  </section>
  ${h2h}
  ${formCard}
  <h3 class="pad">Sessions</h3>
  ${sessions}
  <button class="ghost wide danger" data-action="clear-history">Delete all history</button>`
    : '<section class="card"><p class="empty">No sessions yet. A session is saved here when you end it.</p></section>'}`;
}
