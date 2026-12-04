// A renamed or linked player keeps one row in the statistics.
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveHistory, aggregate, headToHead, personalStats, sessionRecord } from '../js/engine/history.js';

const rec = (id, endedAt, players, matches) => ({
  id, endedAt, startedAt: endedAt - 1, formatId: 'am16',
  players: players.map((p) => (typeof p === 'string' ? { key: p, name: p[0].toUpperCase() + p.slice(1), rating: 3 } : p)),
  matches: matches.map(([a, b, s], i) => ({ r: i + 1, a, b, s })),
  standings: [{ key: matches[0][0][0], name: 'x', rank: 1, played: 1, wins: 1, pts: 10, diff: 4, avg: 10 }],
});

test('stats stay in one row after a rename, with and without a player id', () => {
  const history = [
    // oldest: recorded before ids existed, under the old name
    rec('s1', 1, ['sara', 'omar', 'lena', 'zaid'], [[['sara', 'omar'], ['lena', 'zaid'], [10, 6]]]),
    // recorded with an id, still under the old name
    rec('s2', 2, [{ key: 'sara', name: 'Sara', rating: 3, pid: 'id-sara' }, 'omar', 'lena', 'zaid'], [[['sara', 'lena'], ['omar', 'zaid'], [9, 7]]]),
    // after the rename
    rec('s3', 3, [{ key: 'sara k', name: 'Sara K', rating: 3, pid: 'id-sara' }, 'omar', 'lena', 'zaid'], [[['sara k', 'zaid'], ['omar', 'lena'], [4, 12]]]),
  ];
  const roster = [
    { id: 'id-sara', key: 'sara k', name: 'Sara K', rating: 3, aliases: ['sara'] },
    { id: 'id-omar', key: 'omar', name: 'Omar', rating: 3, aliases: [] },
  ];
  const before = aggregate(history);
  assert.equal(before.filter((r) => r.key.startsWith('sara')).length, 2, 'without the resolver the player is split');

  const table = aggregate(resolveHistory(history, roster));
  const sara = table.filter((r) => r.name === 'Sara K');
  assert.equal(sara.length, 1);
  assert.deepEqual([sara[0].key, sara[0].played, sara[0].wins, sara[0].sessions], ['sara k', 3, 2, 3]);
  assert.equal(table.length, 4);
  assert.equal(table.find((r) => r.key === 'sara'), undefined);

  const h2h = headToHead(resolveHistory(history, roster), 'sara k');
  assert.deepEqual(h2h.map((r) => r.key).sort(), ['lena', 'omar', 'zaid']);
  assert.equal(h2h.find((r) => r.key === 'omar').withPlayed, 1);
});

test('a new player who takes a former name does not inherit the renamed player\'s id-stamped results', () => {
  const history = [
    rec('s1', 1, [{ key: 'sara', name: 'Sara', rating: 3, pid: 'id-sara' }, 'omar', 'lena', 'zaid'], [[['sara', 'omar'], ['lena', 'zaid'], [10, 6]]]),
    rec('s2', 2, [{ key: 'sara', name: 'Sara', rating: 3, pid: 'id-new' }, 'omar', 'lena', 'zaid'], [[['sara', 'omar'], ['lena', 'zaid'], [2, 14]]]),
  ];
  const roster = [
    { id: 'id-sara', key: 'sara k', name: 'Sara K', aliases: ['sara'] },
    { id: 'id-new', key: 'sara', name: 'Sara', aliases: [] },
  ];
  const table = aggregate(resolveHistory(history, roster));
  assert.deepEqual([table.find((r) => r.key === 'sara k').wins, table.find((r) => r.key === 'sara').wins], [1, 0]);
});

test('unknown ids and an empty saved list fall back to names', () => {
  const history = [rec('s1', 1, [{ key: 'sara', name: 'Sara', rating: 3, pid: 'local-123' }, 'omar', 'lena', 'zaid'], [[['sara', 'omar'], ['lena', 'zaid'], [10, 6]]])];
  assert.deepEqual(resolveHistory(history, [])[0].matches, history[0].matches);
  const table = aggregate(resolveHistory(history, [{ id: 'server-1', key: 'sara', name: 'Sara', aliases: [] }]));
  assert.equal(table.find((r) => r.key === 'sara').played, 1);
});

test('personal stats and the id written into a session record', () => {
  const history = [
    rec('s1', 1, ['sara', 'omar', 'lena', 'zaid'], [[['sara', 'omar'], ['lena', 'zaid'], [10, 6]], [['sara', 'omar'], ['lena', 'zaid'], [12, 4]], [['sara', 'lena'], ['omar', 'zaid'], [3, 13]], [['sara', 'lena'], ['omar', 'zaid'], [5, 11]]]),
  ];
  const me = personalStats(history, 'sara');
  assert.deepEqual([me.played, me.wins, me.bestPartner.key, me.toughest.key], [4, 2, 'omar', 'omar']);
  assert.equal(personalStats(history, 'nobody'), null);

  const plan = {
    formatId: 'am16', cfg: { rated: true }, startedAt: 1,
    players: [{ id: 'p1', name: 'Sara', rating: 3, pid: 'id-sara' }, { id: 'p2', name: 'Omar', rating: 3 }, { id: 'p3', name: 'Lena', rating: 3 }, { id: 'p4', name: 'Zaid', rating: 3 }],
    rounds: [{ matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'], score: [10, 6] }], sit: [] }],
  };
  const out = sessionRecord(plan, 5);
  assert.deepEqual(out.players.map((p) => p.pid || null), ['id-sara', null, null, null]);
});
