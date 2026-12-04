// Integration tests against a real Postgres. Requests go straight into the handler:
// no network port is opened.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { createPool, migrate } from '../src/db.js';
import { createApp } from '../src/app.js';

const URL_DB = process.env.TEST_DATABASE_URL || 'postgres://padel:padel@localhost:5432/padel_test';
const ORIGIN = 'https://app.example';
let pool;
let app;

before(async () => {
  pool = createPool(URL_DB);
  await pool.query('drop table if exists sessions, roster_players, memberships, groups, auth_tokens, users cascade');
  await migrate(pool);
  await migrate(pool); // idempotent
  app = createApp({ pool, origins: [ORIGIN], limits: { loginPerEmail: 4, signupPerIp: 1000 } });
});
after(async () => { await pool.end(); });

function call(method, path, { token, body, origin = ORIGIN, ip = '10.0.0.1', raw } = {}) {
  return new Promise((resolve) => {
    const payload = raw ?? (body === undefined ? '' : JSON.stringify(body));
    const req = Readable.from(payload ? [Buffer.from(payload)] : []);
    req.method = method;
    req.url = path;
    req.headers = { origin, 'x-forwarded-for': ip, ...(token ? { authorization: `Bearer ${token}` } : {}) };
    req.socket = { remoteAddress: ip };
    const res = new EventEmitter();
    res.headersSent = false;
    res.chunks = [];
    res.writeHead = (status, headers) => { res.status = status; res.headers = headers; res.headersSent = true; };
    res.write = (c) => { res.chunks.push(String(c)); res.emit('chunk'); return true; };
    res.end = (c) => {
      if (c) res.chunks.push(String(c));
      let json = null;
      try { json = JSON.parse(res.chunks.join('')); } catch { /* stream */ }
      resolve({ status: res.status, headers: res.headers, json, req, res });
    };
    Promise.resolve(app(req, res)).then(() => {
      // Streaming responses never call end(): hand them back once the headers are out.
      if (res.headersSent && String(res.headers['content-type']).startsWith('text/event-stream')) resolve({ status: res.status, headers: res.headers, req, res });
    });
  });
}

const frames = (res) => res.chunks.filter((c) => c.startsWith('data: ')).map((c) => JSON.parse(c.slice(6)));
let n = 0;
async function account(name = 'User') {
  n += 1;
  const email = `u${n}@example.com`;
  const r = await call('POST', '/auth/signup', { body: { email, name, password: 'correct horse' } });
  assert.equal(r.status, 201);
  return { email, token: r.json.token, id: r.json.user.id };
}
const mkDoc = () => ({
  formatId: 'am16', seed: 1, cfg: { minMinutes: 60, maxMinutes: 90, courts: 1 },
  players: ['p1', 'p2', 'p3', 'p4', 'p5'].map((id) => ({ id, name: id.toUpperCase(), rating: 3.5 })),
  rounds: [
    { matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'], score: null }], sit: ['p5'] },
    { matches: [{ a: ['p1', 'p3'], b: ['p2', 'p5'], score: null }], sit: ['p4'] },
  ],
  doneAt: [], startedAt: 1, tab: 'info',
});
const record = (id = 's1') => ({ id, endedAt: 1750000000000, startedAt: 1749990000000, formatId: 'am16', players: [], matches: [], standings: [] });

test('health, CORS and unknown routes', async () => {
  const h = await call('GET', '/health');
  assert.equal(h.status, 200);
  assert.equal(h.headers['access-control-allow-origin'], ORIGIN);
  const other = await call('GET', '/health', { origin: 'https://evil.example' });
  assert.equal(other.headers['access-control-allow-origin'], undefined);
  const pre = await call('OPTIONS', '/auth/login');
  assert.equal(pre.status, 204);
  assert.match(pre.headers['access-control-allow-headers'], /authorization/);
  assert.equal((await call('GET', '/nope')).status, 404);
  assert.equal((await call('DELETE', '/health')).status, 405);
  assert.equal((await call('GET', '/me')).status, 401);
  assert.equal((await call('GET', '/me', { token: 'garbage' })).status, 401);
});

test('signup, login, logout and validation', async () => {
  const bads = [
    { email: 'nope', name: 'A', password: 'longenough' },
    { email: 'a@b.co', name: '', password: 'longenough' },
    { email: 'a@b.co', name: 'A', password: 'short' },
  ];
  for (const body of bads) assert.equal((await call('POST', '/auth/signup', { body })).status, 400);
  assert.equal((await call('POST', '/auth/signup', { raw: '{not json' })).status, 400);
  assert.equal((await call('POST', '/auth/signup', { raw: `{"email":"${'x'.repeat(600000)}"}` })).status, 413);

  const a = await account('Ann');
  const dup = await call('POST', '/auth/signup', { body: { email: a.email.toUpperCase(), name: 'X', password: 'correct horse' } });
  assert.equal(dup.status, 409);
  const stored = await pool.query('select pass_hash from users where email = $1', [a.email]);
  assert.match(stored.rows[0].pass_hash, /^scrypt\$/);
  assert.ok(!stored.rows[0].pass_hash.includes('correct horse'));
  const tok = await pool.query('select token_hash from auth_tokens');
  assert.ok(tok.rows.every((r) => r.token_hash !== a.token), 'tokens are stored hashed');

  const me = await call('GET', '/me', { token: a.token });
  assert.equal(me.json.user.email, a.email);
  assert.equal(me.json.user.pass_hash, undefined);

  const login = await call('POST', '/auth/login', { body: { email: a.email, password: 'correct horse' } });
  assert.equal(login.status, 200);
  assert.equal((await call('POST', '/auth/logout', { token: login.json.token })).status, 200);
  assert.equal((await call('GET', '/me', { token: login.json.token })).status, 401);
  assert.equal((await call('GET', '/me', { token: a.token })).status, 200, 'other device stays signed in');
});

test('wrong passwords are rejected and then rate limited', async () => {
  const a = await account();
  for (let i = 0; i < 4; i++) {
    const r = await call('POST', '/auth/login', { body: { email: a.email, password: 'wrong password' }, ip: '10.9.9.9' });
    assert.equal(r.status, 401);
  }
  const locked = await call('POST', '/auth/login', { body: { email: a.email, password: 'correct horse' }, ip: '10.9.9.9' });
  assert.equal(locked.status, 429);
  const unknown = await call('POST', '/auth/login', { body: { email: 'nobody@example.com', password: 'whatever12' } });
  assert.equal(unknown.status, 401);
  assert.equal(unknown.json.error, 'Wrong email or password.');
});

test('groups: create, join by code, roles, roster, member admin', async () => {
  const owner = await account('Owner');
  const member = await account('Member');
  const outsider = await account('Outsider');
  const g = (await call('POST', '/groups', { token: owner.token, body: { name: 'Friday padel' } })).json.group;
  assert.equal(g.role, 'owner');

  const full = await call('GET', `/groups/${g.id}`, { token: owner.token });
  const code = full.json.group.inviteCode;
  assert.match(code, /^[A-Z2-9]{10}$/);
  assert.equal((await call('GET', `/groups/${g.id}`, { token: outsider.token })).status, 403);
  assert.equal((await call('POST', '/groups/join', { token: member.token, body: { code: 'WRONGCODE1' } })).status, 404);
  const joined = await call('POST', '/groups/join', { token: member.token, body: { code: code.toLowerCase() } });
  assert.equal(joined.json.group.role, 'member');
  await call('POST', '/groups/join', { token: member.token, body: { code } }); // joining twice is harmless

  const asMember = await call('GET', `/groups/${g.id}`, { token: member.token });
  assert.equal(asMember.json.members.length, 2);
  assert.ok(asMember.json.members.every((m) => m.email === undefined), 'members do not see emails');
  assert.ok(full.json.members[0].email);

  // roster: add, keep rating, update rating, remove
  let r = await call('PUT', `/groups/${g.id}/roster`, { token: member.token, body: { players: [{ name: 'Sara', rating: 3.5 }, { name: 'Omar', rating: null }] } });
  assert.equal(r.json.roster.length, 2);
  r = await call('PUT', `/groups/${g.id}/roster`, { token: owner.token, body: { players: [{ name: 'sara', rating: 5, keep: true }, { name: 'Omar', rating: 3 }] } });
  assert.equal(r.json.roster.find((p) => p.key === 'sara').rating, 3.5, 'keep does not overwrite');
  assert.equal(r.json.roster.find((p) => p.key === 'omar').rating, 3);
  r = await call('PUT', `/groups/${g.id}/roster`, { token: owner.token, body: { players: [{ name: 'Sara', rating: null }], remove: ['omar'] } });
  assert.deepEqual(r.json.roster.map((p) => [p.key, p.rating]), [['sara', 3.5]]);
  assert.match(r.json.roster[0].id, /^[0-9a-f-]{36}$/);
  assert.equal(r.json.roster[0].userId, null);
  assert.equal((await call('PUT', `/groups/${g.id}/roster`, { token: owner.token, body: { players: [{ name: 'X', rating: 9 }] } })).status, 400);
  assert.equal((await call('PUT', `/groups/${g.id}/roster`, { token: outsider.token, body: { players: [] } })).status, 403);

  // owner-only actions
  assert.equal((await call('POST', `/groups/${g.id}/invite`, { token: member.token })).status, 403);
  assert.equal((await call('DELETE', `/groups/${g.id}/members/${owner.id}`, { token: member.token })).status, 403);
  assert.equal((await call('POST', `/groups/${g.id}/members/${owner.id}/reset-password`, { token: member.token })).status, 403);
  const renewed = await call('POST', `/groups/${g.id}/invite`, { token: owner.token });
  assert.notEqual(renewed.json.inviteCode, code);
  assert.equal((await call('POST', '/groups/join', { token: outsider.token, body: { code } })).status, 404, 'old code is dead');

  // password reset by owner: old password and old sign-ins stop working
  const reset = await call('POST', `/groups/${g.id}/members/${member.id}/reset-password`, { token: owner.token });
  assert.equal((await call('GET', '/me', { token: member.token })).status, 401);
  assert.equal((await call('POST', '/auth/login', { body: { email: member.email, password: 'correct horse' } })).status, 401);
  const again = await call('POST', '/auth/login', { body: { email: member.email, password: reset.json.tempPassword } });
  assert.equal(again.status, 200);
  assert.equal(again.json.groups.length, 1);

  // remove the member, then owner leaves and the empty group disappears
  assert.equal((await call('DELETE', `/groups/${g.id}/members/${member.id}`, { token: owner.token })).status, 200);
  assert.equal((await call('GET', `/groups/${g.id}`, { token: again.json.token })).status, 403);
  await call('DELETE', `/groups/${g.id}/members/me`, { token: owner.token });
  assert.equal((await pool.query('select 1 from groups where id = $1', [g.id])).rowCount, 0);
});

test('ownership passes on when the owner deletes their account', async () => {
  const owner = await account();
  const member = await account();
  const g = (await call('POST', '/groups', { token: owner.token, body: { name: 'G' } })).json.group;
  const code = (await call('GET', `/groups/${g.id}`, { token: owner.token })).json.group.inviteCode;
  await call('POST', '/groups/join', { token: member.token, body: { code } });
  assert.equal((await call('DELETE', '/me', { token: owner.token, body: { password: 'nope nope' } })).status, 403);
  assert.equal((await call('DELETE', '/me', { token: owner.token, body: { password: 'correct horse' } })).status, 200);
  assert.equal((await call('GET', '/me', { token: owner.token })).status, 401);
  assert.equal((await call('GET', `/groups/${g.id}`, { token: member.token })).json.group.role, 'owner');
});

test('live session: scores, live events, stale changes refused, watch link, history', async () => {
  const a = await account('A');
  const b = await account('B');
  const outsider = await account('C');
  const g = (await call('POST', '/groups', { token: a.token, body: { name: 'Live' } })).json.group;
  const code = (await call('GET', `/groups/${g.id}`, { token: a.token })).json.group.inviteCode;
  await call('POST', '/groups/join', { token: b.token, body: { code } });

  assert.equal((await call('POST', `/groups/${g.id}/sessions`, { token: a.token, body: { doc: { rounds: 'x' } } })).status, 400);
  assert.equal((await call('POST', `/groups/${g.id}/sessions`, { token: outsider.token, body: { doc: mkDoc() } })).status, 403);
  const started = await call('POST', `/groups/${g.id}/sessions`, { token: a.token, body: { doc: mkDoc() } });
  assert.equal(started.status, 201);
  const s = started.json.session;
  assert.equal(s.doc.tab, undefined, 'device-only fields are dropped');
  const second = await call('POST', `/groups/${g.id}/sessions`, { token: b.token, body: { doc: mkDoc() } });
  assert.equal(second.status, 409);
  assert.equal(second.json.session.id, s.id, 'the second starter is handed the running session');
  assert.equal((await call('GET', `/groups/${g.id}`, { token: b.token })).json.live.id, s.id);
  assert.equal((await call('GET', `/sessions/${s.id}`, { token: outsider.token })).status, 403);
  assert.equal((await call('GET', `/sessions/${s.id}/events`, { token: outsider.token })).status, 403);

  // one member and one anonymous viewer listen
  const memberStream = await call('GET', `/sessions/${s.id}/events`, { token: b.token });
  assert.equal(memberStream.status, 200);
  const viewerStream = await call('GET', `/watch/${s.shareToken}/events`);
  assert.equal(viewerStream.status, 200);

  const op = { r: 0, m: 0, a: ['p1', 'p2'], b: ['p3', 'p4'], score: [10, 6] };
  const scored = await call('POST', `/sessions/${s.id}/scores`, { token: a.token, body: { ops: [op, { ...op, a: ['p9', 'p2'] }, { ...op, score: [1, 'x'] }] } });
  assert.deepEqual(scored.json.results, [true, false, false], 'a score for a match that changed is refused');
  assert.equal(scored.json.rev, 2);
  assert.ok(scored.json.doneAt[0] > 0, 'server stamps the finished round');
  for (const stream of [memberStream, viewerStream]) {
    assert.deepEqual(frames(stream.res).map((f) => [f.type, f.rev]), [['scores', 2]]);
    assert.deepEqual(frames(stream.res)[0].ops, [{ r: 0, m: 0, score: [10, 6] }]);
  }
  assert.equal((await call('POST', `/sessions/${s.id}/scores`, { token: outsider.token, body: { ops: [op] } })).status, 403);
  assert.equal((await call('POST', `/watch/${s.shareToken}`, { body: {} })).status, 405, 'the watch link is read-only');

  // clearing a score reopens the round
  const cleared = await call('POST', `/sessions/${s.id}/scores`, { token: b.token, body: { ops: [{ ...op, score: null }] } });
  assert.equal(cleared.json.doneAt[0], null);
  await call('POST', `/sessions/${s.id}/scores`, { token: b.token, body: { ops: [op] } });

  // re-plan based on an old revision is refused and returns the latest plan
  const doc2 = mkDoc();
  doc2.rounds[0].matches[0].score = [10, 6];
  doc2.rounds[1] = { matches: [{ a: ['p1', 'p5'], b: ['p2', 'p3'], score: null }], sit: ['p4'] };
  const stale = await call('PUT', `/sessions/${s.id}`, { token: b.token, body: { doc: doc2, rev: 2 } });
  assert.equal(stale.status, 409);
  assert.equal(stale.json.session.rev, 4);
  const fresh = await call('PUT', `/sessions/${s.id}`, { token: b.token, body: { doc: doc2, rev: 4 } });
  assert.equal(fresh.json.rev, 5);
  assert.equal(frames(viewerStream.res).at(-1).type, 'doc');
  // a queued score for the old round 2 pairing no longer applies
  const late = await call('POST', `/sessions/${s.id}/scores`, { token: a.token, body: { ops: [{ r: 1, m: 0, a: ['p1', 'p3'], b: ['p2', 'p5'], score: [8, 8] }] } });
  assert.deepEqual(late.json.results, [false]);
  assert.equal(late.json.rev, 5);

  // public view: plan and scores, nothing else
  const watch = await call('GET', `/watch/${s.shareToken}`);
  assert.equal(watch.status, 200);
  assert.deepEqual(Object.keys(watch.json.session).sort(), ['doc', 'groupName', 'rev', 'status']);
  assert.deepEqual(watch.json.session.doc.rounds[0].matches[0].score, [10, 6]);
  assert.equal((await call('GET', '/watch/aaaaaaaaaaaaaaaaaaaaaaaa')).status, 404);

  // end: stale refused, then stored in history and the streams close
  assert.equal((await call('POST', `/sessions/${s.id}/end`, { token: a.token, body: { rev: 1, record: record('s-live') } })).status, 409);
  let closed = 0;
  memberStream.res.end = () => { closed += 1; };
  viewerStream.res.end = () => { closed += 1; };
  assert.equal((await call('POST', `/sessions/${s.id}/end`, { token: a.token, body: { rev: 5, record: record('s-live') } })).status, 200);
  assert.equal(closed, 2);
  assert.equal(frames(memberStream.res).at(-1).type, 'ended');
  assert.equal((await call('POST', `/sessions/${s.id}/scores`, { token: a.token, body: { ops: [op] } })).status, 409);
  assert.equal((await call('GET', `/groups/${g.id}`, { token: a.token })).json.live, null);
  assert.equal((await call('GET', `/watch/${s.shareToken}`)).json.session.status, 'ended');

  // history: shared, upload is de-duplicated, delete rules
  const up = await call('POST', `/groups/${g.id}/history`, { token: b.token, body: { records: [record('old1'), record('old2'), record('s-live')] } });
  assert.equal(up.json.added, 2);
  assert.equal((await call('POST', `/groups/${g.id}/history`, { token: b.token, body: { records: [record('old1')] } })).json.added, 0);
  const hist = await call('GET', `/groups/${g.id}/history`, { token: a.token });
  assert.equal(hist.json.history.length, 3);
  assert.ok(hist.json.history.every((h) => h.sid));
  assert.equal((await call('GET', `/groups/${g.id}/history`, { token: outsider.token })).status, 403);
  await call('DELETE', `/groups/${g.id}/history/${hist.json.history[0].sid}`, { token: b.token });
  assert.equal((await call('DELETE', `/groups/${g.id}/history/all`, { token: b.token })).status, 403);
  assert.equal((await call('GET', `/groups/${g.id}/history`, { token: a.token })).json.history.length, 2);
  assert.equal((await call('DELETE', `/groups/${g.id}/history/all`, { token: a.token })).status, 200);

  // a new session can start once the old one has ended; ending with no results leaves no trace
  const next = await call('POST', `/groups/${g.id}/sessions`, { token: b.token, body: { doc: mkDoc() } });
  assert.equal(next.status, 201);
  await call('POST', `/sessions/${next.json.session.id}/end`, { token: b.token, body: { rev: 1, record: null } });
  assert.equal((await call('GET', `/groups/${g.id}/history`, { token: a.token })).json.history.length, 0);
});

test('two phones scoring different matches at the same moment both land', async () => {
  const a = await account();
  const g = (await call('POST', '/groups', { token: a.token, body: { name: 'Race' } })).json.group;
  const doc = mkDoc();
  doc.players.push({ id: 'p6', name: 'P6' }, { id: 'p7', name: 'P7' }, { id: 'p8', name: 'P8' });
  doc.rounds[0] = { matches: [{ a: ['p1', 'p2'], b: ['p3', 'p4'], score: null }, { a: ['p5', 'p6'], b: ['p7', 'p8'], score: null }], sit: [] };
  const s = (await call('POST', `/groups/${g.id}/sessions`, { token: a.token, body: { doc } })).json.session;
  await Promise.all([
    call('POST', `/sessions/${s.id}/scores`, { token: a.token, body: { ops: [{ r: 0, m: 0, a: ['p1', 'p2'], b: ['p3', 'p4'], score: [9, 7] }] } }),
    call('POST', `/sessions/${s.id}/scores`, { token: a.token, body: { ops: [{ r: 0, m: 1, a: ['p5', 'p6'], b: ['p7', 'p8'], score: [4, 12] }] } }),
  ]);
  const now = (await call('GET', `/sessions/${s.id}`, { token: a.token })).json.session;
  assert.deepEqual(now.doc.rounds[0].matches.map((m) => m.score), [[9, 7], [4, 12]]);
  assert.equal(now.rev, 3);
});

test('players linked to accounts: claim, owner override, rating lock, rename keeps history', async () => {
  const owner = await account('Owner');
  const sara = await account('Sara');
  const omar = await account('Omar');
  const g = (await call('POST', '/groups', { token: owner.token, body: { name: 'Links' } })).json.group;
  const code = (await call('GET', `/groups/${g.id}`, { token: owner.token })).json.group.inviteCode;
  for (const m of [sara, omar]) await call('POST', '/groups/join', { token: m.token, body: { code } });
  const base = `/groups/${g.id}/roster`;
  let roster = (await call('PUT', base, { token: owner.token, body: { players: [{ name: 'Sara', rating: 3.5 }, { name: 'Omar', rating: 3 }, { name: 'Guest', rating: 2 }] } })).json.roster;
  const id = (key) => roster.find((p) => p.key === key).id;
  const of = (r, key) => r.json.roster.find((p) => p.key === key);

  // self-claim
  let r = await call('PUT', `${base}/${id('sara')}/link`, { token: sara.token, body: { userId: sara.id } });
  assert.equal(of(r, 'sara').userId, sara.id);
  // someone else cannot take a claimed player, or link a third person
  assert.equal((await call('PUT', `${base}/${id('sara')}/link`, { token: omar.token, body: { userId: omar.id } })).status, 409);
  assert.equal((await call('PUT', `${base}/${id('guest')}/link`, { token: omar.token, body: { userId: sara.id } })).status, 403);
  assert.equal((await call('PUT', `${base}/${id('sara')}/link`, { token: omar.token, body: { userId: null } })).status, 403);
  // one player per member: claiming another moves the link
  r = await call('PUT', `${base}/${id('guest')}/link`, { token: sara.token, body: { userId: sara.id } });
  assert.equal(of(r, 'guest').userId, sara.id);
  assert.equal(of(r, 'sara').userId, null);
  // owner override, including taking a claimed player for someone else
  r = await call('PUT', `${base}/${id('sara')}/link`, { token: owner.token, body: { userId: sara.id } });
  assert.equal(of(r, 'sara').userId, sara.id);
  assert.equal(of(r, 'guest').userId, null);
  const outsider = await account('Out');
  assert.equal((await call('PUT', `${base}/${id('omar')}/link`, { token: owner.token, body: { userId: outsider.id } })).status, 403, 'only members can be linked');
  assert.equal((await call('PUT', `${base}/${id('omar')}/link`, { token: outsider.token, body: { userId: outsider.id } })).status, 403);
  const members = (await call('GET', `/groups/${g.id}`, { token: omar.token })).json.members;
  assert.equal(members.find((m) => m.id === sara.id).playerId, id('sara'));

  // rating lock: another member cannot change it or remove the player; the member and the owner can
  r = await call('PUT', base, { token: omar.token, body: { players: [{ name: 'Sara', rating: 6 }, { name: 'Guest', rating: 4 }], remove: ['sara'] } });
  assert.equal(of(r, 'sara').rating, 3.5);
  assert.equal(of(r, 'guest').rating, 4, 'unlinked players stay editable by anyone');
  r = await call('PUT', base, { token: sara.token, body: { players: [{ name: 'Sara', rating: 4 }] } });
  assert.equal(of(r, 'sara').rating, 4);
  r = await call('PUT', base, { token: owner.token, body: { players: [{ name: 'Sara', rating: 4.25 }] } });
  assert.equal(of(r, 'sara').rating, 4.25);

  // rename keeps the id, records the old name and stamps past results
  const rec = { ...record('r1'), players: [{ key: 'sara', name: 'Sara', rating: 3.5 }, { key: 'omar', name: 'Omar', rating: 3 }] };
  await call('POST', `/groups/${g.id}/history`, { token: owner.token, body: { records: [rec] } });
  assert.equal((await call('PUT', `${base}/${id('sara')}`, { token: omar.token, body: { name: 'Sara K' } })).status, 403);
  assert.equal((await call('PUT', `${base}/${id('sara')}`, { token: sara.token, body: { name: 'omar' } })).status, 409);
  r = await call('PUT', `${base}/${id('sara')}`, { token: sara.token, body: { name: 'Sara K' } });
  const renamed = r.json.roster.find((p) => p.id === id('sara'));
  assert.deepEqual([renamed.key, renamed.name, renamed.aliases, renamed.userId], ['sara k', 'Sara K', ['sara'], sara.id]);
  const hist = (await call('GET', `/groups/${g.id}/history`, { token: omar.token })).json.history;
  assert.deepEqual(hist[0].players.map((p) => p.pid || null), [id('sara'), null]);
  assert.equal((await call('PUT', `${base}/not-a-uuid`, { token: owner.token, body: { name: 'X' } })).status, 404);

  // leaving the group clears the link
  await call('DELETE', `/groups/${g.id}/members/me`, { token: sara.token });
  roster = (await call('GET', `/groups/${g.id}`, { token: owner.token })).json.roster;
  assert.equal(roster.find((p) => p.key === 'sara k').userId, null);
});
