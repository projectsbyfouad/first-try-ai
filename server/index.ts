import express from "express";
import cors from "cors";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { realpathSync } from "node:fs";
import { unlink } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  clientGenerationEnabled,
  passwordProtectionEnabled,
  providerKeysConfigured,
  readOnlyBlockedMessage,
  readOnlyMode,
  textGenerationAvailable,
} from "./capabilities.ts";
import { config, hasGemini, hasOpenai } from "./config.ts";
import { migrate, pingDb, pool, withTransaction } from "./db.ts";
import { getImageModel, IMAGE_MODELS } from "./models.ts";
import { pingRedis } from "./redis.ts";
import { deleteImagesByIds, ensureVolume, filesRoot, UUID_PATTERN } from "./storage.ts";
import {
  createSurveyQuestion,
  generateIdeas,
  generateImage,
  optimizePrompt,
  summarizeChatTitle,
} from "./ai.ts";
import {
  initSessionAuth,
  SESSION_SIGNATURE_PATTERN,
  signSessionTimestamp,
  verifySessionTimestamp,
} from "./session-auth.ts";
import { assertTlsGroupsSupported } from "./tls.ts";

export const app = express();
// Express trusts the hosting proxy for client IP/protocol information, parses
// JSON request bodies once, and marks every response as non-indexable.
app.set("trust proxy", 1);
app.use(cors());
app.use(express.json({ limit: "2mb" }));
app.use((_req, res, next) => {
  res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
  next();
});

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// Extract an explicit 4xx/5xx status attached by domain or throttle helpers so
// routes return 429/404/503 instead of collapsing every failure into 502/500.
function errorStatus(err: unknown, fallback: number): number {
  if (err && typeof err === "object" && "status" in err) {
    const status = Number(err.status);
    if (Number.isInteger(status) && status >= 400 && status <= 599) return status;
  }
  return fallback;
}

function pgErrorCode(err: unknown): string {
  return err && typeof err === "object" && "code" in err ? String(err.code) : "";
}

// Keep orientation validation at the HTTP boundary so malformed client state
// never reaches a provider request with an ambiguous image format.
function isOrientation(value: unknown): value is "square" | "landscape" | "portrait" {
  return value === "square" || value === "landscape" || value === "portrait";
}

// Clamp survey length to a whole integer in [3, 8] because chat_threads.survey_length
// is a PostgreSQL integer column that rejects fractional numbers.
function normalizeSurveyLength(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 3;
  return Math.min(8, Math.max(3, Math.round(n)));
}

// Validate survey Q&A history sent by clients before forwarding to the text
// provider, rejecting malformed entries at the HTTP boundary with 400.
function parseSurveyAnswers(value: unknown): Array<{ question: string; answer: string }> | null {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const parsed: Array<{ question: string; answer: string }> = [];
  for (const item of value) {
    if (
      !item ||
      typeof item !== "object" ||
      typeof (item as { question?: unknown }).question !== "string" ||
      typeof (item as { answer?: unknown }).answer !== "string"
    ) {
      return null;
    }
    parsed.push({
      question: (item as { question: string }).question,
      answer: (item as { answer: string }).answer,
    });
  }
  return parsed;
}

// Match ISO-8601 timestamps (with optional up-to-microsecond precision) so
// gallery cursor strings that JavaScript's Date parses loosely cannot fail
// PostgreSQL timestamptz casting with a 500 error.
const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

// Gallery files are stored as /files/images/<uuid>.<ext>. Match that path so
// chat transcripts can drop deleted images even when a message predates imageIds.
function imageIdFromStoredUrl(url: unknown): string | null {
  if (typeof url !== "string") return null;
  const match = url.match(
    /\/images\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\.[a-z0-9]+)?(?:[/?#]|$)/i
  );
  return match ? match[1].toLowerCase() : null;
}

// Resolve a gallery UUID from imageIds[i] only when it is a valid UUID,
// falling back to the URL so empty or legacy non-UUID entries are not falsely
// pruned during chat hydration. Always lowercase to match PostgreSQL uuid output.
function resolveStoredImageId(
  msg: { imageIds?: unknown },
  url: unknown,
  index: number
): string | null {
  const explicit = Array.isArray(msg.imageIds) ? msg.imageIds[index] : null;
  if (typeof explicit === "string" && UUID_PATTERN.test(explicit)) {
    return explicit.toLowerCase();
  }
  return imageIdFromStoredUrl(url);
}

const SESSION_COOKIE = "first_try_session";
const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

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
  if (!timestamp || !signature || extra || !/^\d+$/.test(timestamp) || !SESSION_SIGNATURE_PATTERN.test(signature)) {
    return false;
  }
  const issuedAt = Number(timestamp);
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(issuedAt) || issuedAt > now || now - issuedAt > SESSION_MAX_AGE_SECONDS) {
    return false;
  }
  return verifySessionTimestamp(timestamp, signature);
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
  setSessionCookie(res, `${timestamp}.${signSessionTimestamp(timestamp)}`, SESSION_MAX_AGE_SECONDS);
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

// Without provider keys the app still starts so users can log in and browse
// stored chats, collections, and images. Block mutating methods except auth.
const READ_ONLY_POST_ALLOW = new Set(["/api/auth/login", "/api/auth/logout"]);

app.use((req, res, next) => {
  if (!readOnlyMode) return next();
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return next();
  if (req.method === "POST" && READ_ONLY_POST_ALLOW.has(req.path)) return next();
  if (req.path.startsWith("/api/")) {
    return res.status(503).json({
      readOnly: true,
      error: readOnlyBlockedMessage(),
    });
  }
  return next();
});

app.get("/health", async (_req, res) => {
  // Require all stateful dependencies to answer before reporting healthy;
  // Railway uses this route to avoid routing traffic to a partially ready app.
  try {
    await Promise.all([pingDb(), pingRedis()]);
    res.json({
      ok: true,
      postgres: true,
      redis: true,
      volume: filesRoot(),
      textProvider: config.textProvider,
      openai: hasOpenai,
      google: hasGemini,
      readOnly: readOnlyMode,
      generationEnabled: clientGenerationEnabled,
      providerKeysConfigured,
      passwordProtectionEnabled,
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
    readOnly: readOnlyMode,
    generationEnabled: clientGenerationEnabled,
    providerKeysConfigured,
    passwordProtectionEnabled,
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
    const parsedAnswers = parseSurveyAnswers(answers);
    if (!parsedAnswers) {
      return res.status(400).json({ error: "Survey answers must be an array of question/answer pairs" });
    }
    if (revision !== undefined && revision !== null && typeof revision !== "string") {
      return res.status(400).json({ error: "Revision must be a string" });
    }
    const qNum = questionNumber === undefined ? parsedAnswers.length + 1 : questionNumber;
    if (!Number.isInteger(qNum) || qNum < 1 || qNum > 20) {
      return res.status(400).json({ error: "Invalid question number" });
    }
    const qTotal = totalQuestions === undefined ? Math.max(3, qNum) : totalQuestions;
    if (!Number.isInteger(qTotal) || qTotal < 1 || qTotal > 20) {
      return res.status(400).json({ error: "Invalid total questions" });
    }
    const result = await createSurveyQuestion({
      idea,
      orientation,
      answers: parsedAnswers,
      questionNumber: qNum,
      totalQuestions: qTotal,
      revision: typeof revision === "string" ? revision : undefined,
    });
    res.json(result);
  } catch (err) {
    res
      .status(errorStatus(err, 502))
      .json({ error: err instanceof Error ? err.message : "Could not create a survey question" });
  }
});

app.post("/api/prompts/optimize", async (req, res) => {
  // Keep prompt optimization separate from image generation so users can
  // inspect and approve the resulting prompt in the client first.
  try {
    const { idea, orientation, answers, revision } = req.body ?? {};
    if (typeof idea !== "string" || !idea.trim()) return res.status(400).json({ error: "An image idea is required" });
    if (!isOrientation(orientation)) return res.status(400).json({ error: "Invalid orientation" });
    const parsedAnswers = parseSurveyAnswers(answers);
    if (!parsedAnswers) {
      return res.status(400).json({ error: "Survey answers must be an array of question/answer pairs" });
    }
    if (revision !== undefined && revision !== null && typeof revision !== "string") {
      return res.status(400).json({ error: "Revision must be a string" });
    }
    const prompt = await optimizePrompt({
      idea,
      orientation,
      answers: parsedAnswers,
      revision: typeof revision === "string" ? revision : undefined,
    });
    res.json({ prompt });
  } catch (err) {
    res
      .status(errorStatus(err, 502))
      .json({ error: err instanceof Error ? err.message : "Could not optimize the prompt" });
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
    res
      .status(errorStatus(err, 502))
      .json({ error: err instanceof Error ? err.message : "Could not create a chat title" });
  }
});

app.post("/api/ideas/generate", async (req, res) => {
  // Generate topic-specific image prompts from the user's collection title and
  // optional description, forwarding any existing prompts to keep regeneration fresh.
  const { title, description, avoid } = req.body ?? {};
  if (typeof title !== "string" || !title.trim()) {
    return res.status(400).json({ error: "A collection title is required" });
  }
  if (title.length > 200) {
    return res.status(400).json({ error: "The collection title is too long" });
  }
  if (description !== undefined && typeof description !== "string") {
    return res.status(400).json({ error: "Description must be a string" });
  }
  if (typeof description === "string" && description.length > 1000) {
    return res.status(400).json({ error: "The collection description is too long" });
  }
  const avoidList = Array.isArray(avoid)
    ? avoid
        .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        .map((item) => item.trim())
        .slice(0, 60)
    : [];
  try {
    const prompts = await generateIdeas({
      title: title.trim(),
      description: typeof description === "string" ? description.trim() : "",
      avoid: avoidList,
    });
    res.json({ prompts });
  } catch (err) {
    res
      .status(errorStatus(err, 502))
      .json({ error: err instanceof Error ? err.message : "Could not generate ideas" });
  }
});

app.get("/api/collections", async (_req, res) => {
  // Load all collections with their ordered prompts and linked image IDs in one
  // query so PostgreSQL MVCC returns a single consistent snapshot even while
  // collections are concurrently edited, regenerated, or deleted.
  try {
    const { rows } = await pool.query(
      `SELECT c.id, c.title, c.description,
              COALESCE(
                (SELECT json_agg(p.body ORDER BY p.position ASC)
                 FROM collection_prompts p
                 WHERE p.collection_id = c.id),
                '[]'::json
              ) AS prompts,
              COALESCE(
                (SELECT json_agg(ci.image_id ORDER BY ci.image_id ASC)
                 FROM collection_images ci
                 WHERE ci.collection_id = c.id),
                '[]'::json
              ) AS image_ids
       FROM collections c
       ORDER BY c.created_at DESC`
    );
    res.json({
      collections: rows.map((row) => ({
        id: row.id,
        title: row.title,
        description: row.description,
        prompts: Array.isArray(row.prompts) ? row.prompts : [],
        imageIds: Array.isArray(row.image_ids) ? row.image_ids : [],
      })),
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "Could not load collections" });
  }
});

app.post("/api/collections", async (req, res) => {
  // Persist a new collection and its initial prompt list atomically so a
  // partial failure cannot leave an empty collection without its prompts.
  const { title, description = "", prompts } = req.body ?? {};
  if (typeof title !== "string" || !title.trim()) {
    return res.status(400).json({ error: "A collection title is required" });
  }
  if (description !== null && typeof description !== "string") {
    return res.status(400).json({ error: "Description must be a string" });
  }
  if (!Array.isArray(prompts) || prompts.some((p) => typeof p !== "string" || !p.trim())) {
    return res.status(400).json({ error: "Prompts must be an array of non-empty strings" });
  }
  const id = randomUUID();
  const cleanTitle = title.trim();
  const cleanDesc = typeof description === "string" ? description.trim() : "";
  const cleanPrompts = prompts.map((p: string) => p.trim());

  try {
    await withTransaction(async (client) => {
      await client.query(
        "INSERT INTO collections (id, title, description) VALUES ($1, $2, $3)",
        [id, cleanTitle, cleanDesc]
      );
      if (cleanPrompts.length > 0) {
        const promptIds = cleanPrompts.map(() => randomUUID());
        const positions = cleanPrompts.map((_, i) => i);
        await client.query(
          `INSERT INTO collection_prompts (id, collection_id, body, position)
           SELECT u.id, $1, u.body, u.position
           FROM unnest($2::uuid[], $3::text[], $4::int[]) AS u(id, body, position)`,
          [id, promptIds, cleanPrompts, positions]
        );
      }
    });
    res.status(201).json({
      id,
      title: cleanTitle,
      description: cleanDesc,
      prompts: cleanPrompts,
      imageIds: [],
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "Could not save collection" });
  }
});

app.patch("/api/collections/:id", async (req, res) => {
  // Update only the provided fields in a single atomic UPDATE so concurrent
  // partial PATCHes cannot clobber each other and a concurrent DELETE accurately
  // yields 404 rather than a phantom 200.
  if (!UUID_PATTERN.test(req.params.id)) {
    return res.status(400).json({ error: "Invalid collection id" });
  }
  const { title, description } = req.body ?? {};
  if (title !== undefined && (typeof title !== "string" || !title.trim())) {
    return res.status(400).json({ error: "A collection title cannot be empty" });
  }
  if (description !== undefined && typeof description !== "string") {
    return res.status(400).json({ error: "Description must be a string" });
  }
  if (title === undefined && description === undefined) {
    return res.status(400).json({ error: "Provide title or description to update" });
  }

  const values: unknown[] = [req.params.id];
  const sets: string[] = [];
  if (title !== undefined) {
    values.push(title.trim());
    sets.push(`title = $${values.length}`);
  }
  if (description !== undefined) {
    values.push(description.trim());
    sets.push(`description = $${values.length}`);
  }

  try {
    const { rows } = await pool.query<{ id: string; title: string; description: string }>(
      `UPDATE collections SET ${sets.join(", ")} WHERE id = $1 RETURNING id, title, description`,
      values
    );
    if (!rows[0]) {
      return res.status(404).json({ error: "Collection not found" });
    }
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "Could not update collection" });
  }
});

app.delete("/api/collections/:id", async (req, res) => {
  // Delete a collection; cascading foreign keys clean up its prompts and image links.
  if (!UUID_PATTERN.test(req.params.id)) {
    return res.status(400).json({ error: "Invalid collection id" });
  }
  try {
    const result = await pool.query("DELETE FROM collections WHERE id = $1", [req.params.id]);
    if (!result.rowCount) {
      return res.status(404).json({ error: "Collection not found" });
    }
    res.status(204).end();
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "Could not delete collection" });
  }
});

app.put("/api/collections/:id/prompts", async (req, res) => {
  // Replace a collection's prompt list in a transaction while holding a FOR UPDATE
  // lock on the parent collection row. Without that lock, two concurrent PUTs
  // under READ COMMITTED could both insert 20 rows (leaving 40 interleaved prompts)
  // and a concurrent DELETE could trigger a 500 foreign-key error instead of 404.
  if (!UUID_PATTERN.test(req.params.id)) {
    return res.status(400).json({ error: "Invalid collection id" });
  }
  const { prompts } = req.body ?? {};
  if (!Array.isArray(prompts) || prompts.some((p) => typeof p !== "string" || !p.trim())) {
    return res.status(400).json({ error: "Prompts must be an array of non-empty strings" });
  }
  const cleanPrompts = prompts.map((p: string) => p.trim());
  try {
    await withTransaction(async (client) => {
      const existing = await client.query(
        "SELECT id FROM collections WHERE id = $1 FOR UPDATE",
        [req.params.id]
      );
      if (!existing.rowCount) {
        throw new HttpError(404, "Collection not found");
      }
      await client.query("DELETE FROM collection_prompts WHERE collection_id = $1", [req.params.id]);
      if (cleanPrompts.length > 0) {
        const promptIds = cleanPrompts.map(() => randomUUID());
        const positions = cleanPrompts.map((_, i) => i);
        await client.query(
          `INSERT INTO collection_prompts (id, collection_id, body, position)
           SELECT u.id, $1, u.body, u.position
           FROM unnest($2::uuid[], $3::text[], $4::int[]) AS u(id, body, position)`,
          [req.params.id, promptIds, cleanPrompts, positions]
        );
      }
    });
    res.json({ prompts: cleanPrompts });
  } catch (err) {
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: err.message });
    }
    res.status(500).json({ error: err instanceof Error ? err.message : "Could not update prompts" });
  }
});

app.post("/api/collections/images", async (req, res) => {
  // Link selected gallery images to one or more collections idempotently.
  // syncCollectionId makes that collection's membership exactly imageIds, so
  // unchecking an image in the picker removes it instead of being ignored.
  const { collectionIds, imageIds, syncCollectionId } = req.body ?? {};
  if (
    !Array.isArray(collectionIds) ||
    !Array.isArray(imageIds) ||
    collectionIds.some((id) => typeof id !== "string" || !UUID_PATTERN.test(id)) ||
    imageIds.some((id) => typeof id !== "string" || !UUID_PATTERN.test(id))
  ) {
    return res.status(400).json({ error: "collectionIds and imageIds must be uuid arrays" });
  }
  const syncId =
    syncCollectionId === undefined || syncCollectionId === null ? null : syncCollectionId;
  if (syncId !== null && (typeof syncId !== "string" || !UUID_PATTERN.test(syncId))) {
    return res.status(400).json({ error: "syncCollectionId must be a uuid" });
  }
  const normalizedSyncId = syncId ? syncId.toLowerCase() : null;
  const targets = new Set<string>(collectionIds.map((id: string) => id.toLowerCase()));
  if (normalizedSyncId) targets.add(normalizedSyncId);
  if (!targets.size) {
    return res.status(400).json({ error: "Choose at least one collection" });
  }
  const targetCollectionIds = [...targets].sort();
  const uniqueImageIds = [...new Set<string>(imageIds.map((id: string) => id.toLowerCase()))].sort();

  try {
    await withTransaction(async (client) => {
      // Lock collections then images in deterministic ascending id order BEFORE
      // mutating collection_images. This serializes concurrent syncCollectionId
      // updates (so an unchecked image cannot survive a concurrent sync) and keeps
      // lock acquisition a strict DAG (collections -> images -> collection_images)
      // so concurrent image/collection deletes cannot deadlock.
      const existingCollections = await client.query<{ id: string }>(
        "SELECT id FROM collections WHERE id = ANY($1::uuid[]) ORDER BY id ASC FOR UPDATE",
        [targetCollectionIds]
      );
      const lockedCollectionIds = new Set(existingCollections.rows.map((r) => r.id.toLowerCase()));
      if (normalizedSyncId && !lockedCollectionIds.has(normalizedSyncId)) {
        throw new HttpError(404, "Collection not found");
      }
      if (lockedCollectionIds.size !== targetCollectionIds.length) {
        throw new HttpError(400, "One or more images or collections do not exist");
      }

      if (uniqueImageIds.length > 0) {
        const existingImages = await client.query<{ id: string }>(
          "SELECT id FROM images WHERE id = ANY($1::uuid[]) ORDER BY id ASC FOR KEY SHARE",
          [uniqueImageIds]
        );
        if (existingImages.rows.length !== uniqueImageIds.length) {
          throw new HttpError(400, "One or more images or collections do not exist");
        }
      }

      if (normalizedSyncId) {
        // Remove memberships the user unchecked. Images not in the request stay
        // only when the client is doing an additive add to other collections.
        await client.query(
          `DELETE FROM collection_images
           WHERE collection_id = $1
             AND NOT (image_id = ANY($2::uuid[]))`,
          [normalizedSyncId, uniqueImageIds]
        );
      }

      if (uniqueImageIds.length > 0) {
        await client.query(
          `INSERT INTO collection_images (collection_id, image_id)
           SELECT c, i
           FROM unnest($1::uuid[]) AS c
           CROSS JOIN unnest($2::uuid[]) AS i
           ON CONFLICT DO NOTHING`,
          [targetCollectionIds, uniqueImageIds]
        );
      }
    });
    res.json({ ok: true });
  } catch (err) {
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: err.message });
    }
    if (pgErrorCode(err) === "23503") {
      return res.status(400).json({ error: "One or more images or collections do not exist" });
    }
    res.status(500).json({ error: err instanceof Error ? err.message : "Could not save collection images" });
  }
});

app.post("/api/images/generate", async (req, res) => {
  // Run selected models concurrently, but return partial successes so one
  // provider failure does not discard images produced by the others.
  try {
    const { prompt, orientation, modelIds, source = "chat", sourceId } = req.body ?? {};
    if (typeof prompt !== "string" || !prompt.trim()) {
      return res.status(400).json({ error: "A prompt is required" });
    }
    if (!isOrientation(orientation)) {
      return res.status(400).json({ error: "Invalid orientation" });
    }
    if (
      !Array.isArray(modelIds) ||
      modelIds.length < 1 ||
      modelIds.length > 4 ||
      modelIds.some((id) => typeof id !== "string" || !getImageModel(id))
    ) {
      return res.status(400).json({ error: "Select between one and four valid image models" });
    }
    if (source !== "chat" && source !== "expert") {
      return res.status(400).json({ error: "Invalid image source" });
    }
    const rawSourceId = sourceId === undefined || sourceId === null ? undefined : sourceId;
    if (
      rawSourceId !== undefined &&
      (typeof rawSourceId !== "string" || !UUID_PATTERN.test(rawSourceId))
    ) {
      return res.status(400).json({ error: "Invalid source id" });
    }
    // Canonicalize UUID case so text column images.source_id always matches
    // PostgreSQL's lowercase uuid::text casts in chat and expert batch joins.
    const normalizedSourceId = rawSourceId?.toLowerCase();
    // Fail fast before spending paid provider credits if the originating chat or
    // expert batch is already gone; saveGeneratedImage still re-checks under a
    // FOR SHARE lock to close the race window if deleted while providers run.
    if (normalizedSourceId) {
      const checkSql =
        source === "chat"
          ? "SELECT id FROM chat_threads WHERE id = $1"
          : "SELECT id FROM expert_batches WHERE id = $1";
      const existing = await pool.query(checkSql, [normalizedSourceId]);
      if (!existing.rowCount) {
        return res.status(404).json({
          error: source === "chat" ? "Chat no longer exists" : "Expert batch no longer exists",
        });
      }
    }

    const results = await Promise.allSettled(
      modelIds.map((modelId: string) =>
        generateImage({
          modelId,
          prompt: prompt.trim(),
          orientation,
          source,
          sourceId: normalizedSourceId,
        })
      )
    );
    const images = results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
    const rejected = results.flatMap((result, index) =>
      result.status === "rejected"
        ? [
            {
              modelId: modelIds[index],
              error: result.reason instanceof Error ? result.reason.message : "Image generation failed",
              status: errorStatus(result.reason, 502),
            },
          ]
        : []
    );
    const errors = rejected.map(({ modelId, error }) => ({ modelId, error }));
    if (!images.length) {
      const uniqueStatuses = new Set(rejected.map((item) => item.status));
      const status = uniqueStatuses.size === 1 ? [...uniqueStatuses][0] : 502;
      return res.status(status).json({ error: errors.map((e) => `${e.modelId}: ${e.error}`).join("; ") });
    }
    res.json({ images, errors });
  } catch (err) {
    res
      .status(errorStatus(err, 500))
      .json({ error: err instanceof Error ? err.message : "Image generation failed" });
  }
});

app.get("/api/expert/batches", async (_req, res) => {
  // Return expert mode prompt batches ordered by most recent generation, with
  // their associated gallery images attached in chronological order.
  try {
    const { rows } = await pool.query(
      `SELECT b.id, b.prompt, b.last_generated_at,
              COALESCE(
                json_agg(
                  json_build_object(
                    'id', i.id,
                    'modelId', i.model,
                    'url', '/files/' || i.relative_path,
                    'generatedAt', i.created_at
                  )
                  ORDER BY i.created_at ASC
                ) FILTER (WHERE i.id IS NOT NULL),
                '[]'::json
              ) AS images
       FROM expert_batches b
       LEFT JOIN images i
         ON i.source = 'expert' AND i.source_id = b.id::text
       GROUP BY b.id
       ORDER BY b.last_generated_at DESC`
    );
    res.json({
      batches: rows.map((row) => ({
        id: row.id,
        prompt: row.prompt,
        lastGeneratedAt: new Date(row.last_generated_at).getTime(),
        images: row.images,
      })),
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "Could not load expert batches" });
  }
});

app.post("/api/expert/batches", async (req, res) => {
  // Create a persistent batch record before image generation so generated
  // images can reference this batch UUID via source_id.
  if (typeof req.body?.prompt !== "string" || !req.body.prompt.trim()) {
    return res.status(400).json({ error: "Prompt is required" });
  }
  const prompt = req.body.prompt.trim();
  const id = randomUUID();
  try {
    const { rows } = await pool.query(
      `INSERT INTO expert_batches (id, prompt)
       VALUES ($1, $2)
       RETURNING id, prompt, last_generated_at`,
      [id, prompt]
    );
    const row = rows[0];
    res.status(201).json({
      id: row.id,
      prompt: row.prompt,
      lastGeneratedAt: new Date(row.last_generated_at).getTime(),
      images: [],
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "Could not create expert batch" });
  }
});

app.put("/api/expert/batches/:id", async (req, res) => {
  // Update last_generated_at when new images are added to an existing batch so
  // it stays at the top of the list across page reloads and redeploys.
  if (!UUID_PATTERN.test(req.params.id)) return res.status(400).json({ error: "Invalid batch id" });
  try {
    const { rows } = await pool.query(
      `UPDATE expert_batches
       SET last_generated_at = now()
       WHERE id = $1
       RETURNING id, prompt, last_generated_at`,
      [req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: "Batch not found" });
    const row = rows[0];
    res.json({
      id: row.id,
      prompt: row.prompt,
      lastGeneratedAt: new Date(row.last_generated_at).getTime(),
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "Could not update expert batch" });
  }
});

app.get("/api/chats", async (_req, res) => {
  // Return lightweight summaries in recency order; the correlated count lets
  // the delete confirmation explain whether gallery images will be affected.
  try {
    const { rows } = await pool.query(
      `SELECT chat_threads.id, title, archived, updated_at,
              (SELECT count(*)::int FROM images
               WHERE source = 'chat' AND source_id = chat_threads.id::text) AS image_count,
              (SELECT relative_path FROM images
               WHERE source = 'chat' AND source_id = chat_threads.id::text
               ORDER BY created_at DESC LIMIT 1) AS thumbnail_path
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
        thumbnailUrl: row.thumbnail_path ? `/files/${row.thumbnail_path}` : null,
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
  const surveyLength = normalizeSurveyLength(req.body?.surveyLength);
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
  if (!UUID_PATTERN.test(req.params.id)) return res.status(400).json({ error: "Invalid chat id" });
  try {
    const { rows } = await pool.query(
      `SELECT id, title, archived, orientation, survey_length, idea, revision, messages, updated_at
       FROM chat_threads WHERE id = $1`,
      [req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: "Chat not found" });
    const row = rows[0];

    // Prune image entries from persisted chat messages when the underlying
    // gallery record has been deleted so the thread never renders broken
    // image placeholders.
    const rawMessages = Array.isArray(row.messages) ? row.messages : [];
    const referencedIds = new Set<string>();
    for (const msg of rawMessages) {
      if (msg?.role === "images" && Array.isArray(msg.urls)) {
        msg.urls.forEach((url: unknown, i: number) => {
          const id = resolveStoredImageId(msg, url, i);
          if (id) referencedIds.add(id);
        });
      }
    }
    let existingIds = new Set<string>();
    if (referencedIds.size > 0) {
      const { rows: imageRows } = await pool.query<{ id: string }>(
        "SELECT id FROM images WHERE id = ANY($1::uuid[])",
        [[...referencedIds]]
      );
      existingIds = new Set(imageRows.map((r) => r.id.toLowerCase()));
    }
    const messages = rawMessages.flatMap((msg: any) => {
      if (msg?.role !== "images" || !Array.isArray(msg.urls)) return [msg];
      const keepIndices: number[] = [];
      msg.urls.forEach((url: unknown, i: number) => {
        const id = resolveStoredImageId(msg, url, i);
        if (!id || existingIds.has(id)) {
          keepIndices.push(i);
        }
      });
      if (keepIndices.length === 0) return [];
      const urls = keepIndices.map((i) => msg.urls[i]);
      const models = Array.isArray(msg.models) ? keepIndices.map((i) => msg.models[i]) : msg.models;
      const imageIds = Array.isArray(msg.imageIds) ? keepIndices.map((i) => msg.imageIds[i]) : undefined;
      return [{ ...msg, urls, models, ...(imageIds ? { imageIds } : {}) }];
    });

    res.json({
      id: row.id,
      title: row.title,
      archived: row.archived,
      orientation: row.orientation,
      surveyLength: row.survey_length,
      idea: row.idea ?? "",
      revision: row.revision ?? "",
      messages,
      updated: row.updated_at,
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "Could not load this chat" });
  }
});

app.put("/api/chats/:id", async (req, res) => {
  // The client autosaves the complete conversation snapshot; validate its
  // shape before replacing persisted workflow state.
  if (!UUID_PATTERN.test(req.params.id)) return res.status(400).json({ error: "Invalid chat id" });
  const { title, archived, orientation, surveyLength, idea, revision, messages } = req.body ?? {};
  if (typeof title !== "string" || !title.trim() || typeof archived !== "boolean" || !Array.isArray(messages)) {
    return res.status(400).json({ error: "Invalid chat data" });
  }
  if (orientation !== null && !isOrientation(orientation)) {
    return res.status(400).json({ error: "Invalid orientation" });
  }
  if (idea !== undefined && idea !== null && typeof idea !== "string") {
    return res.status(400).json({ error: "Invalid chat idea" });
  }
  if (revision !== undefined && revision !== null && typeof revision !== "string") {
    return res.status(400).json({ error: "Invalid chat revision" });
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
        normalizeSurveyLength(surveyLength),
        typeof idea === "string" ? idea : null,
        typeof revision === "string" ? revision : null,
        JSON.stringify(messages),
      ]
    );
    if (!rows[0]) return res.status(404).json({ error: "Chat not found" });
    res.json({ updated: rows[0].updated_at });
  } catch (err) {
    if (pgErrorCode(err) === "22P05") {
      return res.status(400).json({ error: "Chat payload contains unsupported Unicode characters" });
    }
    res.status(500).json({ error: err instanceof Error ? err.message : "Could not save this chat" });
  }
});

app.patch("/api/chats/:id", async (req, res) => {
  // Update archive status and/or title without replacing the conversation.
  // Title updates use this path so a late summary cannot overwrite messages
  // that a full snapshot save already persisted.
  if (!UUID_PATTERN.test(req.params.id)) return res.status(400).json({ error: "Invalid chat id" });
  const { archived, title } = req.body ?? {};
  const hasArchived = typeof archived === "boolean";
  const hasTitle = typeof title === "string" && title.trim().length > 0;
  if (title !== undefined && !hasTitle) {
    return res.status(400).json({ error: "Invalid chat title" });
  }
  if (archived !== undefined && !hasArchived) {
    return res.status(400).json({ error: "Invalid archived flag" });
  }
  if (!hasArchived && !hasTitle) {
    return res.status(400).json({ error: "Invalid chat update" });
  }
  const values: unknown[] = [req.params.id];
  const sets: string[] = [];
  if (hasTitle) {
    values.push(title.trim());
    sets.push(`title = $${values.length}`);
  }
  if (hasArchived) {
    values.push(archived);
    sets.push(`archived = $${values.length}`);
  }
  try {
    const { rows } = await pool.query(
      `UPDATE chat_threads SET ${sets.join(", ")} WHERE id = $1 RETURNING updated_at, title, archived`,
      values
    );
    if (!rows[0]) return res.status(404).json({ error: "Chat not found" });
    res.json({ updated: rows[0].updated_at, title: rows[0].title, archived: rows[0].archived });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "Could not update this chat" });
  }
});

app.delete("/api/chats/:id", async (req, res) => {
  // The query flag comes from the in-app delete dialog. By default, deleting a
  // thread leaves its images in the gallery; only an explicit true removes
  // image records and their files as well.
  if (!UUID_PATTERN.test(req.params.id)) return res.status(400).json({ error: "Invalid chat id" });
  const deleteImages = req.query.deleteImages === "true";

  try {
    // Lock the chat and any images being removed in one transaction so a
    // concurrent generation or delete cannot leave gallery metadata half-deleted.
    // Lock images in ascending id order to match deleteImagesByIds and avoid deadlocks.
    const imagePaths = await withTransaction(async (client) => {
      const thread = await client.query<{ id: string }>(
        "SELECT id FROM chat_threads WHERE id = $1 FOR UPDATE",
        [req.params.id]
      );
      if (!thread.rows[0]) {
        throw new HttpError(404, "Chat not found");
      }
      // Use the canonical lowercase UUID returned by PostgreSQL so the text
      // comparison against images.source_id works even if req.params.id was uppercase.
      const threadId = thread.rows[0].id;
      let paths: string[] = [];

      if (deleteImages) {
        const images = await client.query<{ id: string; relative_path: string }>(
          "SELECT id, relative_path FROM images WHERE source = 'chat' AND source_id = $1 ORDER BY id ASC FOR UPDATE",
          [threadId]
        );
        const lockedIds = images.rows.map((row) => row.id);
        paths = images.rows.map((row) => row.relative_path);
        if (lockedIds.length) {
          await client.query("DELETE FROM images WHERE id = ANY($1::uuid[])", [lockedIds]);
        }
      }

      await client.query("DELETE FROM chat_threads WHERE id = $1", [threadId]);
      return paths;
    });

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
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: err.message });
    }
    return res.status(500).json({ error: err instanceof Error ? err.message : "Could not delete this chat" });
  }
});

// Explicitly deny dotfiles and directory indexes so volume-stored secrets
// (such as .secrets/session-hmac.key) can never be served over /files.
app.use(
  "/files",
  express.static(filesRoot(), { fallthrough: false, dotfiles: "deny", index: false })
);

app.delete("/api/images", async (req, res) => {
  // Explicit gallery or in-app deletion removes rows and volume files without
  // requiring the parent chat thread or expert batch to be deleted.
  const { ids } = req.body ?? {};
  if (
    !Array.isArray(ids) ||
    ids.length < 1 ||
    ids.length > 100 ||
    ids.some((id) => typeof id !== "string")
  ) {
    return res.status(400).json({ error: "ids must be a non-empty array of at most 100 strings" });
  }
  try {
    const deleted = await deleteImagesByIds(ids);
    res.json({ deleted: deleted.length, ids: deleted });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "Could not delete images" });
  }
});

app.get("/api/images", async (req, res) => {
  // Pages are newest-first. A before/beforeId cursor stays correct after
  // deletions; offset remains for the first page and older clients. The
  // timestamp is formatted in SQL so microsecond ordering is not rounded
  // away by a JavaScript Date on the way back.
  const rawLimit = Number(req.query.limit);
  const limit =
    Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.max(Math.trunc(rawLimit), 1), 50) : 50;
  const rawOffset = Number(req.query.offset);
  const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.trunc(rawOffset) : 0;
  const before = typeof req.query.before === "string" ? req.query.before : "";
  const beforeId = typeof req.query.beforeId === "string" ? req.query.beforeId : "";
  const hasCursor = before.length > 0 || beforeId.length > 0;
  if (hasCursor) {
    const beforeDate = new Date(before);
    if (
      !before ||
      !ISO_TIMESTAMP_PATTERN.test(before) ||
      !UUID_PATTERN.test(beforeId) ||
      Number.isNaN(beforeDate.getTime())
    ) {
      return res.status(400).json({ error: "Invalid gallery cursor" });
    }
  }
  // Compute total and the requested page inside one SQL statement so both read
  // the same PostgreSQL MVCC snapshot and cannot report total < images.length
  // during concurrent generations or deletes.
  const querySql = hasCursor
    ? `WITH total_count AS (
         SELECT count(*)::int AS total FROM images
       ),
       page AS (
         SELECT id, relative_path, mime_type, vendor, model, prompt, source, created_at,
                to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS generated_at
         FROM images
         WHERE (created_at, id) < ($1::timestamptz, $2::uuid)
         ORDER BY created_at DESC, id DESC
         LIMIT $3
       )
       SELECT tc.total,
              p.id, p.relative_path, p.mime_type, p.vendor, p.model, p.prompt, p.source, p.generated_at
       FROM total_count tc
       LEFT JOIN page p ON true
       ORDER BY p.created_at DESC, p.id DESC`
    : `WITH total_count AS (
         SELECT count(*)::int AS total FROM images
       ),
       page AS (
         SELECT id, relative_path, mime_type, vendor, model, prompt, source, created_at,
                to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS generated_at
         FROM images
         ORDER BY created_at DESC, id DESC
         LIMIT $1 OFFSET $2
       )
       SELECT tc.total,
              p.id, p.relative_path, p.mime_type, p.vendor, p.model, p.prompt, p.source, p.generated_at
       FROM total_count tc
       LEFT JOIN page p ON true
       ORDER BY p.created_at DESC, p.id DESC`;
  try {
    const { rows } = await pool.query(querySql, hasCursor ? [before, beforeId, limit] : [limit, offset]);
    const total = rows[0]?.total ?? 0;
    const images = rows
      .filter((row) => row.id !== null)
      .map(({ total: _total, ...row }) => ({
        ...row,
        modelId: row.model,
        generatedAt: row.generated_at,
        url: `/files/${row.relative_path}`,
      }));
    res.json({ total, images });
  } catch (err) {
    const code = pgErrorCode(err);
    if (hasCursor && (code === "22007" || code === "22008")) {
      return res.status(400).json({ error: "Invalid gallery cursor" });
    }
    res.status(500).json({ error: err instanceof Error ? err.message : "Could not load images" });
  }
});

// Return JSON 404 for unknown /api/* paths instead of letting the SPA fallback
// serve dist/index.html with HTTP 200.
app.use("/api", (_req, res) => {
  res.status(404).json({ error: "API route not found" });
});

const clientDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "dist");
// Serve static assets first, then hand client-side routes back to the SPA.
app.use(express.static(clientDir));
app.use((req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD") return next();
  res.sendFile(path.join(clientDir, "index.html"));
});

// Keep JSON API error responses structured (e.g. malformed JSON or body > 2MB
// from express.json) and avoid leaking raw stack traces on /files 404s.
app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) return next(err);
  const status = errorStatus(err, 500);
  const type = err && typeof err === "object" && "type" in err ? String(err.type) : "";
  if (req.path.startsWith("/api/")) {
    if (type === "entity.parse.failed") {
      return res.status(400).json({ error: "Invalid JSON request body" });
    }
    if (type === "entity.too.large") {
      return res.status(413).json({ error: "Request body is too large" });
    }
    const message =
      status < 500 && err instanceof Error ? err.message : "Internal server error";
    return res.status(status).json({ error: message });
  }
  return res.status(status).send(status === 404 ? "Not found" : "Internal server error");
});

export async function start() {
  // Fail fast on missing infrastructure or provider credentials rather than
  // accepting traffic that cannot persist chats or complete generation flows.
  assertTlsGroupsSupported();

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
    throw new Error(
      "A persistent volume is required on Railway. Generated images (and the login session key when APP_PASSWORD is set) " +
        "are stored on the volume; without it, files are lost on every restart. Attach a volume at /data or set VOLUME_PATH."
    );
  }

  if (providerKeysConfigured && !passwordProtectionEnabled) {
    const passwordMsg =
      "APP_PASSWORD is required when OPENAI_API_KEY or GEMINI_API_KEY is set so only logged-in users can generate images.";
    if (process.env.RAILWAY_ENVIRONMENT || process.env.NODE_ENV === "production") {
      throw new Error(passwordMsg);
    }
    console.warn(`${passwordMsg} Running in read-only mode until APP_PASSWORD is set.`);
  } else if (!providerKeysConfigured) {
    console.warn(
      "No OPENAI_API_KEY or GEMINI_API_KEY: running in read-only mode (browse and log in only)."
    );
  } else if (!textGenerationAvailable()) {
    console.warn(
      `TEXT_PROVIDER=${config.textProvider} has no matching API key; text/LLM features are disabled until the key is set.`
    );
  }

  // Prepare persistent storage and schema before listening for requests.
  await ensureVolume();
  await initSessionAuth();
  await migrate();

  app.listen(config.port, "0.0.0.0", () => {
    console.log(`First Try AI™ listening on ${config.port}`);
    console.log(`Volume: ${filesRoot()}`);
    console.log(`Text: ${config.textProvider}`);
    console.log(
      `Image vendors: OpenAI=${hasOpenai} Google=${hasGemini} generation=${clientGenerationEnabled}`
    );
  });
}

// Start the HTTP listener only when this module is executed directly so tests
// can import `app` without binding a port or connecting to external services.
function isDirectEntrypoint(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (isDirectEntrypoint()) {
  start().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
