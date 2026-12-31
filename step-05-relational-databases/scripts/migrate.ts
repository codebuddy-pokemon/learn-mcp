import { connect } from "./connect.ts";
import { applyMigrations } from "./migrations.ts";

// npm run db:migrate:dev  -> the dev branch   (.dev.vars)
// npm run db:migrate      -> the step-05 branch, used by the live server (.env.step-05)
const branch = process.argv[2] ?? "database";
const client = await connect();
try {
  const { applied, alreadyApplied } = await applyMigrations(client, "db/migrations");
  for (const name of applied) console.log(`  ran ${name}`);
  console.log(`${branch}: ${applied.length} applied, ${alreadyApplied.length} already applied.`);
} catch (error) {
  console.error(`${branch}: ${(error as Error).message}`);
  process.exitCode = 1;
} finally {
  await client.end();
}
