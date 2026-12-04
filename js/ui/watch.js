// Read-only live view for people who open a watch link. No account needed.
import { FORMATS, shortLabel } from '../engine/timing.js';
import { roundDone } from '../engine/scoring.js';
import { esc, plural } from './util.js';
import { roundsView } from './rounds.js';
import { tableView, progressText } from './play.js';

export function watchView(w) {
  const leave = '<button class="ghost wide" data-action="leave-watch">Open the planner</button>';
  if (!w.doc) {
    const text = w.status === 'missing' ? 'This watch link is not valid any more.'
      : w.status === 'offline' ? 'No connection. This page retries on its own.'
        : 'Loading the session...';
    return `<header class="top"><h1>Padel Planner</h1></header>
      <section class="card"><p class="empty">${text}</p></section>${w.status === 'missing' ? leave : ''}`;
  }
  const plan = w.doc;
  const format = FORMATS[plan.formatId];
  const active = plan.players.filter((p) => p.active !== false);
  const total = plan.rounds.length;
  const done = plan.rounds.filter(roundDone).length;
  const tab = w.tab || 'rounds';
  const item = (id, label) => `<button role="tab" aria-selected="${id === tab}" class="${id === tab ? 'on' : ''}" data-action="watch-tab" data-tab="${id}">${label}</button>`;
  const body = tab === 'table'
    ? tableView(plan, format, false)
    : roundsView(plan.rounds, {
      editable: false, highlight: w.status === 'live', showRatings: false, showFairStops: plan.rounds.some((r) => r.sit.length > 0),
      format, players: plan.players, multiCourt: plan.rounds.some((r) => r.matches.length > 1),
    });
  return `
  <header class="top slim play">
    <div>
      <h1>${esc(shortLabel(format))}</h1>
      <p>${esc(w.groupName)} &middot; ${w.status === 'ended' ? 'Session finished' : esc(progressText(plan))}</p>
    </div>
    <span class="pill ${w.status === 'live' && w.connected ? 'live' : ''}">${w.status === 'ended' ? 'Final' : w.connected ? 'Live' : 'Reconnecting'}</span>
  </header>
  <div class="meter" aria-hidden="true"><i style="width:${total ? (done / total) * 100 : 0}%"></i></div>
  <nav class="tabs two" role="tablist">${item('rounds', 'Rounds')}${item('table', 'Table')}</nav>
  <div class="tabbody">${body}
    <p class="hint pad">You are watching ${plural(active.length, 'player', 'players')}. Scores appear here as they are entered. Only group members can change them.</p>
    ${leave}
  </div>`;
}
