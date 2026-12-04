// Chooses the format. Every candidate is scored on the same factors, and the
// explanation shown to the players is generated from those same numbers.
import { analyzeGroup } from './analyze.js';
import { rotationRounds } from './rotation.js';
import { FORMATS, roundMinutes, worstRoundMinutes, formatLabel, shortLabel, matchWord } from './timing.js';

const WAIT_TARGET_MIN = 15;
const SPREAD_PENALTY = {
  close: {},
  mixed: { am32: 2, race4: 5, race6: 10 },
  wide: { am24: 2, am32: 6, race4: 15, race6: 25 },
};
const CLOSENESS = { close: 1, mixed: 0.6, wide: 0.2 };

const fmt = (x) => (Math.round(x * 100) / 100).toString();
const mins = (x) => Math.round(x);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function evaluate(format, g, cfg) {
  const rm = roundMinutes(format, cfg.pace);
  const worst = worstRoundMinutes(format, cfg.pace);
  const avail = Math.max(0, cfg.minMinutes - cfg.warmup);
  const availMax = Math.max(avail, cfg.maxMinutes - cfg.warmup);
  const fit = Math.floor(avail / rm);
  const fitMax = Math.floor(availMax / rm);
  const L = g.cycleLen;
  const cycles = Math.floor(fit / L);
  const equal = cycles >= 1;

  let coreRounds;
  let bonusRounds;
  if (equal) {
    coreRounds = cycles * L;
    bonusRounds = Math.floor((fitMax - coreRounds) / L) * L;
  } else {
    coreRounds = fit;
    bonusRounds = fitMax >= L ? L - coreRounds : fitMax - coreRounds;
  }
  const totalRounds = coreRounds + bonusRounds;
  const equalWithBonus = totalRounds > 0 && totalRounds % L === 0;
  const perPlayer = (rounds) => (rounds * g.slots) / g.n;
  const eff = coreRounds + 0.5 * bonusRounds;
  const partnerships = (rounds) => rounds * g.usableCourts * 2;
  const coverageRaw = partnerships(eff) / g.pairsTotal;
  const coverage = Math.min(1, coverageRaw);
  const waitMin = g.sitOut ? g.maxSitRun * (format.kind === 'race' ? worst : rm) : 0;
  const util = avail ? Math.min(1, (coreRounds * rm) / avail) : 0;
  const mpp = perPlayer(eff);

  const parts = {
    unequal: equal ? 0 : -40,
    wait: -Math.max(0, waitMin - WAIT_TARGET_MIN) * 1.5,
    risk: 0,
    coverage: 25 * coverage,
    substance: format.substance * CLOSENESS[g.level],
    spread: -(SPREAD_PENALTY[g.level][format.id] || 0),
    util: -(1 - util) * 30,
    realSets: format.kind === 'race' && g.sitOut === 0 && g.level === 'close' ? 8 : 0,
    fewMatches: mpp < 3 ? -(3 - mpp) * 10 : 0,
    repeats: coverageRaw > 1 ? -Math.min(12, (partnerships(coreRounds) / g.pairsTotal - 1) * 4) : 0,
    short: format.id === 'am12' ? -15 : 0,
  };
  if (format.kind === 'race') {
    if (g.sitOut > 0) parts.risk -= 10; // open-ended sets make the wait unpredictable
    if (g.usableCourts > 1) parts.risk -= 6; // courts finish at different times
    if ((worst - rm) * coreRounds > availMax - coreRounds * rm) parts.risk -= 8; // may overrun
  }
  if (parts.repeats > 0) parts.repeats = 0;

  // Without ratings the goal is a full rotation: everyone partners everyone at least once.
  const rotation = cfg.rated === false ? rotationRounds(g.n, g.usableCourts) : null;
  const fullInCore = rotation !== null && coreRounds >= rotation;
  const fullWithBonus = rotation !== null && totalRounds >= rotation;
  if (rotation !== null) {
    parts.rotation = fullInCore ? 30 : fullWithBonus ? 15 : -40 * (1 - Math.min(1, partnerships(totalRounds) / g.pairsTotal));
  }
  const score = coreRounds < 1 ? -Infinity : Object.values(parts).reduce((s, x) => s + x, 0);

  return {
    format, roundMin: rm, worstMin: worst, coreRounds, bonusRounds, totalRounds,
    equal, equalWithBonus, coverage, waitMin, util, rotation, fullInCore, fullWithBonus,
    matchesCore: perPlayer(coreRounds), matchesTotal: perPlayer(totalRounds),
    sitsCore: coreRounds - perPlayer(coreRounds),
    partnershipsCore: Math.min(g.pairsTotal, partnerships(coreRounds)),
    coreMinutes: coreRounds * rm + cfg.warmup,
    totalMinutes: totalRounds * rm + cfg.warmup,
    parts, score,
  };
}

function countText(x) {
  if (Number.isInteger(x)) return `${x}`;
  return `${Math.floor(x)} or ${Math.ceil(x)}`;
}

function whyNot(c, g) {
  const f = c.format;
  const bits = [];
  if (!c.equal) bits.push(`only ${plural(c.coreRounds, 'round fits', 'rounds fit')}, short of the ${g.cycleLen} needed for equal playing time`);
  if (c.parts.wait < -3) bits.push(`the players sitting out could wait up to ~${mins(c.waitMin)} min`);
  if (f.kind === 'race' && g.sitOut > 0) bits.push('a set has no fixed length, so the wait is unpredictable');
  if (f.kind === 'race' && g.usableCourts > 1) bits.push('courts would finish at different times');
  if (c.parts.spread < -4) bits.push('with this rating gap a full set between uneven pairs is one-sided for a long time');
  if (c.parts.fewMatches < 0) bits.push(`each player would get only ~${fmt(Math.round(c.matchesCore * 10) / 10)} ${matchWord(f, 2)}`);
  if (c.rotation !== null && !c.fullWithBonus) bits.push(`a full rotation needs ${c.rotation} rounds and only ${c.totalRounds} fit`);
  else if (c.coverage < 0.75) bits.push(`only ${c.partnershipsCore} of ${g.pairsTotal} possible partnerships get played`);
  if (c.parts.util < -6) bits.push(`about ${mins((1 - c.util) * 100)}% of your time would go unused`);
  if (f.kind === 'americano' && !bits.length) bits.push('with nobody waiting and close ratings, real sets give a more satisfying contest than point races');
  if (!bits.length) bits.push('it scored slightly lower on variety and use of time');
  return `Why not ${shortLabel(f).toLowerCase()}: ${bits.slice(0, 3).join('; ')}.`;
}

function rotationReasons(chosen, g) {
  const out = ['Ratings are off, so pairs are not balanced by level. The plan is a classic rotation: everyone partners everyone at least once.'];
  const per = g.usableCourts * 2;
  const need = `With ${g.n} players on ${plural(g.usableCourts, 'court', 'courts')} that takes ${plural(chosen.rotation, 'round', 'rounds')} (${g.pairsTotal} partnerships, ${per} per round).`;
  if (chosen.fullInCore) {
    const spare = chosen.coreRounds - chosen.rotation;
    out.push(`${need} It is complete after round ${chosen.rotation}${spare > 0 ? `; the remaining ${plural(spare, 'round', 'rounds')} even out playing time and start the rotation again with new opponents` : ''}.`);
  } else if (chosen.fullWithBonus) {
    out.push(`${need} The core plan has ${chosen.coreRounds}, so the rotation only completes if you play the bonus rounds.`);
  } else {
    out.push(`${need} Only ${chosen.totalRounds} fit in your time even with the bonus rounds, so some pairs never partner. The schedule below lists exactly who.`);
  }
  return out;
}

function buildReasons(chosen, g, candidates, cfg = {}) {
  const f = chosen.format;
  const out = cfg.rated === false ? rotationReasons(chosen, g) : [];
  const rated = cfg.rated !== false;
  const courts = plural(g.usableCourts, 'court', 'courts');

  if (g.sitOut === 0) {
    out.push(`All ${g.n} players are on court every round, so nobody waits.`);
  } else {
    out.push(`With ${g.n} players on ${courts}, ${g.sitOut} sit out each round. Playing time comes out exactly equal every ${plural(g.cycleLen, 'round', 'rounds')}, so the plan is built in blocks of ${g.cycleLen}.`);
  }

  if (f.kind === 'americano') {
    if (g.sitOut > 0) {
      out.push(`Americano has a fixed number of points, so a round takes a predictable ~${mins(chosen.roundMin)} min and ${g.maxSitRun > 1 ? 'the longest wait is' : 'nobody waits longer than'} ~${mins(chosen.waitMin)} min. A regular set can run anywhere from 15 to 45 min, which makes the wait unequal.`);
    }
    if (g.level === 'wide') {
      out.push(`Ratings run from ${fmt(g.min)} to ${fmt(g.max)}. With rotating partners and individual scoring everyone gets a turn next to the stronger players, and a mismatch costs one short match instead of a whole set.`);
    } else if (g.sitOut === 0 && rated) {
      out.push(`Point-based matches let you rotate partners often: ${chosen.partnershipsCore} of ${g.pairsTotal} possible partnerships get played.`);
    }
  } else {
    out.push(rated
      ? `Nobody sits out and ratings are close (${fmt(g.min)} to ${fmt(g.max)}), so real sets will be competitive and an open-ended set leaves no one waiting.`
      : 'Nobody sits out, so an open-ended set leaves no one waiting, and three sets is exactly one full rotation of partners.');
  }

  const perServe = f.target / 4;
  if (f.id === 'am12') out.push('Time is tight, so matches are cut to 12 points. That is the only way to give everyone the same number of matches.');
  if (f.id === 'am16') out.push(`16 points keeps a round to ~${mins(chosen.roundMin)} min, which buys more rounds and more partner combinations${g.level === 'wide' ? ', and uneven matches end quickly' : ''}. Each player serves ${perServe} points per match.`);
  if (f.id === 'am24') out.push(`24 points (~${mins(chosen.roundMin)} min) is long enough for a match to find a rhythm and still fits ${chosen.coreRounds} rounds. Each player serves ${perServe} points per match.`);
  if (f.id === 'am32') out.push(`32 points (~${mins(chosen.roundMin)} min) gives fewer, longer matches, which suits the time you have. Each player serves ${perServe} points per match.`);
  if (f.id === 'race4') out.push(`Race to 4 takes ~${mins(chosen.roundMin)} min a set, so ${plural(chosen.coreRounds, 'set fits', 'sets fit')} and partners can rotate between them.`);
  if (f.id === 'race6') out.push(`You have time for ${plural(chosen.coreRounds, 'full set', 'full sets')} to 6 (~${mins(chosen.roundMin)} min each), with a different partner each set.`);

  const word = matchWord(f, 2);
  let counts = `Core plan: ${plural(chosen.coreRounds, 'round', 'rounds')}, about ${mins(chosen.coreMinutes)} min including warm-up. Everyone plays ${countText(chosen.matchesCore)} ${word}`;
  counts += g.sitOut ? ` and sits out ${countText(chosen.sitsCore)}.` : '.';
  out.push(counts);
  if (chosen.bonusRounds > 0) {
    out.push(`If time allows: ${plural(chosen.bonusRounds, 'bonus round', 'bonus rounds')} (about ${mins(chosen.totalMinutes)} min in total)${chosen.equalWithBonus ? ', still equal for everyone' : ''}.`);
  }

  const other = candidates.find((c) => c.format.kind !== f.kind && c.coreRounds >= 1);
  if (other) out.push(whyNot(other, g));
  return out;
}

function buildWarnings(chosen, g, cfg, players) {
  const out = [];
  if (!chosen.equal) {
    out.push(`There is not enough time for equal play: ${g.cycleLen} rounds are needed and only ${chosen.coreRounds} fit. Some players get one ${matchWord(chosen.format, 1)} fewer${chosen.equalWithBonus ? ' unless you play the bonus rounds' : ''}. The schedule shows who.`);
  }
  if (g.sitOut > 0 && g.sitOut >= g.slots) {
    out.push(`${g.sitOut} of ${g.n} players sit out every round. One more court would cut the waiting a lot.`);
  }
  if (g.fixedGroups && g.maxSitRun === 2) {
    out.push('Now and then two players sit out two rounds in a row. That is the price of mixing the foursomes; without it the same four would only ever play each other.');
  } else if (g.maxSitRun > 1) {
    out.push('Some players will have to sit out two or more rounds in a row. That cannot be avoided with this many players per court.');
  }
  if (cfg.courts > g.usableCourts) out.push(`Only ${plural(g.usableCourts, 'court', 'courts')} can be filled with ${g.n} players, so the rest stay empty.`);
  const guessed = players.filter((p) => p.guessed);
  if (guessed.length) out.push(`No rating given for ${guessed.map((p) => p.name).join(', ')}. The group median was used, so their pairings are a guess.`);
  if (!chosen.fullWithBonus && chosen.rotation !== null && g.sitOut >= g.slots) {
    out.push(`A full rotation needs ${chosen.rotation} rounds with this many players on ${plural(g.usableCourts, 'court', 'courts')}. A second court or shorter matches would get you there.`);
  }
  if (g.level === 'wide') {
    const who = g.outliers.length
      ? g.outliers.map((o) => `${players.find((p) => p.id === o.id)?.name} (${o.dir === 'high' ? 'well above' : 'well below'} the rest)`).join(' and ')
      : null;
    out.push(`Big rating gap${who ? `: ${who}` : ''}. To keep matches even, the strongest and weakest players are paired together more often than chance.`);
  }
  return out;
}

export function rulesFor(format) {
  if (format.kind === 'americano') {
    const serve = format.target / 4;
    return [
      `Every match is ${format.target} points in total, for example ${format.target / 2 + 2}-${format.target / 2 - 2}. Stop when the points add up to ${format.target}.`,
      `Each player serves ${serve} points in a row, then the serve passes to the other team.`,
      'Your team\'s points are added to your personal total. Partners change every round.',
      'Highest personal total at the end wins.',
    ];
  }
  return [
    `First pair to ${format.target} games wins the set.`,
    'Golden point at deuce: one deciding point, receivers choose the side.',
    `At ${format.target - 1}-${format.target - 1} the next game decides the set.`,
    'You score the games your pair wins. Partners change every set.',
  ];
}

// players: [{ id, name, rating, guessed? }]
// cfg: { minMinutes, maxMinutes, courts, pace, warmup }
export function recommend(players, cfg) {
  const g = analyzeGroup(players, cfg.courts);
  if (g.n < 4) return { ok: false, analysis: g, error: 'Padel is doubles: you need at least 4 players.' };

  const candidates = Object.values(FORMATS)
    .map((f) => evaluate(f, g, cfg))
    .filter((c) => c.coreRounds >= 1)
    .sort((a, b) => b.score - a.score);
  if (!candidates.length) {
    return { ok: false, analysis: g, error: 'That is not enough time for even one match. Allow at least 20 minutes.' };
  }
  return { ok: true, analysis: g, candidates, chosenId: candidates[0].format.id };
}

// Explanation for whichever candidate is in use (the top one, or one the user switched to).
export function explain(rec, formatId, cfg, players) {
  const chosen = rec.candidates.find((c) => c.format.id === formatId) || rec.candidates[0];
  const g = rec.analysis;
  return {
    chosen,
    title: formatLabel(chosen.format),
    reasons: buildReasons(chosen, g, rec.candidates.filter((c) => c !== chosen), cfg),
    warnings: buildWarnings(chosen, g, cfg, players),
    rules: rulesFor(chosen.format),
    alternatives: rec.candidates.filter((c) => c !== chosen).slice(0, 3),
    isTopPick: chosen === rec.candidates[0],
  };
}
