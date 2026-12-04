// Live session: score entry, leaderboard, adjustments, info.
import { shortLabel, matchWord, roundMinutes, FORMATS } from '../engine/timing.js';
import { median } from '../engine/analyze.js';
import { leaderboard, roundDone } from '../engine/scoring.js';
import { firstOpenRound } from '../engine/replan.js';
import { esc, fmtRating, plural } from './util.js';
import { roundsView, currentRoundIndex } from './rounds.js';
import { fairnessTable, rotationCard } from './plan.js';
import { formBanner, formCard } from './form.js';

// Median of real round-to-round gaps. Gaps far from the model are ignored
// (scores typed in afterwards in one go, or a long break).
export function measuredRoundMinutes(plan) {
  const model = roundMinutes(FORMATS[plan.formatId], plan.cfg.pace);
  const diffs = [];
  for (let i = 1; i < plan.doneAt.length; i++) {
    if (!plan.doneAt[i] || !plan.doneAt[i - 1]) continue;
    const d = (plan.doneAt[i] - plan.doneAt[i - 1]) / 60000;
    if (d >= model * 0.5 && d <= model * 2) diffs.push(d);
  }
  return diffs.length ? median(diffs) : null;
}

export function timeLeft(plan, now = Date.now()) {
  const elapsed = plan.startedAt ? (now - plan.startedAt) / 60000 : 0;
  return {
    elapsed,
    min: Math.max(0, Math.round(plan.cfg.minMinutes - elapsed)),
    max: Math.max(0, Math.round(plan.cfg.maxMinutes - elapsed)),
  };
}

// One line for the signed-in member: where they are right now.
export function meText(plan, me) {
  if (!me) return '';
  const names = new Map(plan.players.map((p) => [p.id, p.name]));
  const n = (id) => names.get(id) ?? '?';
  const cur = currentRoundIndex(plan.rounds);
  const find = (from) => {
    for (let i = from; i < plan.rounds.length; i++) {
      for (const m of plan.rounds[i].matches) {
        const mine = m.a.includes(me) ? m.a : m.b.includes(me) ? m.b : null;
        if (mine) return { i, partner: mine.find((id) => id !== me), opp: mine === m.a ? m.b : m.a };
      }
    }
    return null;
  };
  if (cur >= plan.rounds.length) return '';
  const next = find(cur);
  if (!next) return 'You have no more matches in this plan.';
  const who = `with ${n(next.partner)} against ${n(next.opp[0])} and ${n(next.opp[1])}`;
  if (next.i === cur) return `You are on now, ${who}.`;
  return `You sit out this round. Back in round ${next.i + 1}, ${who}.`;
}

export function progressText(plan) {
  const cur = currentRoundIndex(plan.rounds);
  const total = plan.rounds.length;
  if (!total) return 'No rounds planned';
  return cur >= total ? `All ${total} rounds done` : `Round ${cur + 1} of ${total}`;
}

function tabs(active) {
  const item = (id, label) => `<button role="tab" aria-selected="${id === active}" class="${id === active ? 'on' : ''}" data-action="tab" data-tab="${id}">${label}</button>`;
  return `<nav class="tabs" role="tablist">${item('rounds', 'Rounds')}${item('table', 'Table')}${item('adjust', 'Adjust')}${item('info', 'Info')}</nav>`;
}

export function tableView(plan, format, withCheck = true, me = null) {
  const lb = leaderboard(plan.players, plan.rounds);
  const any = lb.rows.some((r) => r.played > 0);
  if (!any) return '<section class="card"><p class="empty">No scores yet. Enter the first result in the Rounds tab.</p></section>';
  const check = !withCheck || plan.cfg.rated === false ? '' : formCard(plan);
  const unit = format.kind === 'americano' ? 'Pts' : 'Games';
  const rows = lb.rows.map((r) => `<tr class="${r.active ? '' : 'left'}${r.id === me ? ' me' : ''}">
      <td>${r.rank ?? '-'}</td>
      <th scope="row">${esc(r.name)}${r.active ? '' : ' <small>left</small>'}</th>
      <td>${r.played}</td>
      <td>${r.wins}</td>
      <td class="strong">${r.pts}</td>
      <td>${r.diff > 0 ? '+' : ''}${r.diff}</td>
      ${lb.byAverage ? `<td class="strong">${r.played ? r.avg.toFixed(1) : '-'}</td>` : ''}
    </tr>`).join('');
  return `<section class="card">
    <div class="tablewrap"><table class="data board">
      <thead><tr><th scope="col">#</th><th scope="col">Player</th><th scope="col">Played</th><th scope="col">Won</th>
      <th scope="col">${unit}</th><th scope="col">+/-</th>${lb.byAverage ? '<th scope="col">Avg</th>' : ''}</tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <p class="hint">${lb.byAverage
      ? `Players have played different numbers of ${matchWord(format, 2)} so far, so the ranking uses the average per ${matchWord(format, 1)}.`
      : `Ranked on total ${unit === 'Pts' ? 'points' : 'games won'}, then on the difference.`}</p>
  </section>${check}`;
}

function adjustView(plan, format, adjust) {
  const rated = plan.cfg.rated !== false;
  const open = firstOpenRound(plan.rounds);
  const measured = measuredRoundMinutes(plan);
  const model = roundMinutes(format, plan.cfg.pace);
  const hasOpen = open < plan.rounds.length;
  const playerRows = plan.players.map((p) => {
    const out = adjust.inactive.has(p.id);
    return `<div class="arow${out ? ' out' : ''}">
      <span>${esc(p.name)}${rated ? ` <small>${fmtRating(p.rating)}</small>` : ''}</span>
      <button class="ghost small" data-action="toggle-active" data-pid="${esc(p.id)}" aria-pressed="${!out}">${out ? 'Left' : 'Playing'}</button>
    </div>`;
  }).join('');
  const added = adjust.added.map((p, i) => `<div class="arow new">
      <span>${esc(p.name)}${rated ? ` <small>${p.guessed ? 'no rating' : fmtRating(p.rating)}</small>` : ''} <em>joining</em></span>
      <button class="ghost small" data-action="remove-added" data-index="${i}">Undo</button>
    </div>`).join('');

  return `
  <section class="card">
    <h3>Time left</h3>
    <div class="grid2">
      <label class="field">At least (min)
        <input type="text" inputmode="numeric" pattern="[0-9]*" maxlength="3" data-adjust="leftMin" value="${adjust.leftMin}">
      </label>
      <label class="field">At most (min)
        <input type="text" inputmode="numeric" pattern="[0-9]*" maxlength="3" data-adjust="leftMax" value="${adjust.leftMax}">
      </label>
    </div>
    <p class="hint">${measured
      ? `Your rounds are taking about ${Math.round(measured)} min (planned: ${Math.round(model)}). The re-plan uses your real pace.`
      : `Rounds are planned at ~${Math.round(model)} min. After two finished rounds the app uses your real pace.`}</p>
  </section>

  <section class="card">
    <h3>Players</h3>
    ${playerRows}${added}
    <div class="addrow${rated ? '' : ' norate'}">
      <input type="text" data-adjust="lateName" value="${esc(adjust.lateName)}" placeholder="Late arrival" maxlength="24" autocomplete="off" autocapitalize="words" aria-label="Late arrival name">
      ${rated ? `<input type="text" data-adjust="lateRating" value="${esc(adjust.lateRating)}" placeholder="3.5" inputmode="decimal" maxlength="4" autocomplete="off" aria-label="Late arrival rating">` : ''}
      <button class="ghost" data-action="add-late">Add</button>
    </div>
    <p class="hint">Mark who has left or add who has arrived, then re-plan. A late arrival is eased in: they do not have to play every round to catch up.</p>
  </section>

  <section class="card">
    <h3>Re-plan the remaining rounds</h3>
    <p class="hint">${open ? `${plural(open, 'round', 'rounds')} with scores ${open === 1 ? 'stays' : 'stay'} as played.` : 'No scores entered yet, so everything is re-planned.'} Partner history and match counts carry over.</p>
    ${hasOpen ? `<label class="check">
      <input type="checkbox" data-adjust="keepCurrent"${adjust.keepCurrent ? ' checked' : ''}>
      <span>Round ${open + 1} is being played right now. Keep it and re-plan from round ${open + 2}.</span>
    </label>` : ''}
    ${adjust.message ? `<p class="notice ${adjust.error ? 'bad' : ''}" role="status">${esc(adjust.message)}</p>` : ''}
    <button class="primary wide" data-action="replan">Re-plan now</button>
  </section>

  <section class="card">
    <h3>Finished?</h3>
    <p class="hint">Ending saves the results to History and the players to your saved list.</p>
    <button class="ghost wide danger" data-action="new-session">End session</button>
  </section>`;
}

function infoView(plan, format, view) {
  const rated = plan.cfg.rated !== false;
  const active = plan.players.filter((p) => p.active !== false);
  return `
  ${rated ? '' : rotationCard(active, plan.rounds, plan.rounds.filter((r) => !r.bonus).length).html}
  <section class="card">
    <h3>How to play</h3>
    <ul>${view.ex.rules.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
  </section>
  <section class="card">
    <h3>Why this format</h3>
    <ul class="reasons">${view.ex.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
  </section>
  <details class="card">
    <summary>Fairness check</summary>
    ${fairnessTable(active, plan.rounds, rated)}
  </details>
  <section class="card">
    <h3>Share</h3>
    <div class="grid2">
      <button class="ghost" data-action="share-text">Share as text</button>
      <button class="ghost" data-action="share-link">Copy link</button>
    </div>
    <p class="hint">The text is ready for WhatsApp. The link opens this exact session, scores included, on another phone.</p>
  </section>
  ${view.cloud?.shared ? `<section class="card">
    <h3>Live for ${esc(view.cloud.groupName)}</h3>
    <p class="hint">Every member of the group sees this session and can enter scores. The watch link lets anyone follow along without an account; they cannot change anything.</p>
    <button class="primary wide" data-action="copy-watch">Copy watch link</button>
  </section>` : view.cloud?.canShare ? `<section class="card">
    <h3>Only on this phone</h3>
    <p class="hint">This session is not shared with ${esc(view.cloud.groupName)} yet.</p>
    <button class="primary wide" data-action="go-live">Share it live with the group</button>
  </section>` : ''}`;
}

export function playView(state, view, adjust) {
  const { plan } = state;
  const format = FORMATS[plan.formatId];
  const tab = plan.tab || 'rounds';
  const active = plan.players.filter((p) => p.active !== false);
  const sitOut = plan.rounds.some((r) => r.sit.length > 0);
  const multiCourt = plan.rounds.some((r) => r.matches.length > 1);
  const total = plan.rounds.length;
  const done = plan.rounds.filter(roundDone).length;

  let body = '';
  if (tab === 'rounds') {
    const rated = plan.cfg.rated !== false;
    const rotationAt = rated ? undefined : rotationCard(active, plan.rounds).completeAt;
    body = `<div class="banner" id="formBanner">${formBanner(plan)}</div>`;
    body += total
      ? roundsView(plan.rounds, { editable: true, showRatings: false, showFairStops: sitOut, format, players: plan.players, multiCourt, rotationAt, me: view.me })
      : '<section class="card"><p class="empty">No rounds left. Use Adjust to plan more.</p></section>';
    if (total) {
      body += `<p class="hint pad">${format.kind === 'americano'
        ? `Type one pair's points and the other fills in to ${format.target}.`
        : `Enter games won by each pair. First to ${format.target} wins.`}</p>`;
    }
  }
  if (tab === 'table') body = tableView(plan, format, true, view.me);
  if (tab === 'adjust') body = adjustView(plan, format, adjust);
  if (tab === 'info') body = infoView(plan, format, view);

  return `
  <header class="top slim play">
    <div>
      <h1>${esc(shortLabel(format))}</h1>
      <p id="progress">${esc(progressText(plan))}</p>
    </div>
    <span class="pillcol">
      <span class="pill">${plural(active.length, 'player', 'players')}</span>
      ${view.cloud?.shared ? `<span class="pill sync" id="sync">${esc(view.cloud.status)}</span>` : ''}
    </span>
  </header>
  <div class="meter" aria-hidden="true"><i id="meter" style="width:${total ? (done / total) * 100 : 0}%"></i></div>
  ${view.me ? `<p class="meline" id="meline">${esc(meText(plan, view.me))}</p>` : ''}
  ${tabs(tab)}
  <div class="tabbody">${body}</div>`;
}
