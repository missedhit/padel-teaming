import test from 'node:test';
import assert from 'node:assert/strict';
import { fitRatings, expectedShare, matchesOf } from '../js/engine/ratings.js';
import { sessionRecord, aggregate, headToHead, historyMatches, keyOf } from '../js/engine/history.js';
import { buildSchedule } from '../js/engine/replan.js';
import { mk } from './helpers.js';

// Plays a schedule with scores that follow the model exactly, from the true ratings.
function simulate(players, truth, rounds, target = 24, kind = 'americano') {
  const real = new Map(players.map((p, i) => [p.id, truth[i]]));
  for (const round of rounds) {
    for (const m of round.matches) {
      const diff = real.get(m.a[0]) + real.get(m.a[1]) - real.get(m.b[0]) - real.get(m.b[1]);
      const a = Math.round(expectedShare(diff, kind) * target);
      m.score = [a, target - a];
    }
  }
  return rounds;
}

test('expected share: even pairs split the points, a stronger pair wins more', () => {
  assert.equal(expectedShare(0), 0.5);
  assert.ok(Math.abs(expectedShare(1) - 0.6) < 0.01);
  assert.ok(expectedShare(1, 'race') > expectedShare(1, 'americano'));
});

test('no scores: nothing is suggested', () => {
  const players = mk([3.5, 3.5, 3, 4]);
  const fit = fitRatings(players, []);
  for (const p of players) {
    assert.equal(fit.get(p.id).shift, 0);
    assert.equal(fit.get(p.id).significant, false);
  }
});

test('results that match the ratings leave everyone where they are', () => {
  const players = mk([4, 3.5, 3.25, 3.75, 2.5, 3]);
  const rounds = buildSchedule({ players, courts: 1, kind: 'americano', coreRounds: 9, bonusRounds: 0, seed: 3 });
  simulate(players, players.map((p) => p.rating), rounds);
  const fit = fitRatings(players, matchesOf(rounds, 'americano'));
  for (const p of players) assert.equal(fit.get(p.id).significant, false, `${p.name} shift ${fit.get(p.id).shift}`);
});

test('an under-rated player is found and moved up, others barely move', () => {
  const entered = [4, 3.5, 3.25, 3.75, 2.5, 3];
  const truth = [4, 3.5, 3.25, 3.75, 4, 3]; // P5 entered 2.5, plays like 4.0
  const players = mk(entered);
  const rounds = buildSchedule({ players, courts: 1, kind: 'americano', coreRounds: 9, bonusRounds: 0, seed: 3 });
  simulate(players, truth, rounds);
  const fit = fitRatings(players, matchesOf(rounds, 'americano'));
  const p5 = fit.get('p5');
  assert.ok(p5.significant, 'flagged');
  assert.ok(p5.shift >= 0.5 && p5.shift <= 1, `P5 shift ${p5.shift}`);
  assert.equal(players.filter((p) => fit.get(p.id).significant).length, 1, 'only P5 is flagged');
  const others = players.filter((p) => p.id !== 'p5').map((p) => fit.get(p.id).shift);
  assert.ok(Math.max(...others.map(Math.abs)) < p5.shift, 'P5 has the largest correction');
  // Group average is preserved, so the rest drift slightly down, never up.
  assert.ok(others.every((s) => s <= 0), `others ${others}`);
});

test('too few matches: no suggestion yet', () => {
  const players = mk([3, 3, 3, 3]);
  const fit = fitRatings(players, [{ a: ['p1', 'p2'], b: ['p3', 'p4'], score: [24, 0], kind: 'americano' }]);
  assert.equal(fit.get('p1').played, 1);
  assert.equal(fit.get('p1').significant, false);
});

test('one session cannot move anyone more than a full point', () => {
  const players = mk([3, 3, 3, 3]);
  const matches = Array.from({ length: 12 }, () => ({ a: ['p1', 'p2'], b: ['p3', 'p4'], score: [24, 0], kind: 'americano' }));
  const fit = fitRatings(players, matches);
  for (const p of players) assert.ok(Math.abs(fit.get(p.id).delta) <= 1);
});

test('session record, all-time table and head-to-head', () => {
  const players = mk([3.5, 3.5, 3, 4]).map((p, i) => ({ ...p, name: ['Ana', 'Ben', 'Cy', 'Dee'][i], active: true }));
  const plan = {
    formatId: 'am24', startedAt: 1000, players,
    rounds: [
      { matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'], score: [14, 10] }], sit: [] },
      { matches: [{ a: ['p1', 'p3'], b: ['p2', 'p4'], score: [16, 8] }], sit: [] },
      { matches: [{ a: ['p1', 'p4'], b: ['p2', 'p3'], score: null }], sit: [] },
    ],
  };
  const rec = sessionRecord(plan, 5000);
  assert.equal(rec.matches.length, 2);
  assert.equal(rec.standings[0].name, 'Ana');
  assert.deepEqual(rec.matches[0].a, ['ana', 'ben']);
  assert.equal(sessionRecord({ ...plan, rounds: [plan.rounds[2]] }), null);

  const history = [rec, { ...rec, id: 's2', endedAt: 9000 }];
  const table = aggregate(history);
  const ana = table.find((r) => r.key === 'ana');
  assert.deepEqual([ana.sessions, ana.sessionWins, ana.played, ana.wins, ana.pts, ana.against], [2, 2, 4, 4, 60, 36]);
  assert.equal(table[0].key, 'ana');

  const h2h = headToHead(history, 'ana');
  const ben = h2h.find((r) => r.key === 'ben');
  assert.deepEqual([ben.withPlayed, ben.withWins, ben.vsPlayed, ben.vsWins], [2, 2, 2, 2]);
  const dee = h2h.find((r) => r.key === 'dee');
  assert.deepEqual([dee.withPlayed, dee.vsPlayed, dee.vsWins], [0, 4, 4]);

  assert.equal(historyMatches(history).length, 4);
  assert.equal(keyOf('  Ana   Maria '), 'ana maria');
});
