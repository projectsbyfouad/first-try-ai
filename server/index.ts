import express from "express";
import cors from "cors";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config, hasGemini, hasOpenai } from "./config.ts";
import { migrate, pingDb, pool } from "./db.ts";
import { IMAGE_MODELS } from "./models.ts";
import { pingRedis } from "./redis.ts";
import { ensureVolume, filesRoot } from "./storage.ts";

const app = express();
app.use(cors());
app.use(express.json({ limit: "2mb" }));

app.get("/health", async (_req, res) => {
  try {
    await pingDb();
    await pingRedis();
    res.json({
      ok: true,
      postgres: true,
      redis: true,
      volume: filesRoot(),
      textProvider: config.textProvider,
      openai: hasOpenai,
      google: hasGemini,
    });
  } catch (err) {
    res.status(503).json({
      ok: false,
      error: err instanceof Error ? err.message : "unhealthy",
    });
  }
});

app.get("/api/config", (_req, res) => {
  const models = IMAGE_MODELS.filter((m) =>
    m.provider === "openai" ? hasOpenai : hasGemini
  ).map(({ id, vendor, name, apiId, quality, provider }) => ({
    id,
    vendor,
    name,
    apiId,
    quality,
    provider,
  }));

  res.json({
    textProvider: config.textProvider,
    vendors: { openai: hasOpenai, google: hasGemini },
    models,
  });
});

app.use("/files", express.static(filesRoot(), { fallthrough: false }));

app.get("/api/images", async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 50, 50);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const { rows } = await pool.query(
    `SELECT id, relative_path, mime_type, vendor, model, prompt, source, created_at
     FROM images
     ORDER BY created_at DESC
     LIMIT $1 OFFSET $2`,
    [limit, offset]
  );
  res.json({
    images: rows.map((row) => ({
      ...row,
      url: `/files/${row.relative_path}`,
    })),
  });
});

const clientDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "dist");
app.use(express.static(clientDir));
app.use((req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD") return next();
  res.sendFile(path.join(clientDir, "index.html"));
});

async function start() {
  if (!config.databaseUrl) throw new Error("DATABASE_URL is required");
  if (!config.redisUrl) throw new Error("REDIS_URL is required");

  if (config.textProvider === "openai" && !hasOpenai) {
    throw new Error("TEXT_PROVIDER=openai requires OPENAI_API_KEY");
  }
  if (config.textProvider === "google" && !hasGemini) {
    throw new Error("TEXT_PROVIDER=google requires GEMINI_API_KEY");
  }
  if (!hasOpenai && !hasGemini) {
    throw new Error("Set OPENAI_API_KEY and/or GEMINI_API_KEY for image generation");
  }

  await ensureVolume();
  await migrate();

  app.listen(config.port, "0.0.0.0", () => {
    console.log(`First Try AI listening on ${config.port}`);
    console.log(`Volume: ${filesRoot()}`);
    console.log(`Text: ${config.textProvider}`);
    console.log(`Image vendors: OpenAI=${hasOpenai} Google=${hasGemini}`);
  });
}

start().catch((err) => {
  console.error(err);
  process.exit(1);
});
