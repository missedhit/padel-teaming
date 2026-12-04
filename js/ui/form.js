// "Rating check": what the scores so far say about each player's entered rating.
import { FORMATS } from '../engine/timing.js';
import { fitRatings, matchesOf } from '../engine/ratings.js';
import { roundDone } from '../engine/scoring.js';
import { esc, fmtRating } from './util.js';

export function liveForm(plan) {
  const kind = FORMATS[plan.formatId].kind;
  const fit = fitRatings(plan.players, matchesOf(plan.rounds, kind));
  const applied = plan.form || {};
  const rows = plan.players
    .filter((p) => p.active !== false)
    .map((p) => ({ ...fit.get(p.id), id: p.id, name: p.name, rating: p.rating, applied: applied[p.id] || 0 }));
  const flagged = rows.filter((r) => r.significant);
  // Worth offering a re-balance only if it would change what the schedule already uses.
  const pending = rows.filter((r) => Math.abs((r.significant ? r.shift : 0) - r.applied) >= 0.25);
  const openRounds = plan.rounds.filter((r) => !roundDone(r)).length;
  return { rows, flagged, pending, openRounds, canRebalance: pending.length > 0 && openRounds > 0 };
}

export function shiftText(shift) {
  return `${shift > 0 ? '+' : ''}${fmtRating(shift)}`;
}

function describe(rows) {
  return rows.map((r) => `${esc(r.name)} plays like ${fmtRating(r.suggested)} (entered ${fmtRating(r.rating)})`).join(', ');
}

// Short prompt shown above the rounds when the remaining schedule could be improved.
export function formBanner(plan) {
  if (plan.cfg.rated === false) return '';
  const form = liveForm(plan);
  if (!form.canRebalance) return '';
  const changed = form.pending.filter((r) => r.significant);
  const text = changed.length
    ? `Results so far suggest ${describe(changed)}.`
    : 'Results no longer support the earlier rating adjustment.';
  return `<p>${text}</p>
    <button class="primary" data-action="rebalance">Re-balance the remaining ${form.openRounds === 1 ? 'round' : `${form.openRounds} rounds`}</button>`;
}

export function formCard(plan) {
  const form = liveForm(plan);
  const enough = form.rows.some((r) => r.played >= 3);
  if (!enough) {
    return `<section class="card"><h3>Rating check</h3>
      <p class="hint">After everyone has played about 3 matches, the app compares the results with the ratings you entered and flags anyone who looks under- or over-rated.</p></section>`;
  }
  const body = form.flagged.length
    ? form.flagged.map((r) => `<div class="formrow">
        <div><b>${esc(r.name)}</b><br><span>entered ${fmtRating(r.rating)}, plays like ${fmtRating(r.suggested)}${r.applied ? ' (in use)' : ''}</span></div>
        <span class="shift ${r.shift > 0 ? 'up' : 'down'}">${shiftText(r.shift)}</span>
      </div>`).join('')
    : '<p class="hint">Results match the ratings you entered. Nothing to adjust.</p>';
  return `<section class="card">
    <h3>Rating check</h3>
    ${body}
    ${form.canRebalance ? `<button class="primary wide" data-action="rebalance">Re-balance the remaining ${form.openRounds === 1 ? 'round' : `${form.openRounds} rounds`}</button>` : ''}
    ${form.flagged.length ? '<button class="ghost wide" data-action="save-form">Save these ratings for next time</button>' : ''}
    <p class="hint">A cautious estimate from scores: only gaps of half a point or more are shown, capped at 1 point per session. One session is thin evidence, so treat it as a hint. It only shows who is off relative to the rest of the group.</p>
  </section>`;
}
