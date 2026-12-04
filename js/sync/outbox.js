// Scores waiting to reach the server. Survives a reload, so a result typed with
// no signal at the court is sent when the connection returns.
const KEY = 'padel-outbox-v1';

function read() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(v) ? v : [];
  } catch { return []; }
}
function write(ops) {
  try { localStorage.setItem(KEY, JSON.stringify(ops)); } catch { /* kept in memory for this visit */ }
}

let ops = read();
const same = (x, y) => x.sid === y.sid && x.r === y.r && x.m === y.m;

export const outbox = {
  // One pending operation per match: a newer score replaces the older one.
  add(op) { ops = ops.filter((x) => !same(x, op)); ops.push(op); write(ops); },
  for(sid) { return ops.filter((x) => x.sid === sid); },
  has(sid, r, m) { return ops.some((x) => x.sid === sid && x.r === r && x.m === m); },
  // Drop exactly the operations that were sent (not newer ones typed meanwhile).
  done(sent) { ops = ops.filter((x) => !sent.includes(x)); write(ops); },
  clear(sid) { ops = ops.filter((x) => x.sid !== sid); write(ops); },
  count(sid) { return ops.filter((x) => x.sid === sid).length; },
};
