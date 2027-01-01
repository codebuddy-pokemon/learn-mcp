import { connect, companyIdFromArgs } from "./connect.ts";
import { copyDemoData } from "./copy-demo.ts";
import { databaseOf } from "./tenants.ts";

// npm run db:seed -- <company id>
// Gives a company a copy of the demo sales, in the database where the router
// will look for them: the shared one, or the company's own.
const orgId = companyIdFromArgs("db:seed");
const shared = await connect();
let database;
try {
  database = await databaseOf(shared, orgId);
} finally {
  await shared.end();
}
const client = await connect(database);
try {
  console.log(`Copied ${await copyDemoData(client, orgId)} order lines into this company, in ${database}.`);
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
} finally {
  await client.end();
}
