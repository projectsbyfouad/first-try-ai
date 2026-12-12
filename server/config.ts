import "dotenv/config";

// Environment parsing is centralized so invalid provider choices fail at
// startup when keys exist; missing keys enable read-only mode instead of exit.
function num(name: string, fallback: number) {
  const raw = process.env[name];
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function textProvider(): "google" | "openai" {
  const raw = (process.env.TEXT_PROVIDER ?? "google").trim().toLowerCase();
  if (raw === "openai") return "openai";
  if (raw === "google" || raw === "gemini") return "google";
  throw new Error('TEXT_PROVIDER must be "google" or "openai"');
}

// Resolve deployment aliases and defaults once; downstream services consume a
// normalized configuration instead of reading environment variables ad hoc.
export const config = {
  port: num("PORT", 3000),
  databaseUrl: process.env.DATABASE_URL ?? "",
  redisUrl: process.env.REDIS_URL ?? process.env.REDIS_PRIVATE_URL ?? "",
  volumePath: process.env.RAILWAY_VOLUME_MOUNT_PATH ?? process.env.VOLUME_PATH ?? "./data",
  appPassword: process.env.APP_PASSWORD ?? "",
  /** Optional 32-byte session HMAC secret (hex). When unset, a key is stored on the volume. */
  sessionSecretHex: process.env.SESSION_SECRET?.trim() ?? "",
  textProvider: textProvider(),
  openaiApiKey: process.env.OPENAI_API_KEY?.trim() ?? "",
  geminiApiKey:
    process.env.GEMINI_API_KEY?.trim() ||
    process.env.GOOGLE_API_KEY?.trim() ||
    process.env.GOOGLE_GEMINI_API_KEY?.trim() ||
    "",
  rates: {
    openai: num("OPENAI_RPM", 20),
    gemini: num("GEMINI_RPM", 20),
  },
};

export const hasOpenai = Boolean(config.openaiApiKey);
export const hasGemini = Boolean(config.geminiApiKey);
