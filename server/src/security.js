// Password hashing, tokens and rate limiting. Node built-ins only.
import { scrypt, randomBytes, timingSafeEqual, createHash } from 'node:crypto';

const N = 16384;
const KEYLEN = 64;

const derive = (password, salt) => new Promise((resolve, reject) => {
  scrypt(password, salt, KEYLEN, { N, r: 8, p: 1 }, (err, key) => (err ? reject(err) : resolve(key)));
});

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await derive(password, salt);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  const [scheme, salt, hash] = String(stored).split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const want = Buffer.from(hash, 'base64');
  const got = await derive(password, Buffer.from(salt, 'base64'));
  return want.length === got.length && timingSafeEqual(want, got);
}

// Compared against when the email is unknown, so both paths take the same time.
export const DUMMY_HASH = await hashPassword(randomBytes(12).toString('hex'));

export const newToken = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const hashToken = (token) => createHash('sha256').update(String(token)).digest('hex');

// Short code people can read out loud: no 0/O, 1/I/L.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function newCode(length = 10) {
  const bytes = randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}

// Fixed-window counter held in memory. Enough for one small server process.
export function createLimiter() {
  const hits = new Map();
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
  }, 60000);
  sweep.unref();
  return {
    // Returns true if the action is allowed, and counts it.
    take(key, max, windowMs) {
      const now = Date.now();
      let row = hits.get(key);
      if (!row || row.resetAt <= now) { row = { count: 0, resetAt: now + windowMs }; hits.set(key, row); }
      row.count += 1;
      return row.count <= max;
    },
    blocked(key, max) {
      const row = hits.get(key);
      return !!row && row.resetAt > Date.now() && row.count >= max;
    },
    clear(key) { hits.delete(key); },
  };
}
