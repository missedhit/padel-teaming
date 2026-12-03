import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeGroup } from '../js/engine/analyze.js';
import { FORMATS, roundMinutes } from '../js/engine/timing.js';
import { recommend, explain } from '../js/engine/recommend.js';
import { buildSchedule, replan, lateOffset, firstOpenRound } from '../js/engine/replan.js';
import { computeReport, validateSchedule } from '../js/engine/fairness.js';
import { validateScore, leaderboard } from '../js/engine/scoring.js';
import { mk, cfg, partnerCounts } from './helpers.js';

const CLOSE = [3.5, 3.5, 3.25, 3.75, 3.0, 3.5, 3.25, 3.5];
const pick = (players, c) => {
  const rec = recommend(players, c);
  return { rec, top: rec.candidates[0], ex: explain(rec, rec.chosenId, c, players) };
};
const plan = (players, c, seed = 3) => {
  const { top } = pick(players, c);
  const rounds = buildSchedule({
    players, courts: c.courts, kind: top.format.kind,
    coreRounds: top.coreRounds, bonusRounds: top.bonusRounds, seed,
  });
  return { top, rounds };
};

test('fair cycle length', () => {
  const L = (n, courts) => analyzeGroup(mk(CLOSE.concat(CLOSE).slice(0, n)), courts).cycleLen;
  assert.equal(L(4, 1), 1);
  assert.equal(L(5, 1), 5);
  assert.equal(L(6, 1), 3);
  assert.equal(L(7, 1), 7);
  assert.equal(L(8, 1), 2);
  assert.equal(L(8, 2), 1);
  assert.equal(L(10, 2), 5);
  assert.equal(L(9, 2), 9);
});

test('usable courts never exceed what the players can fill', () => {
  const g = analyzeGroup(mk(CLOSE.slice(0, 6)), 3);
  assert.equal(g.usableCourts, 1);
  assert.equal(g.sitOut, 2);
});

test('rating level: close, mixed, wide, outlier, clusters', () => {
  assert.equal(analyzeGroup(mk([3.5, 3.5, 3.25, 3.75]), 1).level, 'close');
  assert.equal(analyzeGroup(mk([3, 3.5, 4, 4.5]), 1).level, 'mixed');
  assert.equal(analyzeGroup(mk([2, 3, 4, 5]), 1).level, 'wide');
  const out = analyzeGroup(mk([3, 3.25, 3.5, 3.25, 5]), 1);
  assert.equal(out.level, 'wide');
  assert.deepEqual(out.outliers.map((o) => [o.id, o.dir]), [['p5', 'high']]);
  const cl = analyzeGroup(mk([5, 5.25, 4.75, 2.5, 2.25, 2.75]), 1);
  assert.equal(cl.level, 'wide');
  assert.deepEqual([cl.clusters.low, cl.clusters.high], [3, 3]);
});

test('timing model matches the published table', () => {
  assert.equal(roundMinutes(FORMATS.am16), 11);
  assert.equal(roundMinutes(FORMATS.am24), 16);
  assert.equal(roundMinutes(FORMATS.am32), 21);
  assert.equal(roundMinutes(FORMATS.race4), 25);
  assert.equal(roundMinutes(FORMATS.race6), 40);
  assert.ok(roundMinutes(FORMATS.am24, 'slow') > roundMinutes(FORMATS.am24, 'fast'));
});

test('fewer than 4 players is rejected', () => {
  const rec = recommend(mk([3, 3, 3]), cfg(120, 150));
  assert.equal(rec.ok, false);
  assert.match(rec.error, /at least 4/);
});

test('4 close players with 2.5 hours: three sets, race to 6', () => {
  const { top } = pick(mk(CLOSE.slice(0, 4)), cfg(150, 150));
  assert.equal(top.format.id, 'race6');
  assert.equal(top.coreRounds, 3);
});

test('4 close players with 90 minutes: race to 4', () => {
  const { top } = pick(mk(CLOSE.slice(0, 4)), cfg(90, 90));
  assert.equal(top.format.id, 'race4');
  assert.equal(top.coreRounds, 3);
});

test('4 players with a wide gap: americano, not sets', () => {
  const { top } = pick(mk([5, 3.5, 3, 2]), cfg(120, 150));
  assert.equal(top.format.kind, 'americano');
});

test('6 players, 2 to 2.5 hours: americano in blocks of 3 with equal play', () => {
  for (const ratings of [CLOSE.slice(0, 6), [5.5, 3.5, 3.25, 4, 2, 3]]) {
    const players = mk(ratings);
    const c = cfg(120, 150);
    const { top, ex } = pick(players, c);
    assert.equal(top.format.kind, 'americano');
    assert.ok([16, 24].includes(top.format.target));
    assert.equal(top.coreRounds % 3, 0);
    assert.equal(top.bonusRounds % 3, 0);
    assert.ok(top.equal);
    assert.ok(top.coreMinutes <= 120);
    assert.ok(top.totalMinutes <= 150);
    assert.ok(ex.reasons.some((r) => /Why not race/.test(r)));
  }
});

test('sets never win when people are sitting out on one court', () => {
  for (const n of [5, 6, 7]) {
    const { top } = pick(mk(CLOSE.slice(0, n)), cfg(120, 150));
    assert.equal(top.format.kind, 'americano', `${n} players`);
  }
});

test('8 players on 2 courts: 7 rounds so everyone partners everyone once', () => {
  const players = mk(CLOSE);
  const c = cfg(120, 120, 2);
  const { top } = pick(players, c);
  assert.equal(top.format.id, 'am24');
  assert.equal(top.coreRounds, 7);
  const rounds = buildSchedule({ players, courts: 2, kind: 'americano', coreRounds: 7, bonusRounds: 0, seed: 5 });
  assert.deepEqual([...new Set(partnerCounts(players, rounds))], [1]);
});

test('5 players, one full cycle: every partnership exactly once', () => {
  const players = mk(CLOSE.slice(0, 5));
  const rounds = buildSchedule({ players, courts: 1, kind: 'americano', coreRounds: 5, bonusRounds: 0, seed: 2 });
  assert.deepEqual([...new Set(partnerCounts(players, rounds))], [1]);
});

test('too little time for equal play is flagged, and nobody is more than one match apart', () => {
  const players = mk(CLOSE.slice(0, 7));
  const c = cfg(45, 45);
  const { top, ex } = pick(players, c);
  assert.equal(top.equal, false);
  assert.ok(ex.warnings.some((w) => /not enough time for equal play/.test(w)));
  const { rounds } = plan(players, c);
  const rep = computeReport(players, rounds);
  assert.ok(rep.maxMatches - rep.minMatches <= 1);
});

test('warnings: unused courts, crowded court, missing rating', () => {
  const players = mk(CLOSE);
  players[2].guessed = true;
  const c = cfg(120, 150, 1);
  const { ex } = pick(players, c);
  assert.ok(ex.warnings.some((w) => /One more court/.test(w)));
  assert.ok(ex.warnings.some((w) => /No rating given for P3/.test(w)));
  const six = mk(CLOSE.slice(0, 6));
  const c3 = cfg(120, 150, 3);
  assert.ok(pick(six, c3).ex.warnings.some((w) => /Only 1 court can be filled/.test(w)));
});

test('schedule is valid, equal at fair stops, and reproducible from its seed', () => {
  const players = mk(CLOSE.slice(0, 6));
  const c = cfg(120, 150);
  const { top, rounds } = plan(players, c, 11);
  assert.deepEqual(validateSchedule(players, rounds, 1), []);
  assert.equal(rounds.length, top.coreRounds + top.bonusRounds);
  rounds.forEach((r, i) => assert.equal(r.fairStop, (i + 1) % 3 === 0));
  assert.equal(rounds.filter((r) => r.bonus).length, top.bonusRounds);
  const again = plan(players, c, 11).rounds;
  assert.deepEqual(again, rounds);
  const other = plan(players, c, 12).rounds;
  assert.notDeepEqual(other, rounds);
});

test('a strong player is not always on the stronger pair', () => {
  const players = mk([5.5, 3.5, 3.25, 4, 2, 3]);
  const { rounds } = plan(players, cfg(120, 150));
  const rep = computeReport(players, rounds);
  // Unbalanced by construction (one 5.5 in the group), but capped.
  assert.ok(rep.avgImbalance < 1.5, `avg imbalance ${rep.avgImbalance}`);
  for (const row of rep.rows) assert.ok(row.distinctPartners >= 3, `${row.name} partners`);
});

test('score validation', () => {
  const am = FORMATS.am24;
  assert.equal(validateScore(am, 14, 10).ok, true);
  assert.equal(validateScore(am, 14, 10).partial, false);
  assert.equal(validateScore(am, 12, 12).ok, true);
  assert.equal(validateScore(am, 14, 11).ok, false);
  assert.equal(validateScore(am, 10, 8).partial, true);
  assert.equal(validateScore(am, 0, 0).ok, false);
  assert.equal(validateScore(am, 1.5, 3).ok, false);
  const r4 = FORMATS.race4;
  assert.equal(validateScore(r4, 4, 3).ok, true);
  assert.equal(validateScore(r4, 4, 4).ok, false);
  assert.equal(validateScore(r4, 5, 3).ok, false);
  assert.equal(validateScore(r4, 3, 2).partial, true);
  assert.equal(validateScore(FORMATS.race6, 6, 5).ok, true);
});

test('leaderboard ranks on totals, or on averages when match counts differ', () => {
  const players = mk([3, 3, 3, 3, 3]);
  const rounds = [
    { matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'], score: [14, 10] }], sit: ['p5'] },
    { matches: [{ a: ['p1', 'p5'], b: ['p2', 'p3'], score: [16, 8] }], sit: ['p4'] },
    { matches: [{ a: ['p4', 'p5'], b: ['p1', 'p3'], score: null }], sit: ['p2'] },
  ];
  const lb = leaderboard(players, rounds);
  assert.equal(lb.byAverage, true);
  assert.equal(lb.rows[0].id, 'p5'); // 16 from one match beats p1's 30 from two (avg 15)
  assert.equal(lb.rows[1].id, 'p1');
  const p1 = lb.rows.find((r) => r.id === 'p1');
  assert.deepEqual([p1.played, p1.pts, p1.against, p1.wins], [2, 30, 18, 2]);

  const even = leaderboard(mk([3, 3, 3, 3]), [rounds[0]]);
  assert.equal(even.byAverage, false);
  assert.deepEqual(even.rows.map((r) => r.rank), [1, 1, 3, 3]);
});

test('re-plan after a player leaves keeps history and rebalances the rest', () => {
  const players = mk(CLOSE.slice(0, 6)).map((p) => ({ ...p, active: true }));
  const { rounds } = plan(players, cfg(120, 150));
  rounds[0].matches[0].score = [14, 10];
  rounds[1].matches[0].score = [12, 12];
  assert.equal(firstOpenRound(rounds), 2);
  players[5].active = false;
  const res = replan({ players, rounds, courts: 1, kind: 'americano', coreFit: 5, totalFit: 7, seed: 9 });
  assert.equal(res.ok, true);
  assert.deepEqual(res.rounds.slice(0, 2), rounds.slice(0, 2));
  const fresh = res.rounds.slice(2);
  assert.ok(fresh.length >= 5);
  const active = players.filter((p) => p.active);
  assert.deepEqual(validateSchedule(active, fresh, 1), []);
  for (const r of fresh) assert.ok(![...r.sit, ...r.matches.flatMap((m) => [...m.a, ...m.b])].includes('p6'));
  // By the end the five remaining players are level again or one apart.
  const rep = computeReport(active, res.rounds);
  assert.ok(rep.maxMatches - rep.minMatches <= 1);
});

test('a late arrival is eased in instead of playing every round', () => {
  const players = mk(CLOSE.slice(0, 5)).map((p) => ({ ...p, active: true }));
  const { rounds } = plan(players, cfg(120, 150));
  for (let i = 0; i < 5; i++) rounds[i].matches[0].score = [16, 16];
  const offset = lateOffset(players, rounds.slice(0, 5));
  assert.equal(offset, 3); // everyone has played 4
  players.push({ id: 'p6', name: 'Late', rating: 3.5, active: true, offset });
  const res = replan({ players, rounds, courts: 1, kind: 'americano', coreFit: 6, totalFit: 6, seed: 4 });
  const fresh = res.rounds.slice(5);
  assert.equal(fresh.length, 6);
  assert.ok(!fresh[0].sit.includes('p6'), 'newcomer plays straight away');
  const sits = fresh.filter((r) => r.sit.includes('p6')).length;
  assert.ok(sits >= 1 && sits <= 2, `newcomer sits ${sits} of 6`);
});

test('re-plan refuses when fewer than 4 players remain', () => {
  const players = mk(CLOSE.slice(0, 4)).map((p, i) => ({ ...p, active: i !== 0 }));
  const res = replan({ players, rounds: [], courts: 1, kind: 'americano', coreFit: 3, totalFit: 3, seed: 1 });
  assert.equal(res.ok, false);
});
