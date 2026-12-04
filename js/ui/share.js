// Plain-text summary for WhatsApp and friends.
import { FORMATS, formatLabel } from '../engine/timing.js';
import { rulesFor } from '../engine/recommend.js';
import { leaderboard } from '../engine/scoring.js';
import { fmtDuration } from './util.js';

export function shareText(plan) {
  const format = FORMATS[plan.formatId];
  const byId = new Map(plan.players.map((p) => [p.id, p.name]));
  const n = (id) => byId.get(id) ?? '?';
  const active = plan.players.filter((p) => p.active !== false);
  const courts = Math.max(1, ...plan.rounds.map((r) => r.matches.length));
  const sitOut = plan.rounds.some((r) => r.sit.length);
  const lines = [];

  lines.push(`PADEL PLAN: ${formatLabel(format)}`);
  lines.push(`${active.length} players, ${courts} ${courts === 1 ? 'court' : 'courts'}, ${fmtDuration(plan.cfg.minMinutes)}${plan.cfg.maxMinutes > plan.cfg.minMinutes ? ` to ${fmtDuration(plan.cfg.maxMinutes)}` : ''}`);
  if (plan.cfg.rated === false) lines.push('Without ratings: partners rotate so everyone plays with everyone.');
  lines.push('');

  plan.rounds.forEach((round, i) => {
    const matches = round.matches.map((m, j) => {
      const score = m.score ? `  ${m.score[0]}-${m.score[1]}` : '';
      const court = courts > 1 ? `C${j + 1}: ` : '';
      return `${court}${n(m.a[0])} + ${n(m.a[1])}  v  ${n(m.b[0])} + ${n(m.b[1])}${score}`;
    });
    lines.push(`Round ${i + 1}${round.bonus ? ' (bonus)' : ''}`);
    matches.forEach((m) => lines.push(`  ${m}`));
    if (round.sit.length) lines.push(`  Sit: ${round.sit.map(n).join(', ')}`);
    if (round.fairStop && sitOut) lines.push('  -- fair stopping point --');
  });

  const lb = leaderboard(plan.players, plan.rounds);
  if (lb.rows.some((r) => r.played)) {
    lines.push('');
    lines.push(lb.byAverage ? 'STANDINGS (average per match)' : 'STANDINGS');
    lb.rows.filter((r) => r.played).forEach((r) => {
      const main = lb.byAverage ? `${r.avg.toFixed(1)} avg, ${r.pts} total` : `${r.pts}`;
      lines.push(`${r.rank}. ${r.name}: ${main} (${r.diff > 0 ? '+' : ''}${r.diff}) in ${r.played}`);
    });
  }

  lines.push('');
  lines.push('RULES');
  rulesFor(format).forEach((r) => lines.push(`- ${r}`));
  return lines.join('\n');
}
