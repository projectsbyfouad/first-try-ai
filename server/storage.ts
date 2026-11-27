import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { config } from "./config.ts";
import { pool } from "./db.ts";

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
  const id = randomUUID();
  const ext = input.mimeType.includes("webp")
    ? "webp"
    : input.mimeType.includes("jpeg")
      ? "jpg"
      : "png";
  const relativePath = path.join("images", `${id}.${ext}`);
  await writeFile(path.join(config.volumePath, relativePath), input.buffer);

  await pool.query(
    `INSERT INTO images (id, relative_path, mime_type, vendor, model, prompt, source, source_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      id,
      relativePath.replaceAll("\\", "/"),
      input.mimeType,
      input.vendor ?? null,
      input.model ?? null,
      input.prompt ?? null,
      input.source ?? null,
      input.sourceId ?? null,
    ]
  );

  return { id, url: `/files/${relativePath.replaceAll("\\", "/")}` };
}
