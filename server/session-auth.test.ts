import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("session HMAC auth", () => {
  const originalEnv = { ...process.env };
  let volumeDir: string;

  beforeEach(async () => {
    vi.resetModules();
    volumeDir = await fs.mkdtemp(path.join(os.tmpdir(), "ftai-session-"));
    process.env = {
      ...originalEnv,
      APP_PASSWORD: "test-password",
      VOLUME_PATH: volumeDir,
      NODE_ENV: "test",
    };
    delete process.env.SESSION_SECRET;
    delete process.env.SESSION_ML_DSA_SECRET_KEY;
  });

  afterEach(async () => {
    process.env = originalEnv;
    await fs.rm(volumeDir, { recursive: true, force: true });
  });

  it("signs and verifies session timestamps using a volume-backed secret", async () => {
    const mod = await import("./session-auth.ts");
    await mod.initSessionAuth();
    const ts = "1700000000";
    const sig = mod.signSessionTimestamp(ts);
    expect(mod.SESSION_SIGNATURE_PATTERN.test(sig)).toBe(true);
    expect(mod.verifySessionTimestamp(ts, sig)).toBe(true);
    expect(mod.verifySessionTimestamp(ts, `${sig.slice(0, -2)}00`)).toBe(false);
  });
});