import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { config } from "./config.ts";
import { withTransaction } from "./db.ts";

/** Canonical 8-4-4-4-12 UUID format accepted by PostgreSQL uuid columns. */
export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function statusError(status: number, message: string): Error & { status: number } {
  const err = new Error(message) as Error & { status: number };
  err.status = status;
  return err;
}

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

  try {
    // Wrap connection checkout and transaction inside one try/catch so even a
    // pool.connect() failure unlinks the written binary instead of leaking an
    // orphaned file on the volume.
    await withTransaction(async (client) => {
      // Hold a share lock on the originating chat or expert batch for the whole
      // insert. Chat deletion takes a conflicting FOR UPDATE lock, so a
      // generation finishing during delete either lands in the delete's image
      // set or is rejected because the parent is already gone.
      const normalizedSourceId =
        input.sourceId && UUID_PATTERN.test(input.sourceId)
          ? input.sourceId.toLowerCase()
          : input.sourceId;
      if (input.source === "chat" && input.sourceId) {
        if (!UUID_PATTERN.test(input.sourceId)) {
          throw statusError(400, "Invalid chat id");
        }
        const thread = await client.query("SELECT id FROM chat_threads WHERE id = $1 FOR SHARE", [
          normalizedSourceId,
        ]);
        if (!thread.rowCount) throw statusError(404, "Chat no longer exists");
      } else if (input.source === "expert" && input.sourceId) {
        if (!UUID_PATTERN.test(input.sourceId)) {
          throw statusError(400, "Invalid batch id");
        }
        const batch = await client.query("SELECT id FROM expert_batches WHERE id = $1 FOR SHARE", [
          normalizedSourceId,
        ]);
        if (!batch.rowCount) throw statusError(404, "Expert batch no longer exists");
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
          normalizedSourceId ?? null,
        ]
      );
    });
  } catch (err) {
    await unlink(filePath).catch(() => {});
    throw err;
  }

  return { id, url: `/files/${relativePath}` };
}

/**
 * Remove image metadata rows and their volume files. Collection links cascade
 * via foreign keys. Locks rows in deterministic id order so concurrent bulk
 * deletes and chat-scoped image deletes cannot deadlock.
 */
export async function deleteImagesByIds(ids: string[]): Promise<string[]> {
  const unique = [
    ...new Set(
      ids
        .filter((id) => UUID_PATTERN.test(id))
        .map((id) => id.toLowerCase())
    ),
  ].sort();
  if (!unique.length) return [];

  const { deletedIds, relativePaths } = await withTransaction(async (client) => {
    const { rows } = await client.query<{ id: string; relative_path: string }>(
      `SELECT id, relative_path FROM images WHERE id = ANY($1::uuid[]) ORDER BY id ASC FOR UPDATE`,
      [unique]
    );
    const lockedIds = rows.map((row) => row.id);
    const paths = rows.map((row) => row.relative_path);
    if (lockedIds.length) {
      await client.query(`DELETE FROM images WHERE id = ANY($1::uuid[])`, [lockedIds]);
    }
    return { deletedIds: lockedIds, relativePaths: paths };
  });

  // Unlink files only after the database commit succeeds: failed unlinks leave
  // harmless unreferenced files rather than DB rows pointing at missing files.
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
