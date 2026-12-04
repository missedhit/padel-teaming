// HTTP API for Padel Planner: accounts, groups, shared roster, sessions, live updates.
import { hashPassword, verifyPassword, DUMMY_HASH, newToken, hashToken, newCode, createLimiter } from './security.js';
import { subscribe, publish, closeChannel } from './events.js';

const MAX_BODY = 512 * 1024;
const MAX_DOC = 300 * 1024;
const MAX_GROUPS_PER_USER = 20;
const MAX_MEMBERS = 100;
const MAX_ROSTER = 300;
const MAX_HISTORY_UPLOAD = 300;
const MIN = 60 * 1000;

class HttpError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; this.extra = extra; }
}
const bad = (message) => new HttpError(400, message);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// ---------- input checks ----------
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
function text(v, name, max, min = 1) {
  if (typeof v !== 'string') throw bad(`${name} is required.`);
  const s = v.trim().replace(/\s+/g, ' ');
  if (s.length < min) throw bad(`${name} is required.`);
  if (s.length > max) throw bad(`${name} is too long.`);
  return s;
}
function email(v) {
  const s = text(v, 'Email', 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw bad('That does not look like an email address.');
  return s;
}
function password(v) {
  if (typeof v !== 'string' || v.length < 8) throw bad('Password must be at least 8 characters.');
  if (v.length > 200) throw bad('Password is too long.');
  return v;
}
function rating(v) {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 7) throw bad('Rating must be between 0 and 7.');
  return v;
}
const keyOf = (name) => String(name ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

function checkDoc(doc) {
  if (!isObj(doc)) throw bad('Session plan is missing.');
  if (JSON.stringify(doc).length > MAX_DOC) throw new HttpError(413, 'Session plan is too large.');
  if (!Array.isArray(doc.rounds) || doc.rounds.length > 300) throw bad('Session plan has no valid rounds.');
  if (!Array.isArray(doc.players) || doc.players.length < 4 || doc.players.length > 64) throw bad('Session plan has no valid players.');
  if (typeof doc.formatId !== 'string' || !isObj(doc.cfg)) throw bad('Session plan is incomplete.');
  for (const p of doc.players) {
    if (!isObj(p) || typeof p.id !== 'string' || typeof p.name !== 'string' || p.name.length > 60) throw bad('Session plan has an invalid player.');
  }
  for (const r of doc.rounds) {
    if (!isObj(r) || !Array.isArray(r.matches) || !Array.isArray(r.sit) || r.matches.length > 8) throw bad('Session plan has an invalid round.');
    for (const m of r.matches) {
      if (!isObj(m) || !isTeam(m.a) || !isTeam(m.b) || !(m.score === null || m.score === undefined || isScore(m.score))) throw bad('Session plan has an invalid match.');
    }
  }
  if (!Array.isArray(doc.doneAt)) doc.doneAt = [];
  delete doc.tab; // each phone keeps its own tab
  return doc;
}
const isTeam = (t) => Array.isArray(t) && t.length === 2 && t.every((id) => typeof id === 'string' && id.length <= 12);
const isScore = (s) => Array.isArray(s) && s.length === 2 && s.every((x) => Number.isInteger(x) && x >= 0 && x <= 99);
const sameTeam = (x, y) => isTeam(x) && isTeam(y) && x[0] === y[0] && x[1] === y[1];

function checkRecord(rec) {
  if (!isObj(rec) || typeof rec.id !== 'string' || rec.id.length > 40) throw bad('Result record is invalid.');
  if (!Array.isArray(rec.matches) || !Array.isArray(rec.players) || !Array.isArray(rec.standings)) throw bad('Result record is invalid.');
  if (!Number.isFinite(rec.endedAt) || JSON.stringify(rec).length > 100 * 1024) throw bad('Result record is invalid.');
  return rec;
}

// ---------- app ----------
export function createApp({ pool, origins = [], limits = {} }) {
  const limiter = createLimiter();
  const L = { loginPerIp: 30, loginPerEmail: 8, signupPerIp: 10, joinPerIp: 30, writesPerUser: 600, ...limits };
  const allowed = new Set(origins);

  const q = (sql, params) => pool.query(sql, params);
  async function tx(fn) {
    const client = await pool.connect();
    try {
      await client.query('begin');
      const out = await fn(client);
      await client.query('commit');
      return out;
    } catch (err) {
      await client.query('rollback').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  function cors(req) {
    const origin = req.headers.origin;
    if (!origin || !allowed.has(origin)) return {};
    return { 'access-control-allow-origin': origin, vary: 'Origin' };
  }

  async function issueToken(userId) {
    const token = newToken();
    await q('insert into auth_tokens (token_hash, user_id) values ($1, $2)', [hashToken(token), userId]);
    return token;
  }

  async function userFromRequest(req) {
    const header = req.headers.authorization || '';
    if (!header.startsWith('Bearer ')) return null;
    const hash = hashToken(header.slice(7).trim());
    const { rows } = await q(
      `update auth_tokens t set last_used_at = now() from users u
       where t.token_hash = $1 and u.id = t.user_id
       returning u.id, u.email, u.name, t.token_hash`, [hash]);
    return rows[0] || null;
  }

  async function membership(userId, groupId, db = pool) {
    if (!UUID.test(groupId)) throw new HttpError(404, 'Group not found.');
    const { rows } = await db.query('select role from memberships where group_id = $1 and user_id = $2', [groupId, userId]);
    if (!rows[0]) throw new HttpError(403, 'You are not a member of this group.');
    return rows[0].role;
  }
  async function ownerOnly(userId, groupId) {
    if ((await membership(userId, groupId)) !== 'owner') throw new HttpError(403, 'Only the group owner can do this.');
  }

  const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name });
  async function groupsOf(userId) {
    const { rows } = await q(
      `select g.id, g.name, m.role from memberships m join groups g on g.id = m.group_id
       where m.user_id = $1 order by m.joined_at`, [userId]);
    return rows;
  }
  async function rosterOf(groupId, db = pool) {
    const { rows } = await db.query(
      'select id, key, name, rating, user_id, aliases from roster_players where group_id = $1 order by name', [groupId]);
    return rows.map((r) => ({ id: r.id, key: r.key, name: r.name, rating: r.rating, userId: r.user_id, aliases: r.aliases }));
  }
  async function rosterRow(groupId, pid, db = pool) {
    if (!UUID.test(pid)) throw new HttpError(404, 'Player not found.');
    const { rows } = await db.query('select * from roster_players where group_id = $1 and id = $2 for update', [groupId, pid]);
    if (!rows[0]) throw new HttpError(404, 'Player not found.');
    return rows[0];
  }
  const sessionOut = (s) => ({ id: s.id, groupId: s.group_id, status: s.status, rev: s.rev, doc: s.doc, shareToken: s.share_token, record: s.record });

  // A member leaves (or is deleted): hand the group to the longest-standing member, or remove it if empty.
  async function detach(db, groupId, userId) {
    await db.query('delete from memberships where group_id = $1 and user_id = $2', [groupId, userId]);
    await db.query('update roster_players set user_id = null where group_id = $1 and user_id = $2', [groupId, userId]);
    const { rows } = await db.query('select user_id, role from memberships where group_id = $1 order by joined_at', [groupId]);
    if (!rows.length) { await db.query('delete from groups where id = $1', [groupId]); return; }
    if (!rows.some((r) => r.role === 'owner')) {
      await db.query("update memberships set role = 'owner' where group_id = $1 and user_id = $2", [groupId, rows[0].user_id]);
    }
  }

  // ---------- handlers ----------
  const routes = [];
  const route = (method, path, handler, opts = {}) => {
    const names = [];
    const rx = new RegExp(`^${path.replace(/:(\w+)/g, (_, n) => { names.push(n); return '([^/]+)'; })}$`);
    routes.push({ method, rx, names, handler, auth: opts.auth !== false, raw: !!opts.raw });
  };

  route('GET', '/health', async () => { await q('select 1'); return { ok: true }; }, { auth: false });

  route('POST', '/auth/signup', async ({ body, ip }) => {
    if (!limiter.take(`signup:${ip}`, L.signupPerIp, 60 * MIN)) throw new HttpError(429, 'Too many new accounts from this network. Try again later.');
    const mail = email(body.email);
    const name = text(body.name, 'Name', 40);
    const hash = await hashPassword(password(body.password));
    const { rows } = await q(
      'insert into users (email, name, pass_hash) values ($1, $2, $3) on conflict (email) do nothing returning id, email, name',
      [mail, name, hash]);
    if (!rows[0]) throw new HttpError(409, 'There is already an account with this email. Sign in instead.');
    return { status: 201, token: await issueToken(rows[0].id), user: publicUser(rows[0]), groups: [] };
  }, { auth: false });

  route('POST', '/auth/login', async ({ body, ip }) => {
    const mail = email(body.email);
    if (typeof body.password !== 'string') throw bad('Password is required.');
    if (limiter.blocked(`login-ip:${ip}`, L.loginPerIp) || limiter.blocked(`login:${mail}`, L.loginPerEmail)) {
      throw new HttpError(429, 'Too many attempts. Wait 15 minutes and try again.');
    }
    const { rows } = await q('select id, email, name, pass_hash from users where email = $1', [mail]);
    const ok = await verifyPassword(body.password.slice(0, 200), rows[0]?.pass_hash || DUMMY_HASH);
    if (!rows[0] || !ok) {
      limiter.take(`login-ip:${ip}`, L.loginPerIp, 15 * MIN);
      limiter.take(`login:${mail}`, L.loginPerEmail, 15 * MIN);
      throw new HttpError(401, 'Wrong email or password.');
    }
    limiter.clear(`login:${mail}`);
    return { token: await issueToken(rows[0].id), user: publicUser(rows[0]), groups: await groupsOf(rows[0].id) };
  }, { auth: false });

  route('POST', '/auth/logout', async ({ user }) => {
    await q('delete from auth_tokens where token_hash = $1', [user.token_hash]);
    return { ok: true };
  });

  route('GET', '/me', async ({ user }) => ({ user: publicUser(user), groups: await groupsOf(user.id) }));

  route('PUT', '/me', async ({ user, body }) => {
    if (body.name !== undefined) await q('update users set name = $1 where id = $2', [text(body.name, 'Name', 40), user.id]);
    if (body.newPassword !== undefined) {
      const { rows } = await q('select pass_hash from users where id = $1', [user.id]);
      if (typeof body.password !== 'string' || !(await verifyPassword(body.password, rows[0].pass_hash))) throw new HttpError(403, 'Current password is wrong.');
      await q('update users set pass_hash = $1 where id = $2', [await hashPassword(password(body.newPassword)), user.id]);
      await q('delete from auth_tokens where user_id = $1 and token_hash <> $2', [user.id, user.token_hash]);
    }
    const { rows } = await q('select id, email, name from users where id = $1', [user.id]);
    return { user: publicUser(rows[0]) };
  });

  route('DELETE', '/me', async ({ user, body }) => {
    const { rows } = await q('select pass_hash from users where id = $1', [user.id]);
    if (typeof body.password !== 'string' || !(await verifyPassword(body.password, rows[0].pass_hash))) throw new HttpError(403, 'Password is wrong.');
    await tx(async (db) => {
      const mine = await db.query('select group_id from memberships where user_id = $1', [user.id]);
      for (const g of mine.rows) await detach(db, g.group_id, user.id);
      await db.query('delete from users where id = $1', [user.id]);
    });
    return { ok: true };
  });

  // ---------- groups ----------
  route('POST', '/groups', async ({ user, body }) => {
    const name = text(body.name, 'Group name', 40);
    if ((await groupsOf(user.id)).length >= MAX_GROUPS_PER_USER) throw bad('You are in too many groups already.');
    const group = await tx(async (db) => {
      const { rows } = await db.query('insert into groups (name, invite_code) values ($1, $2) returning id, name', [name, newCode()]);
      await db.query("insert into memberships (group_id, user_id, role) values ($1, $2, 'owner')", [rows[0].id, user.id]);
      return rows[0];
    });
    return { status: 201, group: { ...group, role: 'owner' } };
  });

  route('POST', '/groups/join', async ({ user, body, ip }) => {
    if (!limiter.take(`join:${ip}`, L.joinPerIp, 15 * MIN)) throw new HttpError(429, 'Too many attempts. Wait 15 minutes and try again.');
    const code = text(body.code, 'Invite code', 40).toUpperCase().replace(/[^A-Z0-9]/g, '');
    const { rows } = await q('select id, name from groups where invite_code = $1', [code]);
    if (!rows[0]) throw new HttpError(404, 'That invite code is not valid. Ask the group owner for a new link.');
    const count = await q('select count(*)::int as n from memberships where group_id = $1', [rows[0].id]);
    if (count.rows[0].n >= MAX_MEMBERS) throw bad('This group is full.');
    if ((await groupsOf(user.id)).length >= MAX_GROUPS_PER_USER) throw bad('You are in too many groups already.');
    await q("insert into memberships (group_id, user_id, role) values ($1, $2, 'member') on conflict do nothing", [rows[0].id, user.id]);
    const role = await membership(user.id, rows[0].id);
    return { group: { ...rows[0], role } };
  });

  route('GET', '/groups/:gid', async ({ user, params }) => {
    const role = await membership(user.id, params.gid);
    const [group, members, roster, live] = await Promise.all([
      q('select id, name, invite_code from groups where id = $1', [params.gid]),
      q(`select u.id, u.name, u.email, m.role, rp.id as player_id from memberships m join users u on u.id = m.user_id
         left join roster_players rp on rp.group_id = m.group_id and rp.user_id = m.user_id
         where m.group_id = $1 order by m.joined_at`, [params.gid]),
      rosterOf(params.gid),
      q("select id, rev, share_token, created_at from sessions where group_id = $1 and status = 'live'", [params.gid]),
    ]);
    const g = group.rows[0];
    return {
      group: { id: g.id, name: g.name, role, inviteCode: g.invite_code },
      // Emails are only shown to the owner, who needs them to tell accounts apart.
      members: members.rows.map((m) => ({ id: m.id, name: m.name, role: m.role, you: m.id === user.id, playerId: m.player_id, ...(role === 'owner' ? { email: m.email } : {}) })),
      roster,
      live: live.rows[0] ? { id: live.rows[0].id, rev: live.rows[0].rev, shareToken: live.rows[0].share_token, startedAt: live.rows[0].created_at } : null,
    };
  });

  route('PUT', '/groups/:gid', async ({ user, params, body }) => {
    await ownerOnly(user.id, params.gid);
    await q('update groups set name = $1 where id = $2', [text(body.name, 'Group name', 40), params.gid]);
    return { ok: true };
  });

  route('POST', '/groups/:gid/invite', async ({ user, params }) => {
    await ownerOnly(user.id, params.gid);
    const { rows } = await q('update groups set invite_code = $1 where id = $2 returning invite_code', [newCode(), params.gid]);
    return { inviteCode: rows[0].invite_code };
  });

  route('DELETE', '/groups/:gid/members/:uid', async ({ user, params }) => {
    const role = await membership(user.id, params.gid);
    const target = params.uid === 'me' ? user.id : params.uid;
    if (!UUID.test(target)) throw new HttpError(404, 'Member not found.');
    if (target !== user.id && role !== 'owner') throw new HttpError(403, 'Only the group owner can remove members.');
    await tx((db) => detach(db, params.gid, target));
    return { ok: true };
  });

  // No email is ever sent, so the owner is the way back in for a member who forgot a password.
  route('POST', '/groups/:gid/members/:uid/reset-password', async ({ user, params }) => {
    await ownerOnly(user.id, params.gid);
    if (!UUID.test(params.uid) || params.uid === user.id) throw bad('Pick another member.');
    await membership(params.uid, params.gid);
    const temp = newCode(12);
    await q('update users set pass_hash = $1 where id = $2', [await hashPassword(temp), params.uid]);
    await q('delete from auth_tokens where user_id = $1', [params.uid]);
    return { tempPassword: temp };
  });

  route('PUT', '/groups/:gid/roster', async ({ user, params, body }) => {
    const owner = (await membership(user.id, params.gid)) === 'owner';
    const players = Array.isArray(body.players) ? body.players : [];
    const remove = Array.isArray(body.remove) ? body.remove : [];
    if (players.length > MAX_ROSTER || remove.length > MAX_ROSTER) throw bad('Too many players.');
    await tx(async (db) => {
      for (const p of players) {
        const name = text(p?.name, 'Player name', 40);
        const key = keyOf(name);
        const r = rating(p.rating);
        // keep: add the player if missing, never overwrite a saved rating.
        // A player linked to a member has their rating changed only by that member or the owner.
        await db.query(
          `insert into roster_players (group_id, key, name, rating) values ($1, $2, $3, $4)
           on conflict (group_id, key) do update set name = excluded.name,
             rating = case when $5 or excluded.rating is null
               or (roster_players.user_id is not null and roster_players.user_id <> $6 and not $7)
               then roster_players.rating else excluded.rating end`,
          [params.gid, key, name, r, p.keep === true, user.id, owner]);
      }
      for (const key of remove) {
        if (typeof key !== 'string') continue;
        await db.query(
          'delete from roster_players where group_id = $1 and key = $2 and (user_id is null or user_id = $3 or $4)',
          [params.gid, key, user.id, owner]);
      }
      const count = await db.query('select count(*)::int as n from roster_players where group_id = $1', [params.gid]);
      if (count.rows[0].n > MAX_ROSTER) throw bad('The saved players list is full.');
    });
    return { roster: await rosterOf(params.gid) };
  });

  // Rename keeps the player's id, so their history stays in one place.
  route('PUT', '/groups/:gid/roster/:pid', async ({ user, params, body }) => {
    const owner = (await membership(user.id, params.gid)) === 'owner';
    const name = text(body.name, 'Player name', 40);
    const key = keyOf(name);
    await tx(async (db) => {
      const row = await rosterRow(params.gid, params.pid, db);
      if (row.user_id && row.user_id !== user.id && !owner) throw new HttpError(403, 'Only that member or the group owner can rename this player.');
      if (key !== row.key) {
        const clash = await db.query('select 1 from roster_players where group_id = $1 and key = $2', [params.gid, key]);
        if (clash.rowCount) throw new HttpError(409, 'Another saved player already has that name.');
      }
      const aliases = key === row.key ? row.aliases : [...new Set([...row.aliases.filter((a) => a !== key), row.key])];
      await db.query('update roster_players set key = $1, name = $2, aliases = $3 where id = $4', [key, name, aliases, row.id]);
      if (key === row.key) return;
      // Past results recorded under the old name are stamped with the player's id.
      const past = await db.query("select id, record from sessions where group_id = $1 and record is not null for update", [params.gid]);
      for (const s of past.rows) {
        let touched = false;
        for (const p of s.record.players || []) if (!p.pid && p.key === row.key) { p.pid = row.id; touched = true; }
        if (touched) await db.query('update sessions set record = $1 where id = $2', [JSON.stringify(s.record), s.id]);
      }
    });
    return { roster: await rosterOf(params.gid) };
  });

  // A member links themselves to a saved player; the owner can link or unlink anyone.
  route('PUT', '/groups/:gid/roster/:pid/link', async ({ user, params, body }) => {
    const owner = (await membership(user.id, params.gid)) === 'owner';
    const target = body.userId ?? null;
    if (target !== null && (typeof target !== 'string' || !UUID.test(target))) throw bad('Member not found.');
    await tx(async (db) => {
      const row = await rosterRow(params.gid, params.pid, db);
      if (target === null) {
        if (row.user_id && row.user_id !== user.id && !owner) throw new HttpError(403, 'Only that member or the group owner can unlink this player.');
        await db.query('update roster_players set user_id = null where id = $1', [row.id]);
        return;
      }
      if (target !== user.id && !owner) throw new HttpError(403, 'Only the group owner can link other members.');
      if (target !== user.id) await membership(target, params.gid, db);
      if (row.user_id && row.user_id !== target && !owner) throw new HttpError(409, 'This player is already linked to another member. Ask the group owner if that is wrong.');
      await db.query('update roster_players set user_id = null where group_id = $1 and user_id = $2', [params.gid, target]);
      await db.query('update roster_players set user_id = $1 where id = $2', [target, row.id]);
    });
    return { roster: await rosterOf(params.gid) };
  });

  // ---------- history ----------
  route('GET', '/groups/:gid/history', async ({ user, params }) => {
    await membership(user.id, params.gid);
    const { rows } = await q(
      `select id, record from sessions where group_id = $1 and status = 'ended' and record is not null
       order by ended_at desc limit 500`, [params.gid]);
    return { history: rows.reverse().map((r) => ({ ...r.record, sid: r.id })) };
  });

  route('POST', '/groups/:gid/history', async ({ user, params, body }) => {
    await membership(user.id, params.gid);
    const records = Array.isArray(body.records) ? body.records : [];
    if (records.length > MAX_HISTORY_UPLOAD) throw bad('Too many sessions in one upload.');
    let added = 0;
    for (const rec of records) {
      checkRecord(rec);
      const { sid, ...clean } = rec;
      const res = await q(
        `insert into sessions (group_id, status, record, share_token, created_by, ended_at)
         values ($1, 'ended', $2, $3, $4, to_timestamp($5 / 1000.0)) on conflict do nothing`,
        [params.gid, JSON.stringify(clean), newToken(18), user.id, rec.endedAt]);
      added += res.rowCount;
    }
    return { added };
  });

  route('DELETE', '/groups/:gid/history/:sid', async ({ user, params }) => {
    const role = await membership(user.id, params.gid);
    if (params.sid === 'all') {
      if (role !== 'owner') throw new HttpError(403, 'Only the group owner can clear the history.');
      await q("delete from sessions where group_id = $1 and status = 'ended'", [params.gid]);
    } else {
      if (!UUID.test(params.sid)) throw new HttpError(404, 'Session not found.');
      await q("delete from sessions where group_id = $1 and id = $2 and status = 'ended'", [params.gid, params.sid]);
    }
    return { ok: true };
  });

  // ---------- live sessions ----------
  route('POST', '/groups/:gid/sessions', async ({ user, params, body }) => {
    await membership(user.id, params.gid);
    const doc = checkDoc(body.doc);
    const { rows } = await q(
      `insert into sessions (group_id, status, doc, share_token, created_by) values ($1, 'live', $2, $3, $4)
       on conflict do nothing returning *`, [params.gid, JSON.stringify(doc), newToken(18), user.id]);
    if (!rows[0]) {
      const live = await q("select * from sessions where group_id = $1 and status = 'live'", [params.gid]);
      throw new HttpError(409, 'This group already has a session in progress.', { session: live.rows[0] && sessionOut(live.rows[0]) });
    }
    return { status: 201, session: sessionOut(rows[0]) };
  });

  async function loadSession(user, sid, db = pool, lock = false) {
    if (!UUID.test(sid)) throw new HttpError(404, 'Session not found.');
    const { rows } = await db.query(`select * from sessions where id = $1${lock ? ' for update' : ''}`, [sid]);
    if (!rows[0]) throw new HttpError(404, 'Session not found.');
    await membership(user.id, rows[0].group_id, db);
    return rows[0];
  }

  route('GET', '/sessions/:sid', async ({ user, params }) => ({ session: sessionOut(await loadSession(user, params.sid)) }));

  // Scores are small operations addressed by round, court and the four players, so two
  // phones entering different matches never conflict. Last write wins on the same match.
  route('POST', '/sessions/:sid/scores', async ({ user, params, body }) => {
    const ops = Array.isArray(body.ops) ? body.ops : [];
    if (!ops.length || ops.length > 100) throw bad('No scores to save.');
    const out = await tx(async (db) => {
      const s = await loadSession(user, params.sid, db, true);
      if (s.status !== 'live') throw new HttpError(409, 'This session has ended.', { ended: true });
      const doc = s.doc;
      const results = [];
      const applied = [];
      const done = {};
      for (const op of ops) {
        const round = Number.isInteger(op?.r) ? doc.rounds[op.r] : null;
        const match = round && Number.isInteger(op.m) ? round.matches[op.m] : null;
        const valid = match && sameTeam(match.a, op.a) && sameTeam(match.b, op.b) && (op.score === null || isScore(op.score));
        results.push(!!valid);
        if (!valid) continue;
        match.score = op.score;
        applied.push({ r: op.r, m: op.m, score: op.score });
        const complete = round.matches.every((x) => x.score);
        if (complete) { if (!doc.doneAt[op.r]) doc.doneAt[op.r] = Date.now(); } else doc.doneAt[op.r] = null;
        done[op.r] = doc.doneAt[op.r] ?? null;
      }
      if (!applied.length) return { results, rev: s.rev, applied };
      const { rows } = await db.query('update sessions set doc = $1, rev = rev + 1 where id = $2 returning rev', [JSON.stringify(doc), s.id]);
      return { results, rev: rows[0].rev, applied, done };
    });
    if (out.applied.length) publish(params.sid, { type: 'scores', rev: out.rev, ops: out.applied, doneAt: out.done });
    return { results: out.results, rev: out.rev, doneAt: out.done || {} };
  });

  // Structural changes (re-plan, re-balance, start) replace the plan and must be based on the latest revision.
  route('PUT', '/sessions/:sid', async ({ user, params, body }) => {
    const doc = checkDoc(body.doc);
    const rev = await tx(async (db) => {
      const s = await loadSession(user, params.sid, db, true);
      if (s.status !== 'live') throw new HttpError(409, 'This session has ended.', { ended: true });
      if (s.rev !== body.rev) throw new HttpError(409, 'Someone else changed the session first.', { session: sessionOut(s) });
      const { rows } = await db.query('update sessions set doc = $1, rev = rev + 1 where id = $2 returning rev', [JSON.stringify(doc), s.id]);
      return rows[0].rev;
    });
    publish(params.sid, { type: 'doc', rev });
    return { rev };
  });

  route('POST', '/sessions/:sid/end', async ({ user, params, body }) => {
    const record = body.record === null || body.record === undefined ? null : checkRecord(body.record);
    await tx(async (db) => {
      const s = await loadSession(user, params.sid, db, true);
      if (s.status !== 'live') throw new HttpError(409, 'This session has already ended.', { ended: true });
      if (s.rev !== body.rev) throw new HttpError(409, 'Someone else changed the session first.', { session: sessionOut(s) });
      // Nothing scored: nothing worth keeping.
      if (!record) await db.query('delete from sessions where id = $1', [s.id]);
      else await db.query("update sessions set status = 'ended', record = $1, rev = rev + 1, ended_at = now() where id = $2", [JSON.stringify(record), s.id]);
    });
    publish(params.sid, { type: 'ended' });
    closeChannel(params.sid);
    return { ok: true };
  });

  route('GET', '/sessions/:sid/events', async ({ user, params, req, res }) => {
    const s = await loadSession(user, params.sid);
    subscribe(s.id, req, res, cors(req));
  }, { raw: true });

  // ---------- public read-only view ----------
  async function byShareToken(token) {
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) throw new HttpError(404, 'This link is not valid.');
    const { rows } = await q(
      'select s.*, g.name as group_name from sessions s join groups g on g.id = s.group_id where s.share_token = $1', [token]);
    if (!rows[0] || !rows[0].doc) throw new HttpError(404, 'This link is not valid any more.');
    return rows[0];
  }
  route('GET', '/watch/:token', async ({ params }) => {
    const s = await byShareToken(params.token);
    return { session: { status: s.status, rev: s.rev, doc: s.doc, groupName: s.group_name } };
  }, { auth: false });
  route('GET', '/watch/:token/events', async ({ params, req, res }) => {
    const s = await byShareToken(params.token);
    if (s.status !== 'live') throw new HttpError(409, 'This session has ended.', { ended: true });
    subscribe(s.id, req, res, cors(req));
  }, { auth: false, raw: true });

  // ---------- plumbing ----------
  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) { reject(new HttpError(413, 'Request is too large.')); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => {
        if (!size) return resolve({});
        try {
          const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (!isObj(v)) throw new Error('not an object');
          resolve(v);
        } catch { reject(bad('Request body must be JSON.')); }
      });
      req.on('error', reject);
    });
  }

  function send(req, res, status, payload) {
    if (res.headersSent) return;
    const body = JSON.stringify(payload);
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...cors(req),
    });
    res.end(body);
  }

  return async function handle(req, res) {
    try {
      const url = new URL(req.url, 'http://x');
      const path = url.pathname.replace(/\/+$/, '') || '/';
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          ...cors(req),
          'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
          'access-control-allow-headers': 'authorization, content-type',
          'access-control-max-age': '86400',
        });
        return res.end();
      }
      let match = null;
      let found = null;
      for (const r of routes) {
        const m = r.rx.exec(path);
        if (!m) continue;
        found = found || r;
        if (r.method === req.method) { match = { r, m }; break; }
      }
      if (!match) throw new HttpError(found ? 405 : 404, found ? 'Method not allowed.' : 'Not found.');
      const { r, m } = match;
      const params = Object.fromEntries(r.names.map((n, i) => [n, decodeURIComponent(m[i + 1])]));
      const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
      const user = r.auth ? await userFromRequest(req) : null;
      if (r.auth && !user) throw new HttpError(401, 'Please sign in again.');
      const write = req.method !== 'GET';
      if (write && user && !limiter.take(`w:${user.id}`, L.writesPerUser, MIN)) throw new HttpError(429, 'Too many requests. Slow down a little.');
      const body = write ? await readBody(req) : {};
      const out = await r.handler({ req, res, params, body, user, ip });
      if (r.raw) return undefined;
      const { status = 200, ...payload } = out || {};
      return send(req, res, status, payload);
    } catch (err) {
      if (err instanceof HttpError) return send(req, res, err.status, { error: err.message, ...err.extra });
      if (err instanceof URIError) return send(req, res, 400, { error: 'Bad request.' });
      console.error('unhandled', err);
      return send(req, res, 500, { error: 'Something went wrong on the server.' });
    }
  };
}
