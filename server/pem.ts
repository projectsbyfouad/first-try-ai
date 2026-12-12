/**
 * Helpers for loading PEM trust anchors from environment variables used by
 * managed Postgres and Redis TLS endpoints (for example Railway attachments).
 */
import { existsSync, readFileSync } from "node:fs";

/** Inline PEM wins; otherwise read DATABASE_SSL_CA_FILE when present. */
export function loadDatabaseCaPem(): string | undefined {
  const inline = process.env.DATABASE_SSL_CA?.trim();
  if (inline) return inline.replace(/\\n/g, "\n");
  const file = process.env.DATABASE_SSL_CA_FILE?.trim();
  if (file && existsSync(file)) return readFileSync(file, "utf8");
  return undefined;
}

/** Inline PEM wins; otherwise read REDIS_SSL_CA_FILE when present. */
export function loadRedisCaPem(): string | undefined {
  const inline = process.env.REDIS_SSL_CA?.trim();
  if (inline) return inline.replace(/\\n/g, "\n");
  const file = process.env.REDIS_SSL_CA_FILE?.trim();
  if (file && existsSync(file)) return readFileSync(file, "utf8");
  return undefined;
}