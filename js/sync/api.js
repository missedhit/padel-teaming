// Thin wrapper around fetch for the API, plus a Server-Sent Events reader that
// can send the sign-in token in a header (the built-in EventSource cannot).
import { API } from '../config.js';

export class ApiError extends Error {
  constructor(status, message, data = {}) { super(message); this.status = status; this.data = data; }
  get offline() { return this.status === 0; }
}

export async function request(method, path, { body, token, timeout = 12000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  let res;
  try {
    res = await fetch(API + path, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
      cache: 'no-store',
    });
  } catch {
    throw new ApiError(0, 'No connection to the server.');
  } finally {
    clearTimeout(timer);
  }
  let data = {};
  try { data = await res.json(); } catch { /* empty or not JSON */ }
  if (!res.ok) throw new ApiError(res.status, data.error || 'The server could not handle that.', data);
  return data;
}

// Keeps a live stream open and reconnects with a growing pause.
// onOpen runs on every (re)connect: the caller refetches the latest state there.
// onFatal runs when the server refuses the stream (signed out, ended, removed).
export function liveStream(path, { token, onEvent, onOpen, onFatal, onStatus = () => {} }) {
  let closed = false;
  let ctrl = null;
  let retry = 1000;
  let timer = null;
  let lastData = 0;

  async function run() {
    if (closed) return;
    ctrl = new AbortController();
    try {
      const res = await fetch(API + path, {
        headers: { accept: 'text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        signal: ctrl.signal,
        cache: 'no-store',
      });
      if (!res.ok || !res.body) {
        let data = {};
        try { data = await res.json(); } catch { /* ignore */ }
        if ([401, 403, 404, 409].includes(res.status)) { closed = true; onFatal(res.status, data); return; }
        throw new Error('stream refused');
      }
      retry = 1000;
      lastData = Date.now();
      onStatus(true);
      onOpen();
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        lastData = Date.now();
        buffer += decoder.decode(value, { stream: true });
        let at;
        while ((at = buffer.indexOf('\n\n')) >= 0) {
          const frame = buffer.slice(0, at);
          buffer = buffer.slice(at + 2);
          for (const line of frame.split('\n')) {
            if (!line.startsWith('data: ')) continue;
            try { onEvent(JSON.parse(line.slice(6))); } catch { /* ignore a broken frame */ }
          }
        }
      }
    } catch {
      // dropped connection: fall through to the reconnect
    }
    if (closed) return;
    onStatus(false);
    timer = setTimeout(run, retry);
    retry = Math.min(15000, retry * 2);
  }

  // The server pings every 20 s. Silence for 45 s means the connection is dead
  // even if the browser has not noticed (common after a phone wakes up).
  const watchdog = setInterval(() => {
    if (!closed && lastData && Date.now() - lastData > 45000) { lastData = 0; ctrl?.abort(); }
  }, 10000);

  run();
  return {
    close() { closed = true; clearTimeout(timer); clearInterval(watchdog); ctrl?.abort(); },
    // Reconnect right away (page became visible, network came back).
    kick() {
      if (closed) return;
      if (lastData && Date.now() - lastData < 25000) return;
      clearTimeout(timer);
      retry = 1000;
      lastData = 0;
      ctrl?.abort();
      timer = setTimeout(run, 50);
    },
  };
}
