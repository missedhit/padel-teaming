import test from 'node:test';
import assert from 'node:assert/strict';
import { attemptRotation, buildRotation, rotationReport, rotationRounds, lowerBound } from '../js/engine/rotation.js';
import { ROTATION } from '../js/engine/rotation-table.js';
import { recommend, explain } from '../js/engine/recommend.js';
import { buildSchedule, replan } from '../js/engine/replan.js';
import { analyzeGroup } from '../js/engine/analyze.js';
import { validateSchedule } from '../js/engine/fairness.js';
import { cfg } from './helpers.js';

const flat = (n) => Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, name: `P${i + 1}`, rating: 3.5 }));
const unrated = (mn, mx, courts = 1) => ({ ...cfg(mn, mx, courts), rated: false });

function checkFairness(players, rounds, courts, label) {
  const g = analyzeGroup(players, courts);
  assert.deepEqual(validateSchedule(players, rounds, g.usableCourts), [], label);
  const plays = new Map(players.map((p) => [p.id, 0]));
  let prev = new Set();
  rounds.forEach((round, i) => {
    for (const m of round.matches) for (const id of [...m.a, ...m.b]) plays.set(id, plays.get(id) + 1);
    const v = [...plays.values()];
    assert.ok(Math.max(...v) - Math.min(...v) <= 1, `${label}: play counts within 1 at round ${i + 1}`);
    if ((i + 1) % g.cycleLen === 0) assert.equal(Math.max(...v), Math.min(...v), `${label}: level at round ${i + 1}`);
    if (g.sitOut < g.slots) for (const id of round.sit) assert.ok(!prev.has(id), `${label}: ${id} sits twice in a row at round ${i + 1}`);
    prev = new Set(round.sit);
  });
}

test('every table entry reproduces a full rotation with fair playing time', () => {
  for (const [key, entry] of Object.entries(ROTATION)) {
    const [n, c] = key.split('x').map(Number);
    const players = flat(n);
    const res = attemptRotation({ players, usableCourts: c, count: entry.rounds, seed: entry.seed });
    assert.equal(res.uncovered, 0, `${key}: everyone partners everyone in ${entry.rounds} rounds`);
    assert.ok(entry.rounds >= lowerBound(n, c), key);
    checkFairness(players, res.rounds, c, key);
  }
});

test('the table is at the theoretical minimum except for three large cases', () => {
  const above = Object.entries(ROTATION)
    .filter(([key, e]) => { const [n, c] = key.split('x').map(Number); return e.rounds > lowerBound(n, c); })
    .map(([key]) => key);
  assert.deepEqual(above, ['15x2', '16x1', '16x2']);
  assert.equal(rotationRounds(4, 1), 3);
  assert.equal(rotationRounds(5, 1), 5);
  assert.equal(rotationRounds(6, 1), 8);
  assert.equal(rotationRounds(8, 2), 7);
});

test('perfect sizes: no partnership is repeated inside one rotation', () => {
  for (const [n, c] of [[4, 1], [5, 1], [8, 2], [9, 2], [12, 3], [13, 3], [16, 4]]) {
    const players = flat(n);
    const rounds = buildRotation({ players, usableCourts: c, count: rotationRounds(n, c), seed: 5 });
    const seen = new Set();
    for (const r of rounds) for (const m of r.matches) for (const t of [m.a, m.b]) {
      const key = [...t].sort().join('|');
      assert.ok(!seen.has(key), `${n}x${c}: ${key} repeated`);
      seen.add(key);
    }
  }
});

test('different seeds give different but equally complete schedules', () => {
  const players = flat(6);
  const a = buildRotation({ players, usableCourts: 1, count: 9, seed: 1 });
  const b = buildRotation({ players, usableCourts: 1, count: 9, seed: 2 });
  assert.notDeepEqual(a, b);
  for (const rounds of [a, b]) {
    const rep = rotationReport(players, rounds);
    assert.equal(rep.covered, 15);
    assert.ok(rep.completeAt <= 8);
    checkFairness(players, rounds, 1, '6 players');
  }
  assert.deepEqual(buildRotation({ players, usableCourts: 1, count: 9, seed: 1 }), a);
});

test('6 players, 2 to 2.5 hours, no ratings: full rotation inside the core plan', () => {
  const players = flat(6);
  const c = unrated(120, 150);
  const rec = recommend(players, c);
  const top = rec.candidates[0];
  assert.equal(top.format.kind, 'americano');
  assert.ok(top.fullInCore, `${top.format.id} core ${top.coreRounds}`);
  assert.equal(top.coreRounds % 3, 0);
  const rounds = buildSchedule({ players, courts: 1, kind: 'americano', coreRounds: top.coreRounds, bonusRounds: top.bonusRounds, seed: 3, rated: false });
  const rep = rotationReport(players, rounds.slice(0, top.coreRounds));
  assert.equal(rep.covered, rep.total);
  const ex = explain(rec, rec.chosenId, c, players);
  assert.ok(ex.reasons[0].includes('Ratings are off'));
  assert.ok(ex.reasons.some((r) => /complete after round 8/.test(r)));
  assert.ok(!ex.warnings.some((w) => /rating/i.test(w)));
});

test('4 players, no ratings: three rounds is one rotation, sets are allowed', () => {
  const players = flat(4);
  const rec = recommend(players, unrated(90, 90));
  const top = rec.candidates[0];
  assert.ok(top.fullInCore);
  assert.ok(top.coreRounds >= 3);
  assert.equal(top.format.kind, 'race');
});

test('too little time for a full rotation: says so and covers as much as possible', () => {
  const players = flat(8);
  const c = unrated(60, 60);
  const rec = recommend(players, c);
  const top = rec.candidates[0];
  assert.equal(top.fullWithBonus, false);
  const ex = explain(rec, rec.chosenId, c, players);
  assert.ok(ex.reasons.some((r) => /some pairs never partner/.test(r)));
  assert.ok(ex.warnings.some((w) => /A full rotation needs 14 rounds/.test(w)));
  const rounds = buildSchedule({ players, courts: 1, kind: 'americano', coreRounds: top.coreRounds, bonusRounds: top.bonusRounds, seed: 3, rated: false });
  const rep = rotationReport(players, rounds);
  assert.equal(rep.covered, rounds.length * 2, 'no partnership wasted on a repeat');
  assert.equal(rep.missing.length, rep.total - rep.covered);
  checkFairness(players, rounds, 1, '8 on one court');
});

test('unrated schedules are fair for every size, court count and round count', () => {
  for (let n = 4; n <= 16; n++) {
    for (let c = 1; c <= Math.min(4, Math.floor(n / 4)); c++) {
      for (const count of [3, 7, 12]) {
        const players = flat(n);
        const rounds = buildRotation({ players, usableCourts: c, count, seed: n + c });
        assert.equal(rounds.length, count);
        checkFairness(players, rounds, c, `${n}x${c} ${count} rounds`);
        const rep = rotationReport(players, rounds);
        if (count >= rotationRounds(n, c)) assert.equal(rep.covered, rep.total, `${n}x${c}: full in ${count}`);
      }
    }
  }
});

test('re-plan without ratings keeps chasing partners who have not played together', () => {
  const players = flat(6).map((p) => ({ ...p, active: true }));
  const rounds = buildSchedule({ players, courts: 1, kind: 'americano', coreRounds: 9, bonusRounds: 0, seed: 4, rated: false });
  for (let i = 0; i < 3; i++) rounds[i].matches[0].score = [8, 8];
  players[5].active = false;
  const res = replan({ players, rounds, courts: 1, kind: 'americano', coreFit: 5, totalFit: 5, seed: 6, rated: false });
  assert.equal(res.ok, true);
  const active = players.filter((p) => p.active);
  const rep = rotationReport(active, res.rounds);
  assert.equal(rep.covered, rep.total, 'the five who remain all partner each other');
  assert.deepEqual(res.rounds.slice(0, 3), rounds.slice(0, 3));
});
