import { spawnSync } from "node:child_process";

// Runs statements on the live sign-in database (D1) through the Cloudflare CLI,
// with your own Cloudflare login. Values are parameters, never pasted into the SQL.
export type Statement = { sql: string; params: string[] };

export function runOnD1(databaseId: string, statements: Statement[]): void {
  // cf's own program file, run with this same Node.js. No shell, so nothing in a value is ever read as a command.
  const { status } = spawnSync(process.execPath, ["node_modules/cf/bin/cf", "d1", "query", databaseId, "--batch", JSON.stringify(statements)], {
    stdio: "inherit",
  });
  if (status !== 0) throw new Error("The sign-in database refused the change, so nothing more was done.");
}
