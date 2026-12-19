/**
 * HTTP integration tests for server/index.ts and server/storage.ts verifying
 * input validation, transactional locking, snapshot consistency, error status
 * propagation, and file cleanup on failure.
 */
import fs from "node:fs/promises";
import http from "node:http";
import type { Socket } from "node:net";
import os from "node:os";
import path from "node:path";
import { Duplex } from "node:stream";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type AppResponse = {
  status: number;
  headers: Record<string, string | string[]>;
  text: string;
  json: () => any;
};

/**
 * Dispatch an HTTP request directly through the Express app over an in-memory
 * Duplex stream so every middleware (express.json, auth, static, error handler)
 * runs without opening a TCP socket.
 */
function dispatchToApp(
  app: http.RequestListener,
  opts: { method?: string; path: string; headers?: Record<string, string>; body?: string }
): Promise<AppResponse> {
  return new Promise((resolve, reject) => {
    const rawChunks: Buffer[] = [];
    const socket = new Duplex({
      read() {},
      write(chunk, _enc, cb) {
        rawChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        cb();
      },
    }) as unknown as Socket;
    (socket as any).remoteAddress = "127.0.0.1";
    (socket as any).encrypted = false;
    (socket as any).setTimeout = () => socket;
    (socket as any).setNoDelay = () => socket;
    (socket as any).setKeepAlive = () => socket;

    const req = new http.IncomingMessage(socket);
    req.method = opts.method ?? "GET";
    req.url = opts.path;
    // Mark req.complete = true when the request stream ends, matching Node's
    // HTTP parser so IncomingMessage._destroy does not treat the body as
    // prematurely truncated and destroy the socket before async handlers respond.
    req.on("end", () => {
      req.complete = true;
    });
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(opts.headers ?? {})) {
      headers[k.toLowerCase()] = v;
    }
    const bodyBuf = opts.body !== undefined ? Buffer.from(opts.body, "utf8") : undefined;
    if (bodyBuf !== undefined && !headers["content-length"]) {
      headers["content-length"] = String(bodyBuf.length);
    }
    req.headers = headers;

    const res = new http.ServerResponse(req);
    res.assignSocket(socket);
    res.on("error", reject);
    res.on("finish", () => {
      const raw = Buffer.concat(rawChunks).toString("utf8");
      const sep = raw.indexOf("\r\n\r\n");
      const headerBlock = sep >= 0 ? raw.slice(0, sep) : "";
      let bodyText = sep >= 0 ? raw.slice(sep + 4) : "";
      const parsedHeaders: Record<string, string | string[]> = {};
      for (const line of headerBlock.split("\r\n").slice(1)) {
        const colon = line.indexOf(":");
        if (colon < 0) continue;
        const name = line.slice(0, colon).trim().toLowerCase();
        const value = line.slice(colon + 1).trim();
        const existing = parsedHeaders[name];
        if (existing === undefined) parsedHeaders[name] = value;
        else if (Array.isArray(existing)) existing.push(value);
        else parsedHeaders[name] = [existing, value];
      }
      // Decode chunked transfer encoding when Express streams a response (e.g. sendFile/static).
      if (String(parsedHeaders["transfer-encoding"] ?? "").toLowerCase().includes("chunked")) {
        let decoded = "";
        let idx = 0;
        while (idx < bodyText.length) {
          const crlf = bodyText.indexOf("\r\n", idx);
          if (crlf < 0) break;
          const size = parseInt(bodyText.slice(idx, crlf), 16);
          if (!Number.isFinite(size) || size === 0) break;
          decoded += bodyText.slice(crlf + 2, crlf + 2 + size);
          idx = crlf + 2 + size + 2;
        }
        bodyText = decoded;
      }
      resolve({
        status: res.statusCode,
        headers: parsedHeaders,
        text: bodyText,
        json: () => JSON.parse(bodyText),
      });
    });

    app(req, res);
    if (bodyBuf !== undefined) req.push(bodyBuf);
    req.push(null);
  });
}

const poolQueryMock = vi.fn();
const poolConnectMock = vi.fn();
const pingRedisMock = vi.fn();
const createSurveyQuestionMock = vi.fn();
const optimizePromptMock = vi.fn();
const generateImageMock = vi.fn();
const deleteImagesByIdsMock = vi.fn();

const VALID_UUID_A = "11111111-1111-4111-8111-111111111111";
const VALID_UUID_B = "22222222-2222-4222-8222-222222222222";
const VALID_UUID_C = "33333333-3333-4333-8333-333333333333";
const FAKE_36_HYPHENS = "------------------------------------";

describe("API routes bug and race-condition fixes", () => {
  const originalEnv = { ...process.env };
  let volumeDir: string;
  let appListener: http.RequestListener;
  let authCookie: string;

  function makeMockClient(handler: (sql: string, params?: unknown[]) => Promise<any>) {
    const query = vi.fn(handler);
    const release = vi.fn();
    return { query, release };
  }

  beforeAll(async () => {
    vi.resetModules();
    volumeDir = await fs.mkdtemp(path.join(os.tmpdir(), "ftai-routes-"));
    await fs.mkdir(path.join(volumeDir, "images"), { recursive: true });
    await fs.mkdir(path.join(volumeDir, ".secrets"), { recursive: true });
    await fs.writeFile(path.join(volumeDir, ".secrets", "session-hmac.key"), Buffer.alloc(32, 7));

    process.env = {
      ...originalEnv,
      APP_PASSWORD: "secret-password",
      OPENAI_API_KEY: "sk-test-key",
      VOLUME_PATH: volumeDir,
      NODE_ENV: "test",
      DATABASE_URL: "postgres://localhost/test",
      REDIS_URL: "redis://localhost:6379",
    };

    vi.doMock("./db.ts", async () => {
      const withTransaction = async <T>(fn: (client: any) => Promise<T>): Promise<T> => {
        const client = await poolConnectMock();
        let destroyClient = false;
        try {
          await client.query("BEGIN");
          const result = await fn(client);
          await client.query("COMMIT");
          return result;
        } catch (err) {
          try {
            await client.query("ROLLBACK");
          } catch {
            destroyClient = true;
          }
          throw err;
        } finally {
          client.release(destroyClient);
        }
      };
      return {
        pool: {
          query: (...args: unknown[]) => poolQueryMock(...args),
          connect: (...args: unknown[]) => poolConnectMock(...args),
        },
        withTransaction,
        migrate: vi.fn(),
        pingDb: vi.fn().mockResolvedValue(undefined),
      };
    });

    vi.doMock("./redis.ts", () => ({
      redis: { eval: vi.fn() },
      pingRedis: (...args: unknown[]) => pingRedisMock(...args),
    }));

    vi.doMock("./ai.ts", () => ({
      createSurveyQuestion: (...args: unknown[]) => createSurveyQuestionMock(...args),
      optimizePrompt: (...args: unknown[]) => optimizePromptMock(...args),
      summarizeChatTitle: vi.fn().mockResolvedValue("Test title"),
      generateIdeas: vi.fn().mockResolvedValue(["idea 1"]),
      generateImage: (...args: unknown[]) => generateImageMock(...args),
    }));

    vi.doMock("./storage.ts", async () => {
      const actual = await vi.importActual<typeof import("./storage.ts")>("./storage.ts");
      return {
        ...actual,
        deleteImagesByIds: (...args: unknown[]) => deleteImagesByIdsMock(...args),
      };
    });

    const sessionAuth = await import("./session-auth.ts");
    await sessionAuth.initSessionAuth();
    const { app } = await import("./index.ts");
    appListener = app;

    // Log in once to obtain a valid session cookie for authenticated API tests.
    const loginRes = await dispatchToApp(appListener, {
      method: "POST",
      path: "/api/auth/login",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "secret-password" }),
    });
    expect(loginRes.status).toBe(200);
    const setCookieHeader = loginRes.headers["set-cookie"];
    const setCookie = Array.isArray(setCookieHeader) ? setCookieHeader[0] : (setCookieHeader ?? "");
    authCookie = setCookie.split(";")[0];
    expect(authCookie).toContain("first_try_session=");
  });

  afterAll(async () => {
    process.env = originalEnv;
    await fs.rm(volumeDir, { recursive: true, force: true });
    vi.doUnmock("./db.ts");
    vi.doUnmock("./redis.ts");
    vi.doUnmock("./ai.ts");
    vi.doUnmock("./storage.ts");
  });

  beforeEach(() => {
    poolQueryMock.mockReset();
    poolConnectMock.mockReset();
    pingRedisMock.mockReset().mockResolvedValue(undefined);
    createSurveyQuestionMock.mockReset();
    optimizePromptMock.mockReset();
    generateImageMock.mockReset();
    deleteImagesByIdsMock.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  function apiFetch(
    pathname: string,
    init: { method?: string; headers?: Record<string, string>; body?: string } = {}
  ) {
    return dispatchToApp(appListener, {
      method: init.method ?? "GET",
      path: pathname,
      headers: {
        Cookie: authCookie,
        ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
      body: init.body,
    });
  }

  it("handles GET /api/collections atomically in one query and catches DB errors without crashing", async () => {
    poolQueryMock.mockResolvedValueOnce({
      rows: [
        {
          id: VALID_UUID_A,
          title: "Cats",
          description: "Fluffy",
          prompts: ["cat 1", "cat 2"],
          image_ids: [VALID_UUID_B],
        },
      ],
    });

    const okRes = await apiFetch("/api/collections");
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({
      collections: [
        {
          id: VALID_UUID_A,
          title: "Cats",
          description: "Fluffy",
          prompts: ["cat 1", "cat 2"],
          imageIds: [VALID_UUID_B],
        },
      ],
    });
    expect(poolQueryMock).toHaveBeenCalledTimes(1);

    poolQueryMock.mockRejectedValueOnce(new Error("database unavailable"));
    const errRes = await apiFetch("/api/collections");
    expect(errRes.status).toBe(500);
    expect(await errRes.json()).toEqual({ error: "database unavailable" });
  });

  it("handles pool.connect() errors cleanly and destroys broken clients when ROLLBACK fails", async () => {
    poolConnectMock.mockRejectedValueOnce(new Error("pool exhausted"));
    const connectErrRes = await apiFetch("/api/collections", {
      method: "POST",
      body: JSON.stringify({ title: "Dinosaurs", prompts: ["T-Rex"] }),
    });
    expect(connectErrRes.status).toBe(500);
    expect(await connectErrRes.json()).toEqual({ error: "pool exhausted" });

    const client = makeMockClient(async (sql) => {
      if (sql === "BEGIN") return { rows: [] };
      if (sql === "ROLLBACK") throw new Error("socket closed");
      throw new Error("insert failed");
    });
    poolConnectMock.mockResolvedValueOnce(client);

    const rollbackErrRes = await apiFetch("/api/collections", {
      method: "POST",
      body: JSON.stringify({ title: "Dinosaurs", prompts: ["T-Rex"] }),
    });
    expect(rollbackErrRes.status).toBe(500);
    expect(client.release).toHaveBeenCalledWith(true);
  });

  it("validates UUIDs and performs atomic partial updates on PATCH /api/collections/:id", async () => {
    const badRes = await apiFetch(`/api/collections/${FAKE_36_HYPHENS}`, {
      method: "PATCH",
      body: JSON.stringify({ title: "New title" }),
    });
    expect(badRes.status).toBe(400);
    expect(poolQueryMock).not.toHaveBeenCalled();

    // Only title should appear in SET so a concurrent description PATCH is not clobbered.
    poolQueryMock.mockResolvedValueOnce({
      rows: [{ id: VALID_UUID_A, title: "Updated", description: "Preserved" }],
    });
    const okRes = await apiFetch(`/api/collections/${VALID_UUID_A}`, {
      method: "PATCH",
      body: JSON.stringify({ title: "Updated" }),
    });
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({
      id: VALID_UUID_A,
      title: "Updated",
      description: "Preserved",
    });
    expect(poolQueryMock).toHaveBeenCalledTimes(1);
    const [sql] = poolQueryMock.mock.calls[0] as [string];
    expect(sql).toContain("UPDATE collections SET title = $2 WHERE id = $1 RETURNING");
    expect(sql).not.toContain("description =");

    // Concurrent delete yields 0 returned rows -> 404.
    poolQueryMock.mockResolvedValueOnce({ rows: [] });
    const missingRes = await apiFetch(`/api/collections/${VALID_UUID_A}`, {
      method: "PATCH",
      body: JSON.stringify({ title: "Ghost" }),
    });
    expect(missingRes.status).toBe(404);
  });

  it("locks the parent collection FOR UPDATE when replacing prompts on PUT /api/collections/:id/prompts", async () => {
    const badRes = await apiFetch("/api/collections/not-a-uuid/prompts", {
      method: "PUT",
      body: JSON.stringify({ prompts: ["A"] }),
    });
    expect(badRes.status).toBe(400);

    const executedSql: string[] = [];
    const client = makeMockClient(async (sql) => {
      executedSql.push(sql);
      if (sql.includes("FOR UPDATE")) return { rowCount: 1, rows: [{ id: VALID_UUID_A }] };
      return { rowCount: 1, rows: [] };
    });
    poolConnectMock.mockResolvedValueOnce(client);

    const okRes = await apiFetch(`/api/collections/${VALID_UUID_A}/prompts`, {
      method: "PUT",
      body: JSON.stringify({ prompts: ["Prompt 1", "Prompt 2"] }),
    });
    expect(okRes.status).toBe(200);
    expect(executedSql[1]).toContain("SELECT id FROM collections WHERE id = $1 FOR UPDATE");
    expect(executedSql[2]).toContain("DELETE FROM collection_prompts");
    expect(executedSql[3]).toContain("INSERT INTO collection_prompts");
  });

  it("locks collections then images in sorted order on POST /api/collections/images", async () => {
    const queries: Array<{ sql: string; params: unknown[] | undefined }> = [];
    const client = makeMockClient(async (sql, params) => {
      queries.push({ sql, params });
      if (sql.includes("FROM collections WHERE id = ANY")) {
        return { rows: [{ id: VALID_UUID_A }, { id: VALID_UUID_B }] };
      }
      if (sql.includes("FROM images WHERE id = ANY")) {
        return { rows: [{ id: VALID_UUID_B }, { id: VALID_UUID_C }] };
      }
      return { rows: [], rowCount: 1 };
    });
    poolConnectMock.mockResolvedValueOnce(client);

    const res = await apiFetch("/api/collections/images", {
      method: "POST",
      body: JSON.stringify({
        collectionIds: [VALID_UUID_B.toUpperCase()],
        syncCollectionId: VALID_UUID_A.toUpperCase(),
        imageIds: [VALID_UUID_C.toUpperCase(), VALID_UUID_B, VALID_UUID_C],
      }),
    });
    expect(res.status).toBe(200);

    const colLock = queries.find((q) => q.sql.includes("FROM collections WHERE id = ANY"));
    const imgLock = queries.find((q) => q.sql.includes("FROM images WHERE id = ANY"));
    const delQuery = queries.find((q) => q.sql.includes("DELETE FROM collection_images"));
    const insQuery = queries.find((q) => q.sql.includes("INSERT INTO collection_images"));

    expect(colLock?.sql).toContain("ORDER BY id ASC FOR UPDATE");
    expect(colLock?.params).toEqual([[VALID_UUID_A, VALID_UUID_B]]);
    expect(imgLock?.sql).toContain("ORDER BY id ASC FOR KEY SHARE");
    expect(imgLock?.params).toEqual([[VALID_UUID_B, VALID_UUID_C]]);
    expect(queries.indexOf(colLock!)).toBeLessThan(queries.indexOf(imgLock!));
    expect(queries.indexOf(imgLock!)).toBeLessThan(queries.indexOf(delQuery!));
    expect(queries.indexOf(delQuery!)).toBeLessThan(queries.indexOf(insQuery!));
  });

  it("validates models/sourceId up front and propagates 429 on POST /api/images/generate", async () => {
    const unknownModelRes = await apiFetch("/api/images/generate", {
      method: "POST",
      body: JSON.stringify({
        prompt: "A fox",
        orientation: "square",
        modelIds: ["does-not-exist"],
      }),
    });
    expect(unknownModelRes.status).toBe(400);
    expect(generateImageMock).not.toHaveBeenCalled();

    // Missing chat fails fast with 404 before calling any paid image provider.
    poolQueryMock.mockResolvedValueOnce({ rowCount: 0, rows: [] });
    const missingChatRes = await apiFetch("/api/images/generate", {
      method: "POST",
      body: JSON.stringify({
        prompt: "A fox",
        orientation: "square",
        modelIds: ["gpt-image-2.6-flare"],
        source: "chat",
        sourceId: VALID_UUID_A,
      }),
    });
    expect(missingChatRes.status).toBe(404);
    expect(generateImageMock).not.toHaveBeenCalled();

    // Throttled provider errors propagate 429 instead of 502.
    poolQueryMock.mockResolvedValueOnce({ rowCount: 1, rows: [{ id: VALID_UUID_A }] });
    const throttleErr = Object.assign(new Error("Throttled"), { status: 429 });
    generateImageMock.mockRejectedValueOnce(throttleErr);
    const throttledRes = await apiFetch("/api/images/generate", {
      method: "POST",
      body: JSON.stringify({
        prompt: "A fox",
        orientation: "square",
        modelIds: ["gpt-image-2.6-flare"],
        source: "chat",
        sourceId: VALID_UUID_A,
      }),
    });
    expect(throttledRes.status).toBe(429);
  });

  it("validates survey/optimize payloads and propagates 429 throttle status", async () => {
    const badAnswers = await apiFetch("/api/chat/survey", {
      method: "POST",
      body: JSON.stringify({
        idea: "A fox",
        orientation: "square",
        answers: "not-an-array",
      }),
    });
    expect(badAnswers.status).toBe(400);

    const badRevision = await apiFetch("/api/prompts/optimize", {
      method: "POST",
      body: JSON.stringify({
        idea: "A fox",
        orientation: "square",
        answers: [],
        revision: 42,
      }),
    });
    expect(badRevision.status).toBe(400);

    createSurveyQuestionMock.mockRejectedValueOnce(
      Object.assign(new Error("Throttled"), { status: 429 })
    );
    const throttledSurvey = await apiFetch("/api/chat/survey", {
      method: "POST",
      body: JSON.stringify({
        idea: "A fox",
        orientation: "square",
        answers: [],
        questionNumber: 1,
        totalQuestions: 3,
      }),
    });
    expect(throttledSurvey.status).toBe(429);
  });

  it("rejects non-string expert batch prompts and 36-hyphen fake UUIDs", async () => {
    const objPromptRes = await apiFetch("/api/expert/batches", {
      method: "POST",
      body: JSON.stringify({ prompt: { bad: true } }),
    });
    expect(objPromptRes.status).toBe(400);
    expect(poolQueryMock).not.toHaveBeenCalled();

    const fakeUuidRes = await apiFetch(`/api/expert/batches/${FAKE_36_HYPHENS}`, {
      method: "PUT",
    });
    expect(fakeUuidRes.status).toBe(400);
  });

  it("normalizes float surveyLength, handles uppercase image UUIDs, and validates PATCH archived", async () => {
    poolQueryMock.mockResolvedValueOnce({
      rows: [
        {
          id: VALID_UUID_A,
          title: "New chat",
          archived: false,
          orientation: null,
          survey_length: 5,
          idea: null,
          revision: null,
          messages: [],
          updated_at: "2026-12-18T00:00:00.000Z",
        },
      ],
    });
    const createRes = await apiFetch("/api/chats", {
      method: "POST",
      body: JSON.stringify({ surveyLength: 4.7 }),
    });
    expect(createRes.status).toBe(201);
    expect(poolQueryMock.mock.calls[0][1][1]).toBe(5);

    // Uppercase image UUID in chat messages should match Postgres lowercase UUID and stay intact.
    poolQueryMock
      .mockResolvedValueOnce({
        rows: [
          {
            id: VALID_UUID_A,
            title: "Fox",
            archived: false,
            orientation: "square",
            survey_length: 3,
            idea: "Fox",
            revision: "",
            messages: [
              {
                id: "m1",
                role: "images",
                urls: [`/files/images/${VALID_UUID_B.toUpperCase()}.png`, `/files/images/${VALID_UUID_C}.png`],
                models: ["m1", "m2"],
                imageIds: [VALID_UUID_B.toUpperCase(), ""],
              },
            ],
            updated_at: "2026-12-18T00:00:00.000Z",
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [{ id: VALID_UUID_B }],
      });

    const getRes = await apiFetch(`/api/chats/${VALID_UUID_A}`);
    expect(getRes.status).toBe(200);
    const chat = await getRes.json();
    expect(chat.messages).toHaveLength(1);
    expect(chat.messages[0].urls).toEqual([`/files/images/${VALID_UUID_B.toUpperCase()}.png`]);

    // PATCH with invalid archived alongside valid title must return 400.
    const badPatch = await apiFetch(`/api/chats/${VALID_UUID_A}`, {
      method: "PATCH",
      body: JSON.stringify({ title: "Renamed", archived: "yes" }),
    });
    expect(badPatch.status).toBe(400);
  });

  it("locks chat images in deterministic order and uses canonical lowercase thread ID on DELETE /api/chats/:id", async () => {
    const queries: Array<{ sql: string; params: unknown[] | undefined }> = [];
    const client = makeMockClient(async (sql, params) => {
      queries.push({ sql, params });
      if (sql.includes("FROM chat_threads WHERE id = $1 FOR UPDATE")) {
        return { rows: [{ id: VALID_UUID_A }] };
      }
      if (sql.includes("FROM images WHERE source = 'chat'")) {
        return { rows: [{ id: VALID_UUID_B, relative_path: `images/${VALID_UUID_B}.png` }] };
      }
      return { rows: [], rowCount: 1 };
    });
    poolConnectMock.mockResolvedValueOnce(client);

    const res = await apiFetch(`/api/chats/${VALID_UUID_A.toUpperCase()}?deleteImages=true`, {
      method: "DELETE",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deletedImages: 1 });

    const imgSelect = queries.find((q) => q.sql.includes("FROM images WHERE source = 'chat'"));
    expect(imgSelect?.sql).toContain("ORDER BY id ASC FOR UPDATE");
    expect(imgSelect?.params).toEqual([VALID_UUID_A]);
  });

  it("validates gallery pagination/cursor strictly and fetches total + rows in one CTE query", async () => {
    const badCursor = await apiFetch(`/api/images?before=1&beforeId=${VALID_UUID_A}`);
    expect(badCursor.status).toBe(400);

    // Out-of-range calendar dates (Feb 31) rejected by Postgres with 22008 map to 400.
    poolQueryMock.mockRejectedValueOnce(Object.assign(new Error("out of range"), { code: "22008" }));
    const feb31Res = await apiFetch(
      `/api/images?before=2026-02-31T00:00:00Z&beforeId=${VALID_UUID_A}`
    );
    expect(feb31Res.status).toBe(400);

    // Float limit/offset are truncated to integers; single CTE query returns total + images.
    poolQueryMock.mockClear();
    poolQueryMock.mockResolvedValueOnce({
      rows: [
        {
          total: 1,
          id: VALID_UUID_A,
          relative_path: `images/${VALID_UUID_A}.png`,
          mime_type: "image/png",
          vendor: "OpenAI",
          model: "gpt-image-2.6-flare",
          prompt: "A fox",
          source: "chat",
          generated_at: "2026-12-18T12:00:00.123456Z",
        },
      ],
    });
    const okRes = await apiFetch("/api/images?limit=12.9&offset=3.7");
    expect(okRes.status).toBe(200);
    expect(poolQueryMock).toHaveBeenCalledTimes(1);
    expect(poolQueryMock.mock.calls[0][1]).toEqual([12, 3]);
    const data = await okRes.json();
    expect(data.total).toBe(1);
    expect(data.images).toHaveLength(1);
    expect(data.images[0].generatedAt).toBe("2026-12-18T12:00:00.123456Z");
  });

  it("returns JSON errors for malformed JSON and unknown /api routes, and denies dotfiles under /files", async () => {
    const malformedJson = await dispatchToApp(appListener, {
      method: "POST",
      path: "/api/chats",
      headers: { Cookie: authCookie, "Content-Type": "application/json" },
      body: "{not-json",
    });
    expect(malformedJson.status).toBe(400);
    expect(await malformedJson.json()).toEqual({ error: "Invalid JSON request body" });

    const missingApi = await apiFetch("/api/does-not-exist");
    expect(missingApi.status).toBe(404);
    expect(await missingApi.json()).toEqual({ error: "API route not found" });

    const dotfileRes = await apiFetch("/files/.secrets/session-hmac.key");
    expect([403, 404]).toContain(dotfileRes.status);
  });

  it("unlinks the written file if pool.connect() fails inside saveGeneratedImage", async () => {
    const { saveGeneratedImage } = await import("./storage.ts");
    poolConnectMock.mockRejectedValueOnce(new Error("db connection refused"));

    await expect(
      saveGeneratedImage({
        buffer: Buffer.from("fake-image-bytes"),
        mimeType: "image/png",
        source: "chat",
        sourceId: VALID_UUID_A,
      })
    ).rejects.toThrow("db connection refused");

    const remainingFiles = await fs.readdir(path.join(volumeDir, "images"));
    expect(remainingFiles).toEqual([]);
  });
});
