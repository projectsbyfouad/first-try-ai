import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("ML-DSA session signing", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.resetModules();
    process.env = { ...originalEnv, APP_PASSWORD: "test-password", NODE_ENV: "test" };
    delete process.env.SESSION_ML_DSA_SECRET_KEY;
    delete process.env.RAILWAY_ENVIRONMENT;
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("signs and verifies session timestamps", async () => {
    const mod = await import("./session-signing.ts");
    mod.initSessionSigning();
    const ts = "1700000000";
    const sig = mod.signSessionTimestamp(ts);
    expect(mod.SESSION_SIGNATURE_PATTERN.test(sig)).toBe(true);
    expect(mod.verifySessionTimestamp(ts, sig)).toBe(true);
    expect(mod.verifySessionTimestamp(ts, sig.slice(0, -2) + "xx")).toBe(false);
  });
});