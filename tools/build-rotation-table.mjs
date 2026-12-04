// Finds, for every group size and court count, the shortest schedule in which
// everyone partners everyone, and prints the table used by js/engine/rotation-table.js.
// Run: node tools/build-rotation-table.mjs [attemptsPerRoundCount]
import { attemptRotation, lowerBound } from '../js/engine/rotation.js';

const budget = Number(process.argv[2] || 3000);
const table = {};
for (let n = 4; n <= 16; n++) {
  const players = Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, rating: 3.5 }));
  for (let c = 1; c <= Math.min(4, Math.floor(n / 4)); c++) {
    const lb = lowerBound(n, c);
    let found = null;
    for (let rounds = lb; !found && rounds <= lb * 2 + 6; rounds++) {
      const tries = Math.max(60, Math.floor(budget / (c * c)));
      for (let t = 0; t < tries; t++) {
        const seed = 1 + t;
        if (attemptRotation({ players, usableCourts: c, count: rounds, seed }).uncovered === 0) { found = { rounds, seed }; break; }
      }
    }
    table[`${n}x${c}`] = found;
    console.error(`${n} players, ${c} court(s): bound ${lb}, found ${found ? found.rounds : 'none'} (seed ${found?.seed})`);
  }
}
console.log(JSON.stringify(table));
