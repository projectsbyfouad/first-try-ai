import express from "express";
import cors from "cors";
import { createHmac, createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { unlink } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config, hasGemini, hasOpenai } from "./config.ts";
import { migrate, pingDb, pool } from "./db.ts";
import { IMAGE_MODELS } from "./models.ts";
import { pingRedis } from "./redis.ts";
import { ensureVolume, filesRoot } from "./storage.ts";
import { createSurveyQuestion, generateImage, optimizePrompt, summarizeChatTitle } from "./ai.ts";

const app = express();
// Express trusts the hosting proxy for client IP/protocol information, parses
// JSON request bodies once, and marks every response as non-indexable.
app.set("trust proxy", 1);
app.use(cors());
app.use(express.json({ limit: "2mb" }));
app.use((_req, res, next) => {
  res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
  next();
});

// Keep orientation validation at the HTTP boundary so malformed client state
// never reaches a provider request with an ambiguous image format.
function isOrientation(value: unknown): value is "square" | "landscape" | "portrait" {
  return value === "square" || value === "landscape" || value === "portrait";
}

const SESSION_COOKIE = "first_try_session";
const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

// Sign only the issue timestamp; verification can be stateless while still
// rejecting altered cookies using a constant-time comparison.
function sessionSignature(timestamp: string) {
  return createHmac("sha256", config.appPassword).update(timestamp).digest("hex");
}

function hasValidSession(req: express.Request) {
  // With no configured password, treat the app as intentionally public.
  // Otherwise validate cookie shape, age, and signature before allowing access.
  if (!config.appPassword) return true;
  const cookieHeader = req.headers.cookie ?? "";
  const cookie = cookieHeader
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${SESSION_COOKIE}=`))
    ?.slice(SESSION_COOKIE.length + 1);
  if (!cookie) return false;

  const [timestamp, signature, extra] = cookie.split(".");
  if (!timestamp || !signature || extra || !/^\d+$/.test(timestamp) || !/^[a-f0-9]{64}$/.test(signature)) {
    return false;
  }
  const issuedAt = Number(timestamp);
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(issuedAt) || issuedAt > now || now - issuedAt > SESSION_MAX_AGE_SECONDS) {
    return false;
  }
  const expected = Buffer.from(sessionSignature(timestamp), "hex");
  const received = Buffer.from(signature, "hex");
  return timingSafeEqual(expected, received);
}

function setSessionCookie(res: express.Response, value: string, maxAge: number) {
  // Restrict the session to same-site HTTP requests and JavaScript-inaccessible
  // cookies; production deployments additionally require HTTPS.
  const secure = process.env.NODE_ENV === "production" || process.env.RAILWAY_ENVIRONMENT !== undefined;
  res.cookie(SESSION_COOKIE, value, {
    httpOnly: true,
    secure,
    sameSite: "strict",
    path: "/",
    maxAge: maxAge * 1000,
  });
}

app.get("/api/auth/status", (req, res) => {
  res.json({ protected: Boolean(config.appPassword), authenticated: hasValidSession(req) });
});

app.post("/api/auth/login", (req, res) => {
  if (!config.appPassword) return res.json({ authenticated: true });
  const supplied = typeof req.body?.password === "string" ? req.body.password : "";
  const expectedHash = createHash("sha256").update(config.appPassword).digest();
  const suppliedHash = createHash("sha256").update(supplied).digest();
  if (!timingSafeEqual(expectedHash, suppliedHash)) {
    return res.status(401).json({ error: "Incorrect password." });
  }
  const timestamp = String(Math.floor(Date.now() / 1000));
  setSessionCookie(res, `${timestamp}.${sessionSignature(timestamp)}`, SESSION_MAX_AGE_SECONDS);
  res.json({ authenticated: true });
});

app.post("/api/auth/logout", (_req, res) => {
  setSessionCookie(res, "", 0);
  res.json({ authenticated: false });
});

app.use((req, res, next) => {
  if (!config.appPassword || req.path === "/health" || req.path === "/robots.txt") return next();

  // The public SPA shell and its assets must load so the client can render
  // the password form. Keep all application data and generated files gated.
  const protectedResource =
    req.path.startsWith("/api/") ||
    req.path === "/files" ||
    req.path.startsWith("/files/");
  if (!protectedResource || hasValidSession(req)) return next();
  if (req.path.startsWith("/api/")) return res.status(401).json({ error: "Authentication required." });
  return res.status(401).send("Authentication required.");
});

app.get("/health", async (_req, res) => {
  // Require all stateful dependencies to answer before reporting healthy;
  // Railway uses this route to avoid routing traffic to a partially ready app.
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
  // Return public capability metadata only: API keys never leave the server,
  // and unavailable provider models are omitted so the UI cannot select them.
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

app.post("/api/chat/survey", async (req, res) => {
  // Validate client-controlled workflow data before passing it to the model;
  // provider-specific response validation lives in server/ai.ts.
  try {
    const { idea, orientation, answers, questionNumber, totalQuestions, revision } = req.body ?? {};
    if (typeof idea !== "string" || !idea.trim()) return res.status(400).json({ error: "An image idea is required" });
    if (!isOrientation(orientation)) {
      return res.status(400).json({ error: "Choose a valid image orientation before preparing the survey." });
    }
    const result = await createSurveyQuestion({ idea, orientation, answers, questionNumber, totalQuestions, revision });
    res.json(result);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : "Could not create a survey question" });
  }
});

app.post("/api/prompts/optimize", async (req, res) => {
  // Keep prompt optimization separate from image generation so users can
  // inspect and approve the resulting prompt in the client first.
  try {
    const { idea, orientation, answers, revision } = req.body ?? {};
    if (typeof idea !== "string" || !idea.trim()) return res.status(400).json({ error: "An image idea is required" });
    if (!isOrientation(orientation)) return res.status(400).json({ error: "Invalid orientation" });
    const prompt = await optimizePrompt({ idea, orientation, answers, revision });
    res.json({ prompt });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : "Could not optimize the prompt" });
  }
});

app.post("/api/chats/title", async (req, res) => {
  // Generate the summary only after the first idea is known; bound input size
  // to keep title requests useful and prevent oversized provider prompts.
  const idea = req.body?.idea;
  if (typeof idea !== "string" || !idea.trim()) {
    return res.status(400).json({ error: "An image idea is required" });
  }
  if (idea.length > 4000) {
    return res.status(400).json({ error: "The image idea is too long to summarize" });
  }
  try {
    res.json({ title: await summarizeChatTitle(idea.trim()) });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : "Could not create a chat title" });
  }
});

app.post("/api/images/generate", async (req, res) => {
  // Run selected models concurrently, but return partial successes so one
  // provider failure does not discard images produced by the others.
  const { prompt, orientation, modelIds, source = "chat", sourceId } = req.body ?? {};
  if (typeof prompt !== "string" || !prompt.trim()) return res.status(400).json({ error: "A prompt is required" });
  if (!isOrientation(orientation)) return res.status(400).json({ error: "Invalid orientation" });
  if (!Array.isArray(modelIds) || modelIds.length < 1 || modelIds.length > 4) return res.status(400).json({ error: "Select between one and four image models" });
  const results = await Promise.allSettled(
    modelIds.map((modelId: string) => generateImage({ modelId, prompt: prompt.trim(), orientation, source, sourceId }))
  );
  const images = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
  const errors = results.flatMap((result, index) => result.status === "rejected"
    ? [{ modelId: modelIds[index], error: result.reason instanceof Error ? result.reason.message : "Image generation failed" }]
    : []);
  if (!images.length) return res.status(502).json({ error: errors.map((e) => `${e.modelId}: ${e.error}`).join("; ") });
  res.json({ images, errors });
});

app.get("/api/chats", async (_req, res) => {
  // Return lightweight summaries in recency order; the correlated count lets
  // the delete confirmation explain whether gallery images will be affected.
  try {
    const { rows } = await pool.query(
      `SELECT chat_threads.id, title, archived, updated_at,
              (SELECT count(*)::int FROM images
               WHERE source = 'chat' AND source_id = chat_threads.id::text) AS image_count
       FROM chat_threads
       ORDER BY updated_at DESC`
    );
    res.json({
      threads: rows.map((row) => ({
        id: row.id,
        title: row.title,
        archived: row.archived,
        updated: row.updated_at,
        imageCount: row.image_count,
      })),
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "Could not load chat history" });
  }
});

app.post("/api/chats", async (req, res) => {
  // Create the thread before the conversation starts so generated images can
  // store this ID as their source and support later keep/delete decisions.
  const id = randomUUID();
  const surveyLength = Math.min(8, Math.max(3, Number(req.body?.surveyLength) || 5));
  try {
    const { rows } = await pool.query(
      `INSERT INTO chat_threads (id, title, survey_length)
       VALUES ($1, 'New chat', $2)
       RETURNING id, title, archived, orientation, survey_length, idea, revision, messages, updated_at`,
      [id, surveyLength]
    );
    const row = rows[0];
    res.status(201).json({
      id: row.id,
      title: row.title,
      archived: row.archived,
      orientation: row.orientation,
      surveyLength: row.survey_length,
      idea: row.idea ?? "",
      revision: row.revision ?? "",
      messages: row.messages,
      updated: row.updated_at,
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "Could not create a chat" });
  }
});

app.get("/api/chats/:id", async (req, res) => {
  // Thread IDs are UUIDs, and rejecting malformed IDs here avoids unnecessary
  // database work and keeps all chat endpoints consistent.
  if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(400).json({ error: "Invalid chat id" });
  try {
    const { rows } = await pool.query(
      `SELECT id, title, archived, orientation, survey_length, idea, revision, messages, updated_at
       FROM chat_threads WHERE id = $1`,
      [req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: "Chat not found" });
    const row = rows[0];
    res.json({
      id: row.id,
      title: row.title,
      archived: row.archived,
      orientation: row.orientation,
      surveyLength: row.survey_length,
      idea: row.idea ?? "",
      revision: row.revision ?? "",
      messages: row.messages,
      updated: row.updated_at,
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "Could not load this chat" });
  }
});

app.put("/api/chats/:id", async (req, res) => {
  // The client autosaves the complete conversation snapshot; validate its
  // shape before replacing persisted workflow state.
  if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(400).json({ error: "Invalid chat id" });
  const { title, archived, orientation, surveyLength, idea, revision, messages } = req.body ?? {};
  if (typeof title !== "string" || !title.trim() || typeof archived !== "boolean" || !Array.isArray(messages)) {
    return res.status(400).json({ error: "Invalid chat data" });
  }
  if (orientation !== null && !isOrientation(orientation)) {
    return res.status(400).json({ error: "Invalid orientation" });
  }
  try {
    // Only bump updated_at when messages actually change so opening, renaming,
    // or archiving a thread does not reorder it above threads with newer messages.
    const { rows } = await pool.query(
      `UPDATE chat_threads
       SET title = $2, archived = $3, orientation = $4, survey_length = $5,
           idea = $6, revision = $7, messages = $8::jsonb,
           updated_at = CASE WHEN messages IS DISTINCT FROM $8::jsonb THEN now() ELSE updated_at END
       WHERE id = $1
       RETURNING updated_at`,
      [
        req.params.id,
        title.trim(),
        archived,
        orientation,
        Math.min(8, Math.max(3, Number(surveyLength) || 5)),
        typeof idea === "string" ? idea : null,
        typeof revision === "string" ? revision : null,
        JSON.stringify(messages),
      ]
    );
    if (!rows[0]) return res.status(404).json({ error: "Chat not found" });
    res.json({ updated: rows[0].updated_at });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "Could not save this chat" });
  }
});

app.delete("/api/chats/:id", async (req, res) => {
  // The query flag comes from the in-app delete dialog. By default, deleting a
  // thread leaves its images in the gallery; only an explicit true removes
  // image records and their files as well.
  if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(400).json({ error: "Invalid chat id" });
  const deleteImages = req.query.deleteImages === "true";
  const client = await pool.connect();
  let imagePaths: string[] = [];

  try {
    // Lock the chat and any images being removed in one transaction so a
    // concurrent request cannot leave gallery metadata half-deleted.
    await client.query("BEGIN");
    const thread = await client.query("SELECT id FROM chat_threads WHERE id = $1 FOR UPDATE", [req.params.id]);
    if (!thread.rows[0]) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Chat not found" });
    }

    if (deleteImages) {
      const images = await client.query(
        "SELECT relative_path FROM images WHERE source = 'chat' AND source_id = $1 FOR UPDATE",
        [req.params.id]
      );
      imagePaths = images.rows.map((row) => row.relative_path);
      await client.query(
        "DELETE FROM images WHERE source = 'chat' AND source_id = $1",
        [req.params.id]
      );
    }

    await client.query("DELETE FROM chat_threads WHERE id = $1", [req.params.id]);
    await client.query("COMMIT");

    // Commit database changes before unlinking files: filesystem operations
    // cannot participate in the SQL transaction, so failed unlinks are safe
    // orphans rather than rows that point at missing files.
    const volume = path.resolve(filesRoot());
    await Promise.allSettled(
      imagePaths.map((relativePath) => {
        const filePath = path.resolve(volume, relativePath);
        const relativeToVolume = path.relative(volume, filePath);
        if (relativeToVolume.startsWith("..") || path.isAbsolute(relativeToVolume)) return Promise.resolve();
        return unlink(filePath);
      })
    );
    return res.json({ deletedImages: imagePaths.length });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    return res.status(500).json({ error: err instanceof Error ? err.message : "Could not delete this chat" });
  } finally {
    client.release();
  }
});

app.use("/files", express.static(filesRoot(), { fallthrough: false }));

app.get("/api/images", async (req, res) => {
  // Gallery pagination uses matching limit/offset and total queries so the UI
  // can show a stable "load more" affordance.
  const limit = Math.min(Number(req.query.limit) || 50, 50);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  try {
    const [{ rows }, countResult] = await Promise.all([
      pool.query(
        `SELECT id, relative_path, mime_type, vendor, model, prompt, source, created_at
         FROM images
         ORDER BY created_at DESC
         LIMIT $1 OFFSET $2`,
        [limit, offset]
      ),
      pool.query("SELECT count(*)::int AS total FROM images"),
    ]);
    res.json({
      total: countResult.rows[0].total,
      images: rows.map((row) => ({
        ...row,
        modelId: row.model,
        generatedAt: row.created_at,
        url: `/files/${row.relative_path}`,
      })),
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "Could not load images" });
  }
});

const clientDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "dist");
// Serve static assets first, then hand client-side routes back to the SPA.
app.use(express.static(clientDir));
app.use((req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD") return next();
  res.sendFile(path.join(clientDir, "index.html"));
});

async function start() {
  // Fail fast on missing infrastructure or provider credentials rather than
  // accepting traffic that cannot persist chats or complete generation flows.
  if (!config.databaseUrl) throw new Error("DATABASE_URL is required");
  if (!config.redisUrl) throw new Error("REDIS_URL is required");
  // Railway's writable container layer is temporary. Require an explicit
  // volume path there so image URLs do not keep pointing at files lost on the
  // next deploy or restart; VOLUME_PATH remains available for custom mounts.
  if (
    process.env.RAILWAY_ENVIRONMENT &&
    !process.env.RAILWAY_VOLUME_MOUNT_PATH &&
    !process.env.VOLUME_PATH
  ) {
    throw new Error("Persistent image storage is required on Railway. Attach a volume or set VOLUME_PATH.");
  }

  if (config.textProvider === "openai" && !hasOpenai) {
    throw new Error("TEXT_PROVIDER=openai requires OPENAI_API_KEY");
  }
  if (config.textProvider === "google" && !hasGemini) {
    throw new Error("TEXT_PROVIDER=google requires GEMINI_API_KEY");
  }
  if (!hasOpenai && !hasGemini) {
    throw new Error("Set OPENAI_API_KEY and/or GEMINI_API_KEY for image generation");
  }

  // Prepare persistent storage and schema before listening for requests.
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
