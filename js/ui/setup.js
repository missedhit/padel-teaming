// Setup screen: time, courts, players.
import { median } from '../engine/analyze.js';
import { keyOf } from '../engine/history.js';
import { esc, fmtDuration, fmtRating } from './util.js';

export const MAX_PLAYERS = 16;
export const MAX_COURTS = 4;

function timeOptions(selected) {
  const out = [];
  for (let m = 30; m <= 300; m += 15) {
    out.push(`<option value="${m}"${m === selected ? ' selected' : ''}>${fmtDuration(m)}</option>`);
  }
  return out.join('');
}

function option(value, label, selected) {
  return `<option value="${value}"${value === selected ? ' selected' : ''}>${label}</option>`;
}

function rosterView(s, lib, editing, rated, cloud = {}) {
  if (!lib.roster.length) return '<p class="hint">Players you enter are saved here for next time, so setup becomes a few taps.</p>';
  const here = new Set(s.players.map((p) => keyOf(p.name)).filter(Boolean));
  const chips = [...lib.roster]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((r) => {
      const on = here.has(r.key);
      const rating = !rated ? '' : r.rating === null || r.rating === undefined ? '?' : fmtRating(r.rating);
      const mine = !!r.userId && r.userId === cloud.userId;
      // Linked to another member: only they or the group owner change this player.
      const locked = !!r.userId && !mine && !cloud.owner;
      const mark = mine ? ' <em>you</em>' : r.userId ? ' <em>linked</em>' : '';
      if (editing) {
        return `<div class="arow">
          <span>${esc(r.name)}${rating ? ` <small>${rating}</small>` : ''}${mark}</span>
          ${locked ? '<small class="mail">only they or the owner can edit</small>' : `<span class="btns">
            <button class="ghost small" data-action="roster-rename" data-key="${esc(r.key)}">Rename</button>
            <button class="ghost small danger" data-action="roster-remove" data-key="${esc(r.key)}" aria-label="Forget ${esc(r.name)}">Forget</button>
          </span>`}
        </div>`;
      }
      return `<button class="chip${on ? ' on' : ''}" data-action="roster-toggle" data-key="${esc(r.key)}" aria-pressed="${on}">${esc(r.name)}${rating ? ` <small>${rating}</small>` : ''}${mark}</button>`;
    }).join('');
  return `<div class="split">
      <span class="label">${editing ? 'Rename keeps a player\'s history in one place' : "Who's here today?"}</span>
      <button class="link tight" data-action="roster-edit">${editing ? 'Done' : 'Edit'}</button>
    </div>
    <div class="${editing ? 'rosteredit' : 'chips'}">${chips}</div>`;
}

export function setupView(state, errors = [], lib = { roster: [], history: [] }, rosterEditing = false, cloud = {}) {
  const s = state.setup;
  const rated = s.rated !== false;
  const named = s.players.filter((p) => p.name.trim() !== '' || (rated && String(p.rating).trim() !== '')).length;
  const rows = s.players.map((p, i) => `
    <div class="prow" data-pid="${esc(p.id)}">
      <span class="pnum">${i + 1}</span>
      <input class="pname" type="text" data-field="name" value="${esc(p.name)}" placeholder="Name"
        autocomplete="off" autocapitalize="words" enterkeyhint="next" maxlength="24" aria-label="Player ${i + 1} name">
      ${rated ? `<input class="prating" type="text" data-field="rating" value="${esc(p.rating)}" placeholder="3.5"
        inputmode="decimal" autocomplete="off" enterkeyhint="next" maxlength="4" aria-label="Player ${i + 1} rating">` : ''}
      <button class="icon" data-action="remove-player" aria-label="Remove player ${i + 1}"${s.players.length <= 1 ? ' disabled' : ''}>&times;</button>
    </div>`).join('');

  return `
  <header class="top">
    <div class="split">
      <h1>Padel Planner</h1>
      <span class="toplinks">
        ${lib.history.length ? '<button class="link tight" data-action="open-history">History</button>' : ''}
        <button class="link tight" data-action="open-account">${cloud.label ? esc(cloud.label) : 'Sign in'}</button>
      </span>
    </div>
    <p>Tell it who is playing and for how long. It picks the format and the pairings.</p>
  </header>

  ${cloud.live ? `<section class="banner">
    <p><b>${esc(cloud.groupName)}</b> has a session in progress.</p>
    <button class="primary" data-action="open-live">Open it</button>
  </section>` : ''}

  <section class="card">
    <h2>How long do you have?</h2>
    <div class="grid2">
      <label class="field">At least
        <select data-setup="minMinutes">${timeOptions(s.minMinutes)}</select>
      </label>
      <label class="field">At most
        <select data-setup="maxMinutes">${timeOptions(s.maxMinutes)}</select>
      </label>
    </div>
    <p class="hint">The core plan fits the shorter time. Bonus rounds fill the rest.</p>
  </section>

  <section class="card">
    <div class="split">
      <h2>Courts</h2>
      <div class="stepper">
        <button data-action="courts" data-delta="-1" aria-label="Fewer courts"${s.courts <= 1 ? ' disabled' : ''}>&minus;</button>
        <output>${s.courts}</output>
        <button data-action="courts" data-delta="1" aria-label="More courts"${s.courts >= MAX_COURTS ? ' disabled' : ''}>+</button>
      </div>
    </div>
  </section>

  <section class="card">
    <h2>Pairings</h2>
    <div class="seg" role="group" aria-label="Use ratings">
      <button data-action="rated" data-value="1" aria-pressed="${rated}" class="${rated ? 'on' : ''}">With ratings</button>
      <button data-action="rated" data-value="0" aria-pressed="${!rated}" class="${rated ? '' : 'on'}">Without ratings</button>
    </div>
    <p class="hint">${rated
      ? 'Pairs are balanced by level, so matches stay close even when the group is mixed.'
      : 'Classic rotation: everyone partners everyone at least once. Levels are ignored.'}</p>
  </section>

  <section class="card${rated ? '' : ' norate'}">
    <div class="split">
      <h2>Players</h2>
      <span class="pill" id="pcount">${named}</span>
    </div>
    ${rosterView(s, lib, rosterEditing, rated, cloud)}
    <div class="phead"><span></span><span>Name</span>${rated ? '<span>Rating</span>' : ''}<span></span></div>
    <div id="players">${rows}</div>
    <button class="ghost wide" data-action="add-player"${s.players.length >= MAX_PLAYERS ? ' disabled' : ''}>+ Add player</button>
    ${rated ? '<p class="hint">Rating is the Playtomic level, 0 to 7 (for example 2.5 or 3.75). Leave it blank if you do not know it.</p>' : ''}
  </section>

  <details class="card">
    <summary>Advanced</summary>
    <div class="grid2">
      <label class="field">Pace of play
        <select data-setup="pace">
          ${option('fast', 'Fast', s.pace)}${option('normal', 'Normal', s.pace)}${option('slow', 'Slow', s.pace)}
        </select>
      </label>
      <label class="field">Warm-up
        <select data-setup="warmup" data-num="1">
          ${[0, 5, 10, 15].map((m) => option(m, m ? `${m} min` : 'None', s.warmup)).join('')}
        </select>
      </label>
    </div>
    <p class="hint">Round lengths are estimates. Once you start, the app measures your real pace.</p>
  </details>

  ${errors.length ? `<div class="card warn" role="alert"><ul>${errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div>` : ''}

  <div class="bar">
    <button class="primary" data-action="build">Build the plan</button>
  </div>`;
}

export function parseRating(text) {
  const t = String(text ?? '').trim().replace(',', '.');
  if (t === '') return { blank: true };
  const value = Number(t);
  if (!Number.isFinite(value) || value < 0 || value > 7) return { error: true };
  return { value };
}

// Turns the raw form rows into clean players, or a list of problems.
export function normalizePlayers(rows, rated = true) {
  const errors = [];
  const used = rows
    .map((row, i) => ({ row, i }))
    .filter(({ row }) => row.name.trim() !== '' || (rated && String(row.rating).trim() !== ''));
  const players = [];
  const seen = new Map();
  for (const { row, i } of used) {
    // Without ratings everyone counts as the same level.
    const rating = rated ? parseRating(row.rating) : { value: 3.5 };
    let name = row.name.trim().replace(/\s+/g, ' ') || `Player ${i + 1}`;
    if (rating.error) errors.push(`${name}: rating must be a number from 0 to 7.`);
    const key = name.toLowerCase();
    const count = (seen.get(key) || 0) + 1;
    seen.set(key, count);
    if (count > 1) name = `${name} (${count})`;
    players.push({ id: row.id, name, rating: rating.value ?? null, guessed: !!rating.blank });
  }
  if (players.length < 4) errors.push(`Padel is doubles: add at least 4 players (you have ${players.length}).`);
  const known = players.filter((p) => p.rating !== null).map((p) => p.rating);
  const fallback = known.length ? median(known) : 3.5;
  for (const p of players) if (p.rating === null) p.rating = fallback;
  return { players, errors };
}
