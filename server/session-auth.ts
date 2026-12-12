/**
 * Password-gated deployments sign session cookies with HMAC-SHA256 using a secret
 * that is independent of APP_PASSWORD. The secret is read from SESSION_SECRET or
 * auto-created on the persistent volume so Railway template users only set
 * APP_PASSWORD. Transport security still prefers post-quantum hybrid TLS in
 * server/tls.ts.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "./config.ts";
import { filesRoot } from "./storage.ts";

const SESSION_HMAC_ALG = "sha256";
const SESSION_SECRET_BYTES = 32;
const SESSION_SECRET_FILE = path.join(".secrets", "session-hmac.key");

let hmacKey: Buffer | undefined;

async function loadOrCreateHmacKey(): Promise<Buffer> {
  const fromEnv = config.sessionSecretHex;
  if (fromEnv) {
    if (!/^[0-9a-f]{64}$/i.test(fromEnv)) {
      throw new Error("SESSION_SECRET must be 64 hexadecimal characters (32 bytes).");
    }
    return Buffer.from(fromEnv, "hex");
  }

  const secretPath = path.join(filesRoot(), SESSION_SECRET_FILE);
  const secretDir = path.dirname(secretPath);
  try {
    const existing = await readFile(secretPath);
    if (existing.length === SESSION_SECRET_BYTES) return existing;
    throw new Error(
      `Invalid session secret at ${secretPath} (expected ${SESSION_SECRET_BYTES} bytes). Delete the file to regenerate.`
    );
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && err.code !== "ENOENT") {
      throw err;
    }
  }

  await mkdir(secretDir, { recursive: true, mode: 0o700 });
  const key = randomBytes(SESSION_SECRET_BYTES);
  await writeFile(secretPath, key, { mode: 0o600 });
  console.log("Created session HMAC key on volume (.secrets/session-hmac.key).");
  return key;
}

/**
 * Loads cookie signing material after the image volume exists. Skipped when the
 * app is intentionally public (no APP_PASSWORD).
 */
export async function initSessionAuth(): Promise<void> {
  if (!config.appPassword) {
    hmacKey = undefined;
    return;
  }
  hmacKey = await loadOrCreateHmacKey();
}

function sessionMac(timestamp: string): Buffer {
  if (!hmacKey) throw new Error("Session auth is not initialized.");
  return createHmac(SESSION_HMAC_ALG, hmacKey).update(`first-try-ai-session:${timestamp}`).digest();
}

export function signSessionTimestamp(timestamp: string): string {
  return sessionMac(timestamp).toString("hex");
}

export function verifySessionTimestamp(timestamp: string, signatureHex: string): boolean {
  if (!hmacKey || !SESSION_SIGNATURE_PATTERN.test(signatureHex)) return false;
  const expected = sessionMac(timestamp);
  const received = Buffer.from(signatureHex, "hex");
  if (received.length !== expected.length) return false;
  return timingSafeEqual(expected, received);
}

/** Hex-encoded HMAC-SHA256 digest for the session cookie suffix. */
export const SESSION_SIGNATURE_PATTERN = /^[a-f0-9]{64}$/;