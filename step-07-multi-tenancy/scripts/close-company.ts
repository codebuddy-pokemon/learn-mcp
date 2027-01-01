import { DATABASES, type DatabaseName } from "../src/databases.ts";
import { connect } from "./connect.ts";
import { runOnD1 } from "./d1.ts";
import { countRows, deleteCompany } from "./tenants.ts";

// npm run company:close -- <company id>             shows what would be deleted
// npm run company:close -- <company id> --delete    deletes it, for good
//
// The end of a company's life (book lessons 18.14 and 19.11). Sign-in first, so
// that nobody can write while the rows are being deleted; then its rows, in
// every database; then proof that nothing is left. Export its data before this.
const [databaseId = "", orgId = "", confirm] = process.argv.slice(2);
if (!/^[A-Za-z0-9]{32}$/.test(orgId)) {
  console.error("Give the company's ID, 32 letters and digits:  npm run company:close -- <company id>");
  process.exit(1);
}

if (confirm === "--delete") {
  // Its people keep their accounts and their other companies.
  const signIn = [
    `DELETE FROM "oauthRefreshToken" WHERE "referenceId" = ?`,
    `DELETE FROM "oauthAccessToken" WHERE "referenceId" = ?`,
    `DELETE FROM "oauthConsent" WHERE "referenceId" = ?`,
    `DELETE FROM "ssoProvider" WHERE "organizationId" = ?`,
    `DELETE FROM "invitation" WHERE "organizationId" = ?`,
    `DELETE FROM "member" WHERE "organizationId" = ?`,
    `DELETE FROM "organization" WHERE "id" = ?`,
  ];
  runOnD1(databaseId, signIn.map((sql) => ({ sql, params: [orgId] })));
}

let left = 0;
for (const name of Object.keys(DATABASES) as DatabaseName[]) {
  const client = await connect(name);
  try {
    if (confirm === "--delete") await deleteCompany(client, orgId);
    const counts = await countRows(client, orgId);
    left += Object.values(counts).reduce((sum, n) => sum + n, 0);
    console.log(`${name}: ${JSON.stringify(counts)}`);
  } finally {
    await client.end();
  }
}
if (confirm !== "--delete") console.log(`${left} row(s) would be deleted. Nothing was changed. Add --delete to do it.`);
else if (left === 0) console.log("Closed: 0 rows left in every database. The copy of its settings in KV ends by itself within 5 minutes.");
else {
  console.error(`${left} row(s) are still there.`);
  process.exitCode = 1;
}
