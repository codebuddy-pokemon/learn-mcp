import { readFile } from "node:fs/promises";
import { connect } from "./connect.ts";

// npm run db:explore   (runs db/anomalies.sql on the step-07-dev branch)
// Runs a file of SQL one statement at a time and prints each result, then undoes
// everything, so you can try an UPDATE or a DELETE without losing data.
const file = process.argv[2] ?? "db/anomalies.sql";
const statements = (await readFile(file, "utf8")).split(/;\s*(?:\n|$)/).filter((sql) => /^\s*[A-Z]/m.test(sql.replace(/^--.*$/gm, "")));

const client = await connect();
try {
  await client.query("BEGIN");
  // Row-level security is forced, so act as the demo company for this transaction.
  await client.query("SELECT set_config('app.tenant_id', 'demo', true)");
  for (const sql of statements) {
    console.log(`\n${sql.trim()};`);
    // A savepoint is a marker inside the transaction. If a statement is
    // refused, we go back to the marker and the next one can still run.
    await client.query("SAVEPOINT before_statement");
    try {
      const result = await client.query(sql);
      if (result.command === "SELECT") console.table(result.rows);
      else console.log(`=> ${result.command}: ${result.rowCount} row(s)`);
    } catch (error) {
      console.log(`=> REFUSED: ${(error as Error).message}`);
      await client.query("ROLLBACK TO SAVEPOINT before_statement");
    }
  }
} finally {
  await client.query("ROLLBACK");
  await client.end();
  console.log("\nAll changes undone.");
}
