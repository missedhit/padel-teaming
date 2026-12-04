// Plan screen: the recommendation, the reasoning, alternatives and the schedule.
import { shortLabel, matchWord } from '../engine/timing.js';
import { computeReport } from '../engine/fairness.js';
import { rotationReport } from '../engine/rotation.js';
import { esc, fmtRating, fmtDuration, plural, countText } from './util.js';
import { roundsView } from './rounds.js';

function stat(value, label) {
  return `<div class="stat"><b>${value}</b><span>${label}</span></div>`;
}

// "Everyone partners everyone" status for a session without ratings.
export function rotationCard(players, rounds, coreRounds = rounds.length) {
  const rep = rotationReport(players, rounds);
  const names = new Map(players.map((p) => [p.id, p.name]));
  let body;
  if (rep.completeAt) {
    body = `<p>Everyone has partnered everyone by the end of <b>round ${rep.completeAt}</b>${rep.completeAt > coreRounds ? ', which is in the bonus rounds' : ''}.</p>`;
  } else {
    const list = rep.missing.map(([a, b]) => `${esc(names.get(a))} + ${esc(names.get(b))}`).join(', ');
    body = `<p><b>${rep.covered} of ${rep.total}</b> partnerships are played in these ${plural(rounds.length, 'round', 'rounds')}. There is not enough time for the rest.</p>
      <p class="hint">Never partnered: ${list}.</p>`;
  }
  return { html: `<section class="card"><h3>Partner rotation</h3>${body}</section>`, completeAt: rep.completeAt };
}

export function fairnessTable(players, rounds, rated = true) {
  const rep = computeReport(players, rounds);
  if (!rated) {
    const plain = rep.rows.map((r) => `<tr><th scope="row">${esc(r.name)}</th><td>${r.matches}</td><td>${r.sits}</td><td>${r.distinctPartners}</td><td>${r.maxSamePartner}</td></tr>`).join('');
    return `<div class="tablewrap"><table class="data">
      <thead><tr><th scope="col">Player</th><th scope="col">Plays</th><th scope="col">Sits</th><th scope="col">Partners</th><th scope="col">Most with one</th></tr></thead>
      <tbody>${plain}</tbody></table></div>`;
  }
  const rows = rep.rows.map((r) => `<tr>
      <th scope="row">${esc(r.name)}</th>
      <td>${fmtRating(r.rating)}</td>
      <td>${r.matches}</td>
      <td>${r.sits}</td>
      <td>${r.distinctPartners}</td>
      <td>${r.avgPartner.toFixed(1)}</td>
      <td>${r.avgOpponent.toFixed(1)}</td>
    </tr>`).join('');
  return `<div class="tablewrap"><table class="data">
      <thead><tr><th scope="col">Player</th><th scope="col">Lvl</th><th scope="col">Plays</th><th scope="col">Sits</th>
      <th scope="col">Partners</th><th scope="col">Avg partner</th><th scope="col">Avg opp.</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <p class="hint">Average gap between the two pairs: ${rep.avgImbalance.toFixed(2)} rating points per match (0 is perfectly even).</p>`;
}

export function planView(state, view) {
  const { plan } = state;
  const { ex, rec } = view;
  const c = ex.chosen;
  const g = rec.analysis;
  const f = c.format;
  const word = matchWord(f, 2);
  const rated = plan.cfg.rated !== false;
  const rotation = rated ? null : rotationCard(plan.players, plan.rounds, c.coreRounds);

  const alternatives = ex.alternatives.map((a) => `
    <div class="alt">
      <div>
        <b>${esc(shortLabel(a.format))}</b>
        <span>${a.coreRounds}${a.bonusRounds ? ` + ${a.bonusRounds}` : ''} rounds, ${countText(a.matchesCore)} ${matchWord(a.format, 2)} each, ~${Math.round(a.roundMin)} min a round${a.equal ? '' : ', unequal play'}</span>
      </div>
      <button class="ghost" data-action="use-format" data-format="${a.format.id}">Use</button>
    </div>`).join('');

  return `
  <header class="top slim">
    <button class="link" data-action="edit-setup">&lsaquo; Edit</button>
    <h1>Your plan</h1>
    <span></span>
  </header>

  <section class="card hero">
    <div class="eyebrow">${ex.isTopPick ? 'Recommended format' : 'Your choice'}</div>
    <h2>${esc(ex.title)}</h2>
    <div class="stats">
      ${stat(`${c.coreRounds}${c.bonusRounds ? `<i> + ${c.bonusRounds}</i>` : ''}`, c.bonusRounds ? 'rounds + bonus' : 'rounds')}
      ${stat(countText(c.matchesCore), `${word} each`)}
      ${stat(`~${Math.round(c.roundMin)}`, 'min a round')}
      ${stat(fmtDuration(c.coreMinutes), 'core plan')}
    </div>
    ${ex.isTopPick ? '' : '<button class="link light" data-action="use-format" data-format="">Back to the recommended format</button>'}
  </section>

  ${ex.warnings.length ? `<section class="card warn"><h3>Heads up</h3><ul>${ex.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></section>` : ''}

  ${rotation ? rotation.html : ''}

  <section class="card">
    <h3>Why this format</h3>
    <ul class="reasons">${ex.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
  </section>

  <section class="card">
    <h3>How to play</h3>
    <ul>${ex.rules.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
  </section>

  ${alternatives ? `<section class="card"><h3>Other options</h3>${alternatives}</section>` : ''}

  <section>
    <div class="split pad">
      <h3>Schedule</h3>
      <button class="ghost" data-action="reshuffle">Reshuffle</button>
    </div>
    ${roundsView(plan.rounds, {
      editable: false, showRatings: rated, showFairStops: g.sitOut > 0, rotationAt: rotation?.completeAt, me: view.me,
      format: f, players: plan.players, multiCourt: g.usableCourts > 1,
    })}
    <p class="hint pad">${rated ? 'The small number under each pair is its combined rating. ' : ''}${g.sitOut > 0 ? `Stop only at a fair stopping point and everyone has played the same number of ${word}.` : ''}</p>
  </section>

  <details class="card">
    <summary>Fairness check (${plural(plan.rounds.length, 'round', 'rounds')})</summary>
    ${fairnessTable(plan.players, plan.rounds, rated)}
  </details>

  <div class="bar two">
    <button class="ghost" data-action="share-text">Share</button>
    <button class="primary" data-action="start">Start session</button>
  </div>`;
}
