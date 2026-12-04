// Live updates over Server-Sent Events, one channel per session.
const channels = new Map();
const MAX_PER_CHANNEL = 200;

export function subscribe(sessionId, req, res, corsHeaders) {
  let set = channels.get(sessionId);
  if (!set) { set = new Set(); channels.set(sessionId, set); }
  if (set.size >= MAX_PER_CHANNEL) {
    res.writeHead(503, { 'content-type': 'application/json', ...corsHeaders });
    res.end('{"error":"Too many viewers on this session right now."}');
    return;
  }
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
    ...corsHeaders,
  });
  res.write('retry: 3000\n\n');
  set.add(res);
  const beat = setInterval(() => res.write(': ping\n\n'), 20000);
  beat.unref?.();
  req.on('close', () => {
    clearInterval(beat);
    set.delete(res);
    if (!set.size) channels.delete(sessionId);
  });
}

export function publish(sessionId, event) {
  const set = channels.get(sessionId);
  if (!set) return;
  const frame = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of set) res.write(frame);
}

export function closeChannel(sessionId) {
  const set = channels.get(sessionId);
  if (!set) return;
  for (const res of set) res.end();
  channels.delete(sessionId);
}

export const viewers = (sessionId) => channels.get(sessionId)?.size ?? 0;
