import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Client } from "pg";

// The migration runner. It applies the numbered files in db/migrations/ in
// order, each exactly once, and writes down which ones ran. That way dev, the
// live branch and the tests all end up with the same tables (book lesson 19.6).

export type MigrationResult = { applied: string[]; alreadyApplied: string[] };

export async function applyMigrations(client: Client, folder: string): Promise<MigrationResult> {
  // The runner's own notebook: one row per file that ran, with a fingerprint
  // (SHA-256) of its contents.
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name       text PRIMARY KEY,
      sha256     text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
  const { rows } = await client.query<{ name: string; sha256: string }>("SELECT name, sha256 FROM schema_migrations");
  const done = new Map(rows.map((row) => [row.name, row.sha256]));

  const files = (await readdir(folder)).filter((name) => /^\d{4}_.+\.sql$/.test(name)).sort();
  const result: MigrationResult = { applied: [], alreadyApplied: [] };

  for (const name of files) {
    const sql = await readFile(join(folder, name), "utf8");
    const sha256 = createHash("sha256").update(sql).digest("hex");

    const before = done.get(name);
    if (before === sha256) {
      result.alreadyApplied.push(name);
      continue;
    }
    // Other databases already ran the old version, so an edit here would make
    // them differ without anyone noticing.
    if (before) throw new Error(`${name} has changed since it ran. Never edit a migration that ran: add a new one.`);

    // One transaction for the file and its line in the notebook. If any
    // statement fails, the database goes back to how it was before this file.
    await client.query("BEGIN");
    try {
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations (name, sha256) VALUES ($1, $2)", [name, sha256]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw new Error(`${name} failed, and nothing from it was kept: ${(error as Error).message}`, { cause: error });
    }
    result.applied.push(name);
  }
  return result;
}
