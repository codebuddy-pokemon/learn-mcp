import { DatabaseSync } from "node:sqlite";
import { createAuth } from "./auth";

// Used ONLY by Better Auth's schema tool on your computer, never deployed:
//   npx auth generate --config src/auth.cli.ts --output migrations/0001_better_auth.sql
// The tool can't open a D1 binding ("Only kysely adapter is supported"), so
// this file builds the same auth instance, with the same plugins, on an empty
// in-memory SQLite database. The tool reads the plugins and writes the SQL for
// every table they need, which we then apply to D1 as a migration.
export const auth = createAuth({
  database: new DatabaseSync(":memory:"),
  baseURL: "http://localhost:5173",
  secret: "schema-generation-only-not-a-real-secret",
});
