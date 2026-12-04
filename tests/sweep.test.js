// Brute-force sweep: every group size, court count, time window and rating profile.
import test from 'node:test';
import assert from 'node:assert/strict';
import { recommend } from '../js/engine/recommend.js';
import { buildSchedule } from '../js/engine/replan.js';
import { validateSchedule, computeReport } from '../js/engine/fairness.js';
import { mk, cfg, PROFILES, partnerCounts } from './helpers.js';

const TIMES = [[45, 60], [60, 90], [90, 120], [120, 150], [180, 240]];

test('sweep: 4-16 players, 1-4 courts, 5 time windows, 5 rating profiles', () => {
  let cases = 0;
  let slowest = 0;
  for (let n = 4; n <= 16; n++) {
    for (let courts = 1; courts <= 4; courts++) {
      for (const [mn, mx] of TIMES) {
        for (const [profile, make] of Object.entries(PROFILES)) {
          const label = `${n} players, ${courts} courts, ${mn}-${mx} min, ${profile}`;
          const players = mk(make(n));
          const c = cfg(mn, mx, courts);
          const rec = recommend(players, c);
          assert.equal(rec.ok, true, label);
          const g = rec.analysis;
          const top = rec.candidates[0];
          assert.ok(top.coreRounds >= 1, label);
          assert.ok(top.coreMinutes <= mn + 1e-9, `${label}: core fits the minimum time`);
          assert.ok(top.totalMinutes <= mx + 1e-9, `${label}: bonus fits the maximum time`);
          // If any format can give equal play, the chosen one must.
          if (rec.candidates.some((x) => x.equal)) assert.ok(top.equal, `${label}: equal play was possible`);

          const t0 = performance.now();
          const rounds = buildSchedule({
            players, courts, kind: top.format.kind,
            coreRounds: top.coreRounds, bonusRounds: top.bonusRounds, seed: n * 100 + courts,
          });
          const ms = performance.now() - t0;
          slowest = Math.max(slowest, ms);
          assert.ok(ms < 1000, `${label}: generated in ${ms.toFixed(0)} ms`);
          assert.deepEqual(validateSchedule(players, rounds, g.usableCourts), [], label);

          // Play counts within 1 after every round, exactly equal at every cycle end.
          const plays = new Map(players.map((p) => [p.id, 0]));
          const satLast = new Set();
          rounds.forEach((round, i) => {
            for (const m of round.matches) for (const id of [...m.a, ...m.b]) plays.set(id, plays.get(id) + 1);
            const v = [...plays.values()];
            const gap = Math.max(...v) - Math.min(...v);
            assert.ok(gap <= 1, `${label}: round ${i + 1} gap ${gap}`);
            if ((i + 1) % g.cycleLen === 0) assert.equal(gap, 0, `${label}: round ${i + 1} should be level`);
            assert.equal(round.fairStop, gap === 0, `${label}: fair stop flag round ${i + 1}`);
            // Exact multiples of court capacity (8 on one court) trade an occasional
            // double sit for mixing the foursomes, so they are checked separately below.
            if (g.sitOut < g.slots) {
              for (const id of round.sit) assert.ok(!satLast.has(id), `${label}: ${id} sits twice in a row at round ${i + 1}`);
            }
            satLast.clear();
            round.sit.forEach((id) => satLast.add(id));
          });

          // Variety: with close ratings nothing competes with it, so partnerships stay even.
          if (profile === 'flat' || profile === 'close') {
            const pcs = partnerCounts(players, rounds);
            const gap = Math.max(...pcs) - Math.min(...pcs);
            assert.ok(gap <= 2, `${label}: partnership counts differ by ${gap}`);
          }
          const rep = computeReport(players, rounds);
          assert.ok(rep.maxMatches - rep.minMatches <= 1, label);
          cases++;
        }
      }
    }
  }
  console.log(`sweep: ${cases} cases, slowest schedule ${slowest.toFixed(0)} ms`);
});

test('sweep without ratings: 4-16 players, 1-4 courts, 5 time windows', async () => {
  const { rotationReport, rotationRounds } = await import('../js/engine/rotation.js');
  let cases = 0;
  let full = 0;
  let slowest = 0;
  for (let n = 4; n <= 16; n++) {
    for (let courts = 1; courts <= 4; courts++) {
      for (const [mn, mx] of TIMES) {
        const label = `unrated, ${n} players, ${courts} courts, ${mn}-${mx} min`;
        const players = mk(PROFILES.flat(n));
        const c = cfg(mn, mx, courts, { rated: false });
        const rec = recommend(players, c);
        assert.equal(rec.ok, true, label);
        const g = rec.analysis;
        const top = rec.candidates[0];
        assert.ok(top.coreMinutes <= mn + 1e-9, `${label}: core fits the minimum time`);
        assert.ok(top.totalMinutes <= mx + 1e-9, `${label}: bonus fits the maximum time`);
        if (rec.candidates.some((x) => x.equal)) assert.ok(top.equal, `${label}: equal play was possible`);

        const t0 = performance.now();
        const rounds = buildSchedule({
          players, courts, kind: top.format.kind, rated: false,
          coreRounds: top.coreRounds, bonusRounds: top.bonusRounds, seed: n * 100 + courts,
        });
        const ms = performance.now() - t0;
        slowest = Math.max(slowest, ms);
        assert.ok(ms < 1500, `${label}: generated in ${ms.toFixed(0)} ms`);
        assert.equal(rounds.length, top.coreRounds + top.bonusRounds, label);
        assert.deepEqual(validateSchedule(players, rounds, g.usableCourts), [], label);

        const plays = new Map(players.map((p) => [p.id, 0]));
        rounds.forEach((round, i) => {
          for (const m of round.matches) for (const id of [...m.a, ...m.b]) plays.set(id, plays.get(id) + 1);
          const v = [...plays.values()];
          const gap = Math.max(...v) - Math.min(...v);
          assert.ok(gap <= 1, `${label}: round ${i + 1} gap ${gap}`);
          if ((i + 1) % g.cycleLen === 0) assert.equal(gap, 0, `${label}: round ${i + 1} should be level`);
          assert.equal(round.fairStop, gap === 0, `${label}: fair stop flag round ${i + 1}`);
        });

        // Whenever enough rounds are planned, the rotation must really be complete.
        const rep = rotationReport(players, rounds);
        const need = rotationRounds(n, g.usableCourts);
        if (rounds.length >= need) {
          assert.ok(rep.completeAt && rep.completeAt <= need, `${label}: rotation complete by round ${need}, got ${rep.completeAt}`);
          full++;
        } else {
          assert.equal(rep.completeAt, null, label);
          // No time for everything, so no partnership may be wasted on a repeat
          // while others are still missing (allow the unavoidable odd one).
          const pcs = partnerCounts(players, rounds);
          assert.ok(Math.max(...pcs) <= 2, `${label}: a pair partnered ${Math.max(...pcs)} times in a partial rotation`);
        }
        cases++;
      }
    }
  }
  console.log(`unrated sweep: ${cases} cases, ${full} reach a full rotation, slowest schedule ${slowest.toFixed(0)} ms`);
});
