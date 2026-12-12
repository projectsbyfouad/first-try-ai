/**
 * Generates an ML-DSA-44 secret key for session cookie signing. Print the hex
 * secret for SESSION_ML_DSA_SECRET_KEY in Railway or `.env` (never commit it).
 */
import { randomBytes } from "node:crypto";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";

const { secretKey, publicKey } = ml_dsa44.keygen(randomBytes(32));

console.log("# ML-DSA-44 session signing key (FIPS 204, category 2)");
console.log(`SESSION_ML_DSA_SECRET_KEY=${Buffer.from(secretKey).toString("hex")}`);
console.log(`# Public key (optional audit reference): ${Buffer.from(publicKey).toString("hex")}`);