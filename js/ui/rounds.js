// Round cards, shared by the plan preview and the live session.
import { esc, fmtRating } from './util.js';
import { roundDone } from '../engine/scoring.js';

export function currentRoundIndex(rounds) {
  const i = rounds.findIndex((r) => !roundDone(r));
  return i === -1 ? rounds.length : i;
}

// opts: { editable, showRatings, showFairStops, format, players, multiCourt }
export function roundsView(rounds, opts) {
  const byId = new Map(opts.players.map((p) => [p.id, p]));
  const name = (id) => esc(byId.get(id)?.name ?? '?');
  const tag = (id) => `<span${id === opts.me ? ' class="me"' : ''}>${name(id)}</span>`;
  const current = opts.editable || opts.highlight ? currentRoundIndex(rounds) : -1;
  const max = opts.format.target;

  const team = (ids, side) => {
    const sum = ids.reduce((s, id) => s + (byId.get(id)?.rating ?? 0), 0);
    return `<div class="team ${side}">
      ${tag(ids[0])}${tag(ids[1])}
      ${opts.showRatings ? `<small>${fmtRating(sum)}</small>` : ''}
    </div>`;
  };

  return rounds.map((round, i) => {
    const done = roundDone(round);
    const cls = ['round'];
    if (done) cls.push('done');
    if (i === current) cls.push('now');
    if (round.bonus) cls.push('bonus');

    const matches = round.matches.map((m, j) => {
      const [sa, sb] = m.score || ['', ''];
      const middle = opts.editable
        ? `<div class="score">
            <input type="text" inputmode="numeric" pattern="[0-9]*" maxlength="2" value="${sa}" data-score="a"
              aria-label="Round ${i + 1} score for ${name(m.a[0])} and ${name(m.a[1])}" placeholder="-" autocomplete="off" enterkeyhint="next">
            <span>:</span>
            <input type="text" inputmode="numeric" pattern="[0-9]*" maxlength="2" value="${sb}" data-score="b"
              aria-label="Round ${i + 1} score for ${name(m.b[0])} and ${name(m.b[1])}" placeholder="-" autocomplete="off" enterkeyhint="done">
          </div>`
        : `<div class="vs">${m.score ? `${sa} : ${sb}` : 'v'}</div>`;
      return `<div class="match${m.score ? ' scored' : ''}" data-round="${i}" data-match="${j}" data-max="${max}">
        ${opts.multiCourt ? `<div class="court">Court ${j + 1}</div>` : ''}
        <div class="teams">${team(m.a, 'a')}${middle}${team(m.b, 'b')}</div>
        <div class="err" aria-live="polite"></div>
      </div>`;
    }).join('');

    const sit = round.sit.length
      ? `<div class="sit"><span>Sitting out</span> ${round.sit.map((id) => (id === opts.me ? `<b class="me">${name(id)}</b>` : name(id))).join(', ')}</div>`
      : '';
    const rotation = opts.rotationAt === i + 1
      ? '<div class="fairstop rot"><span>Full rotation: everyone has partnered everyone</span></div>'
      : '';
    const fair = round.fairStop && opts.showFairStops
      ? '<div class="fairstop"><span>Fair stopping point: everyone level</span></div>'
      : '';

    return `<article class="${cls.join(' ')}" data-round-card="${i}">
      <header>
        <h3>Round ${i + 1}</h3>
        <span class="badges">
          ${round.bonus ? '<span class="badge bonus">Bonus</span>' : ''}
          <span class="badge state">${done ? 'Done' : i === current ? 'Now' : ''}</span>
        </span>
      </header>
      ${matches}${sit}
    </article>${rotation}${fair}`;
  }).join('');
}
