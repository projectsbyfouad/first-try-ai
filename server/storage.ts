import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { config } from "./config.ts";
import { pool } from "./db.ts";

const IMAGE_ID_PATTERN = /^[0-9a-f-]{36}$/i;

// The volume contains durable binary files; metadata remains in Postgres so
// gallery queries can paginate without scanning the filesystem.
export async function ensureVolume() {
  await mkdir(path.join(config.volumePath, "images"), { recursive: true });
}

export function filesRoot() {
  return config.volumePath;
}

export async function saveGeneratedImage(input: {
  buffer: Buffer;
  mimeType: string;
  vendor?: string;
  model?: string;
  prompt?: string;
  source?: string;
  sourceId?: string;
}) {
  // Use opaque filenames and keep provider output bytes unchanged. Store the
  // database row alongside the relative path so deletion and serving can use
  // the same canonical file location.
  const id = randomUUID();
  const ext = input.mimeType.includes("webp")
    ? "webp"
    : input.mimeType.includes("jpeg")
      ? "jpg"
      : "png";
  const relativePath = path.join("images", `${id}.${ext}`).replaceAll("\\", "/");
  const filePath = path.join(config.volumePath, relativePath);
  await writeFile(filePath, input.buffer);

  const client = await pool.connect();
  try {
    // Hold a share lock on the originating chat for the whole insert. Chat
    // deletion takes a conflicting lock, so a generation that finishes during
    // delete either lands in the delete's image set or is rejected because
    // the thread is already gone — never an image row pointing at a deleted chat.
    await client.query("BEGIN");
    if (input.source === "chat" && input.sourceId) {
      if (!IMAGE_ID_PATTERN.test(input.sourceId)) {
        throw new Error("Chat no longer exists");
      }
      const thread = await client.query("SELECT id FROM chat_threads WHERE id = $1 FOR SHARE", [
        input.sourceId,
      ]);
      if (!thread.rowCount) throw new Error("Chat no longer exists");
    }
    await client.query(
      `INSERT INTO images (id, relative_path, mime_type, vendor, model, prompt, source, source_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        id,
        relativePath,
        input.mimeType,
        input.vendor ?? null,
        input.model ?? null,
        input.prompt ?? null,
        input.source ?? null,
        input.sourceId ?? null,
      ]
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    await unlink(filePath).catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  return { id, url: `/files/${relativePath}` };
}

/**
 * Remove image metadata rows and their volume files. Collection links cascade
 * via foreign keys. Callers may run this outside an existing transaction.
 */
export async function deleteImagesByIds(ids: string[]): Promise<string[]> {
  const unique = [...new Set(ids.filter((id) => IMAGE_ID_PATTERN.test(id)))];
  if (!unique.length) return [];

  const client = await pool.connect();
  let relativePaths: string[] = [];
  let deletedIds: string[] = [];

  try {
    await client.query("BEGIN");
    const { rows } = await client.query<{ id: string; relative_path: string }>(
      `SELECT id, relative_path FROM images WHERE id = ANY($1::uuid[]) FOR UPDATE`,
      [unique]
    );
    deletedIds = rows.map((row) => row.id);
    relativePaths = rows.map((row) => row.relative_path);
    if (deletedIds.length) {
      await client.query(`DELETE FROM images WHERE id = ANY($1::uuid[])`, [deletedIds]);
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  const volume = path.resolve(filesRoot());
  await Promise.allSettled(
    relativePaths.map((relativePath) => {
      const filePath = path.resolve(volume, relativePath);
      const relativeToVolume = path.relative(volume, filePath);
      if (relativeToVolume.startsWith("..") || path.isAbsolute(relativeToVolume)) {
        return Promise.resolve();
      }
      return unlink(filePath);
    })
  );

  return deletedIds;
}
