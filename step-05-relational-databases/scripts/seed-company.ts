import { connect } from "./connect.ts";
import { copyDemoData } from "./copy-demo.ts";

// npm run db:seed -- <company id>
// Gives your own company a copy of the demo sales, on the live step-05 branch.
// The company ID comes from the sign-in database (see NOTES.md). Better Auth's
// IDs are 32 letters and digits, so anything else is a typing mistake.
const orgId = process.argv[2] ?? "";
if (!/^[A-Za-z0-9]{32}$/.test(orgId)) {
  console.error("Give your company's ID, 32 letters and digits:  npm run db:seed -- <company id>");
  process.exit(1);
}

const client = await connect();
try {
  console.log(`Copied ${await copyDemoData(client, orgId)} order lines into your company.`);
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
} finally {
  await client.end();
}
