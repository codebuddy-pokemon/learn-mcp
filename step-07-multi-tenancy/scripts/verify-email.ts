import { runOnD1 } from "./d1.ts";

// npm run user:verify -- <email>
// Marks a person's email as verified, so they can accept an invitation. This
// server sends no email, so you, the operator, must first make sure in some
// other way (a phone call, a reply from that address) that the person who
// created the account really owns the address. Otherwise a stranger who typed
// someone else's email could join that person's company.
const [databaseId = "", email = ""] = process.argv.slice(2);
if (!/^[^\s@]+@[^\s@]+$/.test(email)) {
  console.error("Give the person's email address:  npm run user:verify -- <email>");
  process.exit(1);
}
runOnD1(databaseId, [{ sql: `UPDATE "user" SET "emailVerified" = 1 WHERE "email" = lower(?) RETURNING "email", "emailVerified"`, params: [email] }]);
console.log("If a line with the address is shown above, it is verified now. If not, nobody has an account with it yet.");
