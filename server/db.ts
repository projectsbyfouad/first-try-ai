import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { config } from "./config.ts";

const ssl = /localhost|127\.0\.0\.1/.test(config.databaseUrl)
  ? false
  : { rejectUnauthorized: false };

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  ssl,
  max: 8,
});

export async function migrate() {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const sql = await readFile(path.join(dir, "schema.sql"), "utf8");
  await pool.query(sql);
}

export async function pingDb() {
  await pool.query("SELECT 1");
}
