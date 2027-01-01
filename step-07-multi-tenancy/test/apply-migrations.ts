import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

// Before the tests run, create Better Auth's tables in the tests' own empty
// D1 database, from the same migration files we apply locally and online.
await applyD1Migrations(env.AUTH_DB, env.TEST_MIGRATIONS);
