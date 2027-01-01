import { DATABASES, SHARED_DATABASE, type DatabaseName } from "../src/databases.ts";
import { connect } from "./connect.ts";
import { applyMigrations } from "./migrations.ts";

// npm run db:migrate:dev  -> the step-07-dev branch only, to try a migration first
// npm run db:migrate      -> EVERY tenant database: the shared one and each
//                            dedicated one, with the same numbered files
//
// One script for all of them, because a database that somebody forgot is a
// customer whose tools fail after the next deploy. One failure doesn't stop the
// others, and the script ends with an error if any database is behind.
const names = (process.argv[2] === "dev" ? [SHARED_DATABASE] : Object.keys(DATABASES)) as DatabaseName[];

let behind = 0;
for (const name of names) {
  try {
    const client = await connect(name);
    try {
      const { applied, alreadyApplied } = await applyMigrations(client, "db/migrations");
      for (const file of applied) console.log(`  ran ${file}`);
      console.log(`${name}: ${applied.length} applied, ${alreadyApplied.length} already applied.`);
    } finally {
      await client.end();
    }
  } catch (error) {
    behind++;
    console.error(`${name}: FAILED. ${(error as Error).message}`);
  }
}
console.log(behind === 0 ? `All ${names.length} database(s) have the same design.` : `${behind} of ${names.length} database(s) are behind. Fix them before you deploy.`);
process.exitCode = behind === 0 ? 0 : 1;
