import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { config } from "./config.ts";
import { loadDatabaseCaPem, rejectUnauthorizedForManagedTls } from "./pem.ts";
import { tlsConnectOptions } from "./tls.ts";

// Keep one bounded connection pool for API requests. TLS is skipped only for
// local PostgreSQL so development works without certificates; remote pools use
// TLS 1.3 with PQ-preferring groups. Verify the server cert when DATABASE_SSL_CA is set.
function isLocalDatabase(url: string): boolean {
  return /localhost|127\.0\.0\.1/.test(url);
}

function postgresSsl(url: string): false | pg.ConnectionConfig["ssl"] {
  if (isLocalDatabase(url)) return false;

  const ca = loadDatabaseCaPem();
  const rejectUnauthorized = rejectUnauthorizedForManagedTls(ca, "DATABASE_SSL_REJECT_UNAUTHORIZED");
  return {
    ...tlsConnectOptions({
      rejectUnauthorized,
      ...(ca ? { ca } : {}),
    }),
  };
}

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  ssl: postgresSsl(config.databaseUrl),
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