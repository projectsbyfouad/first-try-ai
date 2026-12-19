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

  it("throws instead of overwriting a corrupted session secret file", async () => {
    const secretPath = path.join(volumeDir, ".secrets", "session-hmac.key");
    await fs.mkdir(path.dirname(secretPath), { recursive: true });
    await fs.writeFile(secretPath, Buffer.from("too-short"));

    const mod = await import("./session-auth.ts");
    await expect(mod.initSessionAuth()).rejects.toThrow(/Invalid session secret/);
    const after = await fs.readFile(secretPath);
    expect(after.toString()).toBe("too-short");
  });

  it("converges on one key when multiple startups race to create the secret", async () => {
    const [modA, modB] = await Promise.all([
      import("./session-auth.ts"),
      (async () => {
        vi.resetModules();
        return import("./session-auth.ts");
      })(),
    ]);
    await Promise.all([modA.initSessionAuth(), modB.initSessionAuth()]);

    const ts = "1700000000";
    const sigFromA = modA.signSessionTimestamp(ts);
    expect(modB.verifySessionTimestamp(ts, sigFromA)).toBe(true);
  });
});