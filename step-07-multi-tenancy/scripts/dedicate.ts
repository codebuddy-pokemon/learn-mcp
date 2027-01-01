import { connect, companyIdFromArgs } from "./connect.ts";
import { dedicate } from "./tenants.ts";

// npm run tenant:dedicate -- <company id>
// Moves a new company to the enterprise tier, with a database of its own. You
// run this as the operator, when the contract asks for it. No tool can do it.
const orgId = companyIdFromArgs("tenant:dedicate");
const shared = await connect();
try {
  await dedicate(shared, orgId, "HYPERDRIVE_DEDICATED_1");
  console.log("Done. From its next request, this company uses its own database (HYPERDRIVE_DEDICATED_1).");
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
} finally {
  await shared.end();
}
