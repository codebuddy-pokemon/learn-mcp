import { DATABASES, type DatabaseName } from "../src/databases.ts";
import { connect, companyIdFromArgs } from "./connect.ts";
import { countRows } from "./tenants.ts";

// npm run tenant:where -- <company id>
// Looks for one company's rows in EVERY database and prints how many it finds
// in each. It proves where a company's data really is, without the server.
const orgId = companyIdFromArgs("tenant:where");
for (const name of Object.keys(DATABASES) as DatabaseName[]) {
  const client = await connect(name);
  try {
    const counts = await countRows(client, orgId);
    console.log(`\n${name}: ${Object.keys(counts).length === 0 ? "no rows for this company" : ""}`);
    if (Object.keys(counts).length > 0) console.table(counts);
  } finally {
    await client.end();
  }
}
