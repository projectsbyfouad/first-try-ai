/**
 * Central TLS policy for outbound connections (provider APIs, Postgres, Redis).
 * Prefers hybrid post-quantum key exchange (X25519MLKEM768) per NIST migration
 * guidance, with NIST P-384 as a classical stopgap—not P-256 or RSA below 3072.
 */
import tls from "node:tls";
import type { ConnectionOptions } from "node:tls";
import type { Dispatcher } from "undici";
import { Agent, EnvHttpProxyAgent } from "undici";

/** TLS 1.3 only so obsolete TLS-1.2 classical KEX suites cannot be negotiated. */
export const TLS_MIN_VERSION = "TLSv1.3" as const;

/**
 * Default group order: hybrid ML-KEM first, then P-384 stopgap. Pure X25519 is
 * omitted so peers must offer PQ hybrid or P-384; override via TLS_GROUPS when
 * a dependency still requires X25519-only endpoints during transition.
 */
export const DEFAULT_TLS_GROUPS = "X25519MLKEM768:P-384";

function resolvedGroups(): string {
  const fromEnv = process.env.TLS_GROUPS?.trim();
  return fromEnv && fromEnv.length > 0 ? fromEnv : DEFAULT_TLS_GROUPS;
}

/**
 * Node/OpenSSL connect options shared by pg, ioredis, and undici-backed fetch.
 * Callers merge verification options (ca, rejectUnauthorized) on top.
 */
export function tlsConnectOptions(extra?: ConnectionOptions): ConnectionOptions {
  return {
    minVersion: TLS_MIN_VERSION,
    maxVersion: "TLSv1.3",
    groups: resolvedGroups(),
    ...extra,
  };
}

let undiciDispatcher: Dispatcher | undefined;

/**
 * One undici Agent per process so provider throttling reuses PQ-preferring TLS
 * sessions instead of negotiating independently on every outbound request.
 */
export function outboundDispatcher(): Dispatcher {
  if (!undiciDispatcher) {
    const connect = tlsConnectOptions();
    undiciDispatcher =
      typeof process !== "undefined" && process.env.HTTP_PROXY
        ? new EnvHttpProxyAgent({ connect })
        : new Agent({ connect });
  }
  return undiciDispatcher;
}

/**
 * Verifies the runtime OpenSSL build accepts our group list at startup, so
 * misconfigured containers fail fast instead of silently falling back later.
 */
export function assertTlsGroupsSupported(): void {
  const groups = resolvedGroups();
  try {
    tls.createSecureContext({ minVersion: TLS_MIN_VERSION, groups });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(
      `TLS_GROUPS are not supported by this Node/OpenSSL build (${groups}): ${message}. ` +
        `Use Node 22+ with OpenSSL 3.5+ or set TLS_GROUPS to classical stopgaps (e.g. P-384).`
    );
  }
}