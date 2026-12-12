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

/**
 * Railway Postgres and Redis use private CAs that are not in the public trust
 * store. Default to tls encryption without hostname verification unless a PEM
 * anchor is configured (postgres-ssl verify-full) or an env override is set.
 */
export function rejectUnauthorizedForManagedTls(
  ca: string | undefined,
  overrideEnvName: string
): boolean {
  const raw = process.env[overrideEnvName]?.trim().toLowerCase();
  if (raw === "true") return true;
  if (raw === "false") return false;
  return Boolean(ca);
}