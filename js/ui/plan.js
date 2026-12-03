// Plan screen: the recommendation, the reasoning, alternatives and the schedule.
import { shortLabel, matchWord } from '../engine/timing.js';
import { computeReport } from '../engine/fairness.js';
import { esc, fmtRating, fmtDuration, plural, countText } from './util.js';
import { roundsView } from './rounds.js';

function stat(value, label) {
  return `<div class="stat"><b>${value}</b><span>${label}</span></div>`;
}

export function fairnessTable(players, rounds) {
  const rep = computeReport(players, rounds);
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
      editable: false, showRatings: true, showFairStops: g.sitOut > 0,
      format: f, players: plan.players, multiCourt: g.usableCourts > 1,
    })}
    <p class="hint pad">The small number under each pair is its combined rating. ${g.sitOut > 0 ? `Stop only at a fair stopping point and everyone has played the same number of ${word}.` : ''}</p>
  </section>

  <details class="card">
    <summary>Fairness check (${plural(plan.rounds.length, 'round', 'rounds')})</summary>
    ${fairnessTable(plan.players, plan.rounds)}
  </details>

  <div class="bar two">
    <button class="ghost" data-action="share-text">Share</button>
    <button class="primary" data-action="start">Start session</button>
  </div>`;
}
