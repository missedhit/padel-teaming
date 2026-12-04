import http from 'node:http';
import { createPool, migrate } from './db.js';
import { createApp } from './app.js';

const { DATABASE_URL, PORT = 3000, ALLOWED_ORIGINS = 'https://missedhit.github.io' } = process.env;
if (!DATABASE_URL) { console.error('DATABASE_URL is not set'); process.exit(1); }

const pool = createPool(DATABASE_URL);
await migrate(pool);
const app = createApp({ pool, origins: ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean) });
const server = http.createServer(app);
server.keepAliveTimeout = 65000;
server.listen(PORT, '::', () => console.log(`padel-planner api listening on ${PORT}`));

// Sessions unused for 90 days are signed out.
const sweep = () => pool.query("delete from auth_tokens where last_used_at < now() - interval '90 days'").catch(() => {});
sweep();
setInterval(sweep, 6 * 60 * 60 * 1000).unref();

process.on('SIGTERM', () => { server.close(() => pool.end().then(() => process.exit(0))); setTimeout(() => process.exit(0), 5000).unref(); });
