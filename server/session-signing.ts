/**
 * Session cookies are signed with ML-DSA-44 (FIPS 204) instead of HMAC so
 * authentication uses a post-quantum signature scheme. ML-DSA-65 signatures do
 * not fit browser cookie size limits; category-2 (ML-DSA-44) is used instead.
 */
import { createHash } from "node:crypto";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { config } from "./config.ts";

const encoder = new TextEncoder();
/** ML-DSA-44 (category 2) key and signature sizes from FIPS 204. */
const ML_DSA44_SECRET_KEY_BYTES = 2560;
const ML_DSA44_SIGNATURE_BYTES = 2420;

let secretKey: Uint8Array | undefined;
let publicKey: Uint8Array | undefined;

function hexToBytes(hex: string): Uint8Array {
  if (!/^[0-9a-f]+$/i.test(hex) || hex.length % 2 !== 0) {
    throw new Error("SESSION_ML_DSA_SECRET_KEY must be even-length hexadecimal.");
  }
  return new Uint8Array(Buffer.from(hex, "hex"));
}

/**
 * Loads or derives the ML-DSA keypair once per process. Production must set
 * SESSION_ML_DSA_SECRET_KEY from scripts/generate-session-ml-dsa-key.ts.
 */
export function initSessionSigning(): void {
  if (!config.appPassword) {
    secretKey = undefined;
    publicKey = undefined;
    return;
  }

  if (config.sessionMlDsaSecretKeyHex) {
    const sk = hexToBytes(config.sessionMlDsaSecretKeyHex);
    if (sk.length !== ML_DSA44_SECRET_KEY_BYTES) {
      throw new Error(
        `SESSION_ML_DSA_SECRET_KEY must be ${ML_DSA44_SECRET_KEY_BYTES} bytes (${ML_DSA44_SECRET_KEY_BYTES * 2} hex chars).`
      );
    }
    secretKey = sk;
    publicKey = ml_dsa44.getPublicKey(sk);
    return;
  }

  // Local-only fallback: deterministic key from the app password so developers
  // are not forced to generate keys for every `.env`, but production must set an
  // explicit SESSION_ML_DSA_SECRET_KEY.
  if (process.env.NODE_ENV === "production" || process.env.RAILWAY_ENVIRONMENT) {
    throw new Error(
      "APP_PASSWORD is set but SESSION_ML_DSA_SECRET_KEY is missing. " +
        "Run: npm run pq:generate-session-key"
    );
  }

  const seed = new Uint8Array(
    createHash("sha512").update("first-try-ai-ml-dsa-dev:").update(config.appPassword).digest().subarray(0, 32)
  );
  const kp = ml_dsa44.keygen(seed);
  secretKey = kp.secretKey;
  publicKey = kp.publicKey;
  console.warn(
    "Using deterministic dev ML-DSA session key; set SESSION_ML_DSA_SECRET_KEY for production."
  );
}

export function sessionMessage(timestamp: string): Uint8Array {
  return encoder.encode(`first-try-ai-session:${timestamp}`);
}

export function signSessionTimestamp(timestamp: string): string {
  if (!secretKey) {
    throw new Error("Session signing is not initialized.");
  }
  const sig = ml_dsa44.sign(sessionMessage(timestamp), secretKey);
  return Buffer.from(sig).toString("base64url");
}

export function verifySessionTimestamp(timestamp: string, signatureBase64Url: string): boolean {
  if (!publicKey) return false;
  let sig: Uint8Array;
  try {
    sig = new Uint8Array(Buffer.from(signatureBase64Url, "base64url"));
  } catch {
    return false;
  }
  if (sig.length !== ML_DSA44_SIGNATURE_BYTES) return false;
  return ml_dsa44.verify(sig, sessionMessage(timestamp), publicKey);
}

/** Base64url ML-DSA-44 signatures are ~3.2k characters. */
export const SESSION_SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{2000,4000}$/;