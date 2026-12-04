// Shortest schedules found in which everyone partners everyone at least once,
// keyed by "<players>x<courts>". `rounds` equals the theoretical minimum
// ceil(pairs / (2 x courts)) everywhere except 15x2 (28 v 27), 16x1 (65 v 60) and 16x2 (33 v 30).
// `seed` reproduces the schedule with attemptRotation(); regenerate with
// tools/build-rotation-table.mjs if the search in rotation.js changes.
export const ROTATION = {
  '4x1': { rounds: 3, seed: 1 }, '5x1': { rounds: 5, seed: 1 }, '6x1': { rounds: 8, seed: 1 },
  '7x1': { rounds: 11, seed: 2 }, '8x1': { rounds: 14, seed: 1606 }, '8x2': { rounds: 7, seed: 1 },
  '9x1': { rounds: 18, seed: 14 }, '9x2': { rounds: 9, seed: 1 }, '10x1': { rounds: 23, seed: 6 },
  '10x2': { rounds: 12, seed: 1 }, '11x1': { rounds: 28, seed: 5 }, '11x2': { rounds: 14, seed: 1 },
  '12x1': { rounds: 33, seed: 112 }, '12x2': { rounds: 17, seed: 2 }, '12x3': { rounds: 11, seed: 1 },
  '13x1': { rounds: 39, seed: 3 }, '13x2': { rounds: 20, seed: 1 }, '13x3': { rounds: 13, seed: 1 },
  '14x1': { rounds: 46, seed: 606 }, '14x2': { rounds: 23, seed: 6 }, '14x3': { rounds: 16, seed: 1 },
  '15x1': { rounds: 53, seed: 181 }, '15x2': { rounds: 28, seed: 517 }, '15x3': { rounds: 18, seed: 1 },
  '16x1': { rounds: 65, seed: 829 }, '16x2': { rounds: 33, seed: 22 }, '16x3': { rounds: 20, seed: 2 },
  '16x4': { rounds: 15, seed: 1 },
};
