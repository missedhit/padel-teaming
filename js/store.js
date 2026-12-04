// Persistence (localStorage) and share-link encoding. Everything stays on the device.
const KEY = 'padel-planner-v1';

export function defaultState() {
  return {
    v: 1,
    screen: 'setup',
    setup: {
      minMinutes: 120,
      maxMinutes: 150,
      courts: 1,
      pace: 'normal',
      warmup: 5,
      nextId: 5,
      players: [1, 2, 3, 4].map((i) => ({ id: `p${i}`, name: '', rating: '' })),
    },
    plan: null,
  };
}

export function load() {
  try {
    const raw = localStorage.getItem(KEY);
    const state = raw ? JSON.parse(raw) : null;
    return state && state.v === 1 && state.setup ? state : null;
  } catch {
    return null;
  }
}

export function save(state) {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    // Private mode or storage full: the app still works for this visit.
  }
}

function toBase64Url(bytes) {
  let bin = '';
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str) {
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function pipe(bytes, stream) {
  const out = new Blob([bytes]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(out).arrayBuffer());
}

// Returns the URL fragment for a share link: "z=..." (compressed) where the
// browser supports it, otherwise "s=..." (plain).
export async function encodeShare(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  if (typeof CompressionStream === 'function') {
    try {
      return `z=${toBase64Url(await pipe(bytes, new CompressionStream('deflate-raw')))}`;
    } catch {
      // fall through to the plain form
    }
  }
  return `s=${toBase64Url(bytes)}`;
}

export async function decodeShare(fragment) {
  try {
    const m = fragment.match(/^#?([sz])=(.+)$/);
    if (!m) return null;
    let bytes = fromBase64Url(m[2]);
    if (m[1] === 'z') bytes = await pipe(bytes, new DecompressionStream('deflate-raw'));
    const state = JSON.parse(new TextDecoder().decode(bytes));
    return state && state.v === 1 && state.setup ? state : null;
  } catch {
    return null;
  }
}

// ---------- library: saved players and past sessions ----------
// Kept under its own key so starting a new session or opening a shared link never touches it.
const LIBRARY_KEY = 'padel-library-v1';
const MAX_SESSIONS = 60;

export function loadLibrary(key = LIBRARY_KEY) {
  try {
    const lib = JSON.parse(localStorage.getItem(key) || 'null');
    if (lib && Array.isArray(lib.roster) && Array.isArray(lib.history)) return lib;
  } catch {
    // fall through to an empty library
  }
  return { roster: [], history: [] };
}

export function saveLibrary(lib, key = LIBRARY_KEY) {
  try {
    // The phone's own history is capped; a group's history is owned by the server.
    if (key === LIBRARY_KEY) lib.history = lib.history.slice(-MAX_SESSIONS);
    localStorage.setItem(key, JSON.stringify(lib));
  } catch {
    // storage unavailable: the library lasts for this visit only
  }
}
