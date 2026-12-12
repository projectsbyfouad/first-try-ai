import express from "express";
import cors from "cors";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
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
import { migrate, pingDb, pool } from "./db.ts";
import { IMAGE_MODELS } from "./models.ts";
import { pingRedis } from "./redis.ts";
import { deleteImagesByIds, ensureVolume, filesRoot } from "./storage.ts";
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

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Gallery files are stored as /files/images/<uuid>.<ext>. Match that path so
// chat transcripts can drop deleted images even when a message predates imageIds.
function imageIdFromStoredUrl(url: unknown): string | null {
  if (typeof url !== "string") return null;
  const match = url.match(
    /\/images\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\.[a-z0-9]+)?(?:[/?#]|$)/i
  );
  return match ? match[1] : null;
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
    ? avoid.filter((item): item is string => typeof item === "string" && item.trim().length > 0).slice(0, 60)
    : [];
  try {
    const prompts = await generateIdeas({
      title: title.trim(),
      description: typeof description === "string" ? description.trim() : "",
      avoid: avoidList,
    });
    res.json({ prompts });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : "Could not generate ideas" });
  }
});

app.get("/api/collections", async (_req, res) => {
  // Load all collections with their ordered prompts and linked image IDs so
  // the Ideas page restores user-created lists across navigation and reloads.
  const { rows: collectionRows } = await pool.query(
    "SELECT id, title, description FROM collections ORDER BY created_at DESC"
  );
  if (!collectionRows.length) {
    return res.json({ collections: [] });
  }
  const { rows: promptRows } = await pool.query(
    "SELECT collection_id, body FROM collection_prompts ORDER BY position ASC"
  );
  const { rows: imageRows } = await pool.query(
    "SELECT collection_id, image_id FROM collection_images"
  );

  const promptsByCollection = new Map<string, string[]>();
  for (const row of promptRows) {
    const list = promptsByCollection.get(row.collection_id) ?? [];
    list.push(row.body);
    promptsByCollection.set(row.collection_id, list);
  }

  const imagesByCollection = new Map<string, string[]>();
  for (const row of imageRows) {
    const list = imagesByCollection.get(row.collection_id) ?? [];
    list.push(row.image_id);
    imagesByCollection.set(row.collection_id, list);
  }

  res.json({
    collections: collectionRows.map((row) => ({
      id: row.id,
      title: row.title,
      description: row.description,
      prompts: promptsByCollection.get(row.id) ?? [],
      imageIds: imagesByCollection.get(row.id) ?? [],
    })),
  });
});

app.post("/api/collections", async (req, res) => {
  // Persist a new collection and its initial prompt list atomically so a
  // partial failure cannot leave an empty collection without its prompts.
  const { title, description = "", prompts } = req.body ?? {};
  if (typeof title !== "string" || !title.trim()) {
    return res.status(400).json({ error: "A collection title is required" });
  }
  if (!Array.isArray(prompts) || prompts.some((p) => typeof p !== "string" || !p.trim())) {
    return res.status(400).json({ error: "Prompts must be an array of non-empty strings" });
  }
  const id = crypto.randomUUID();
  const cleanTitle = title.trim();
  const cleanDesc = typeof description === "string" ? description.trim() : "";
  const cleanPrompts = prompts.map((p: string) => p.trim());

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "INSERT INTO collections (id, title, description) VALUES ($1, $2, $3)",
      [id, cleanTitle, cleanDesc]
    );
    for (let i = 0; i < cleanPrompts.length; i += 1) {
      await client.query(
        "INSERT INTO collection_prompts (id, collection_id, body, position) VALUES ($1, $2, $3, $4)",
        [crypto.randomUUID(), id, cleanPrompts[i], i]
      );
    }
    await client.query("COMMIT");
    res.status(201).json({
      id,
      title: cleanTitle,
      description: cleanDesc,
      prompts: cleanPrompts,
      imageIds: [],
    });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(500).json({ error: err instanceof Error ? err.message : "Could not save collection" });
  } finally {
    client.release();
  }
});

app.patch("/api/collections/:id", async (req, res) => {
  // Update a collection's title and/or description without touching its prompts or images.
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

  try {
    const existing = await pool.query(
      "SELECT id, title, description FROM collections WHERE id = $1",
      [req.params.id]
    );
    if (!existing.rowCount) {
      return res.status(404).json({ error: "Collection not found" });
    }
    const current = existing.rows[0] as { id: string; title: string; description: string };
    const nextTitle = title !== undefined ? title.trim() : current.title;
    const nextDesc = description !== undefined ? description.trim() : current.description;

    await pool.query(
      "UPDATE collections SET title = $1, description = $2 WHERE id = $3",
      [nextTitle, nextDesc, req.params.id]
    );
    res.json({ id: req.params.id, title: nextTitle, description: nextDesc });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "Could not update collection" });
  }
});

app.delete("/api/collections/:id", async (req, res) => {
  // Delete a collection; cascading foreign keys clean up its prompts and image links.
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
  // Replace a collection's prompt list in a transaction when regenerating.
  const { prompts } = req.body ?? {};
  if (!Array.isArray(prompts) || prompts.some((p) => typeof p !== "string" || !p.trim())) {
    return res.status(400).json({ error: "Prompts must be an array of non-empty strings" });
  }
  const cleanPrompts = prompts.map((p: string) => p.trim());
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const existing = await client.query("SELECT id FROM collections WHERE id = $1", [req.params.id]);
    if (!existing.rowCount) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Collection not found" });
    }
    await client.query("DELETE FROM collection_prompts WHERE collection_id = $1", [req.params.id]);
    for (let i = 0; i < cleanPrompts.length; i += 1) {
      await client.query(
        "INSERT INTO collection_prompts (id, collection_id, body, position) VALUES ($1, $2, $3, $4)",
        [crypto.randomUUID(), req.params.id, cleanPrompts[i], i]
      );
    }
    await client.query("COMMIT");
    res.json({ prompts: cleanPrompts });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(500).json({ error: err instanceof Error ? err.message : "Could not update prompts" });
  } finally {
    client.release();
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
  const targets = new Set<string>(collectionIds);
  if (syncId) targets.add(syncId);
  if (!targets.size) {
    return res.status(400).json({ error: "Choose at least one collection" });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (syncId) {
      const existing = await client.query("SELECT id FROM collections WHERE id = $1", [syncId]);
      if (!existing.rowCount) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: "Collection not found" });
      }
      // Remove memberships the user unchecked. Images not in the request stay
      // only when the client is doing an additive add to other collections.
      await client.query(
        `DELETE FROM collection_images
         WHERE collection_id = $1
           AND NOT (image_id = ANY($2::uuid[]))`,
        [syncId, imageIds]
      );
    }
    for (const collectionId of targets) {
      for (const imageId of imageIds) {
        await client.query(
          "INSERT INTO collection_images (collection_id, image_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
          [collectionId, imageId]
        );
      }
    }
    await client.query("COMMIT");
    res.json({ ok: true });
  } catch (err) {
    await client.query("ROLLBACK");
    const code = err && typeof err === "object" && "code" in err ? String(err.code) : "";
    if (code === "23503") {
      return res.status(400).json({ error: "One or more images or collections do not exist" });
    }
    res.status(500).json({ error: err instanceof Error ? err.message : "Could not save collection images" });
  } finally {
    client.release();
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
  const prompt = String(req.body?.prompt ?? "").trim();
  if (!prompt) return res.status(400).json({ error: "Prompt is required" });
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
  if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(400).json({ error: "Invalid batch id" });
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
  const surveyLength = Math.min(8, Math.max(3, Number(req.body?.surveyLength) || 3));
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

    // Prune image entries from persisted chat messages when the underlying
    // gallery record has been deleted so the thread never renders broken
    // image placeholders.
    const rawMessages = Array.isArray(row.messages) ? row.messages : [];
    const referencedIds = new Set<string>();
    for (const msg of rawMessages) {
      if (msg?.role === "images" && Array.isArray(msg.urls)) {
        msg.urls.forEach((url: unknown, i: number) => {
          const id = (Array.isArray(msg.imageIds) && typeof msg.imageIds[i] === "string" ? msg.imageIds[i] : null) ?? imageIdFromStoredUrl(url);
          if (id && UUID_PATTERN.test(id)) referencedIds.add(id);
        });
      }
    }
    let existingIds = new Set<string>();
    if (referencedIds.size > 0) {
      const { rows: imageRows } = await pool.query<{ id: string }>(
        "SELECT id FROM images WHERE id = ANY($1::uuid[])",
        [[...referencedIds]]
      );
      existingIds = new Set(imageRows.map((r) => r.id));
    }
    const messages = rawMessages.flatMap((msg: any) => {
      if (msg?.role !== "images" || !Array.isArray(msg.urls)) return [msg];
      const keepIndices: number[] = [];
      msg.urls.forEach((url: unknown, i: number) => {
        const id = (Array.isArray(msg.imageIds) && typeof msg.imageIds[i] === "string" ? msg.imageIds[i] : null) ?? imageIdFromStoredUrl(url);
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
        Math.min(8, Math.max(3, Number(surveyLength) || 3)),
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
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 50);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const before = typeof req.query.before === "string" ? req.query.before : "";
  const beforeId = typeof req.query.beforeId === "string" ? req.query.beforeId : "";
  const hasCursor = before.length > 0 || beforeId.length > 0;
  if (hasCursor) {
    const beforeDate = new Date(before);
    if (!before || !UUID_PATTERN.test(beforeId) || Number.isNaN(beforeDate.getTime())) {
      return res.status(400).json({ error: "Invalid gallery cursor" });
    }
  }
  const listSql = hasCursor
    ? `SELECT id, relative_path, mime_type, vendor, model, prompt, source,
              to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS generated_at
       FROM images
       WHERE (created_at, id) < ($1::timestamptz, $2::uuid)
       ORDER BY created_at DESC, id DESC
       LIMIT $3`
    : `SELECT id, relative_path, mime_type, vendor, model, prompt, source,
              to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS generated_at
       FROM images
       ORDER BY created_at DESC, id DESC
       LIMIT $1 OFFSET $2`;
  try {
    const [{ rows }, countResult] = await Promise.all([
      pool.query(listSql, hasCursor ? [before, beforeId, limit] : [limit, offset]),
      pool.query("SELECT count(*)::int AS total FROM images"),
    ]);
    res.json({
      total: countResult.rows[0].total,
      images: rows.map((row) => ({
        ...row,
        modelId: row.model,
        generatedAt: row.generated_at,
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

start().catch((err) => {
  console.error(err);
  process.exit(1);
});
