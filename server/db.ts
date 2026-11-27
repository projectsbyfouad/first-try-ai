import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { config } from "./config.ts";

// Keep one bounded connection pool for API requests. TLS is skipped only for
// local PostgreSQL so development works without certificates.
const ssl = /localhost|127\.0\.0\.1/.test(config.databaseUrl)
  ? false
  : { rejectUnauthorized: false };

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  ssl,
  max: 8,
});

export async function migrate() {
  // Apply the idempotent schema at startup from the server module's own
  // location, rather than relying on the process working directory.
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const sql = await readFile(path.join(dir, "schema.sql"), "utf8");
  await pool.query(sql);
}

export async function pingDb() {
  // A minimal query makes health checks verify a live database connection,
  // not just that the server process is responding.
  await pool.query("SELECT 1");
}
