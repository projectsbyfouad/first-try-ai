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

// Idle clients in the pool emit 'error' when Postgres drops or restarts a
// connection. Logging prevents an unhandled EventEmitter error from crashing
// the server; pg automatically replaces the broken client on the next checkout.
pool.on("error", (err) => {
  console.error("Unexpected PostgreSQL pool error:", err);
});

/**
 * Execute a callback inside a PostgreSQL transaction with safe rollback and
 * connection release. If ROLLBACK itself fails (for example after a dropped
 * socket), the client is destroyed instead of returned to the pool in an
 * unknown transaction state.
 */
export async function withTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let destroyClient = false;
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      destroyClient = true;
    }
    throw err;
  } finally {
    client.release(destroyClient);
  }
}

// Stable 64-bit advisory lock key scoped to schema migration so concurrent
// replicas starting at the same time serialize DDL instead of racing on
// PostgreSQL's CREATE TABLE IF NOT EXISTS catalog inserts.
const MIGRATION_LOCK_KEY = "7249183651024839";

export async function migrate() {
  // Apply the idempotent schema at startup from the server module's own
  // location, rather than relying on the process working directory.
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const sql = await readFile(path.join(dir, "schema.sql"), "utf8");
  await withTransaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [MIGRATION_LOCK_KEY]);
    await client.query(sql);
  });
}

export async function pingDb() {
  // A minimal query makes health checks verify a live database connection,
  // not just that the server process is responding.
  await pool.query("SELECT 1");
}