import fs from 'node:fs';
import pg from 'pg';

export function createPool(connectionString) {
  const local = /localhost|127\.0\.0\.1|\.railway\.internal/.test(connectionString);
  return new pg.Pool({ connectionString, max: 10, ssl: local ? false : { rejectUnauthorized: false } });
}

export async function migrate(pool) {
  const sql = fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
  await pool.query(sql);
}
