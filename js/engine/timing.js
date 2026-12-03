// Duration model. These are estimates, not measurements: the live session
// replaces them with the group's measured pace once a couple of rounds are done.
export const CHANGEOVER_MIN = 2;
export const PACE = { fast: 0.85, normal: 1, slow: 1.2 };

export const FORMATS = {
  am12: { id: 'am12', kind: 'americano', target: 12, playMin: 7, worstMin: 9, substance: 0 },
  am16: { id: 'am16', kind: 'americano', target: 16, playMin: 9, worstMin: 11, substance: 4 },
  am24: { id: 'am24', kind: 'americano', target: 24, playMin: 14, worstMin: 17, substance: 10 },
  am32: { id: 'am32', kind: 'americano', target: 32, playMin: 19, worstMin: 23, substance: 13 },
  race4: { id: 'race4', kind: 'race', target: 4, playMin: 23, worstMin: 28, substance: 16 },
  race6: { id: 'race6', kind: 'race', target: 6, playMin: 38, worstMin: 44, substance: 20 },
};

export function roundMinutes(format, pace = 'normal') {
  return format.playMin * (PACE[pace] || 1) + CHANGEOVER_MIN;
}

export function worstRoundMinutes(format, pace = 'normal') {
  return format.worstMin * (PACE[pace] || 1) + CHANGEOVER_MIN;
}

export function formatLabel(format) {
  return format.kind === 'americano'
    ? `Americano to ${format.target} points`
    : `Regular sets, race to ${format.target} games`;
}

export function shortLabel(format) {
  return format.kind === 'americano' ? `Americano ${format.target}` : `Race to ${format.target}`;
}

export function matchWord(format, count) {
  if (format.kind === 'americano') return count === 1 ? 'match' : 'matches';
  return count === 1 ? 'set' : 'sets';
}
