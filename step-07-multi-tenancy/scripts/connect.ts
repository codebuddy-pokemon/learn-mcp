import { Client } from "pg";
import { DATABASES, SHARED_DATABASE, type DatabaseName } from "../src/databases.ts";

// Shared by the scripts in this folder. They run on your computer with Node.js,
// never in the Worker. The connection string holds the database password, so it
// comes from a git-ignored file (node --env-file=...), and no script prints it.

// Neon gives two addresses for one database. The one with "-pooler" shares a
// few connections between many short requests, which suits the Worker. Neon
// recommends the direct one for migrations, so the scripts drop "-pooler".
export function directUrl(connectionString: string): string {
  const url = new URL(connectionString);
  url.hostname = url.hostname.replace("-pooler.", ".");
  // Encrypt, and check that the server really is Neon (see src/db.ts).
  if (url.searchParams.get("sslmode") === "require") url.searchParams.set("sslmode", "verify-full");
  return url.href;
}

// The owner's string for one of the databases listed in src/databases.ts.
export function ownerUrl(database: DatabaseName): string {
  const name = DATABASES[database].ownerUrl;
  const url = process.env[name];
  if (!url) throw new Error(`${name} is missing. Add it to the file named in this npm script (see .dev.vars.example).`);
  return url;
}

export async function connect(database: DatabaseName = SHARED_DATABASE): Promise<Client> {
  const client = new Client({ connectionString: directUrl(ownerUrl(database)), connectionTimeoutMillis: 60_000 }); // 60 s: a slow network or a sleeping Neon branch needs time
  // Without a listener, a dropped connection would crash the script with an
  // error that hides the real cause.
  client.on("error", (error) => console.error("Database connection lost:", error.message));
  await client.connect();
  return client;
}

// Row-level security is forced, so a script also works as one company, for one transaction.
export const asCompany = (client: Client, orgId: string) => client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);

// Better Auth's IDs are 32 letters and digits, so anything else is a typing mistake.
export function companyIdFromArgs(script: string): string {
  const orgId = process.argv[2] ?? "";
  if (/^[A-Za-z0-9]{32}$/.test(orgId)) return orgId;
  console.error(`Give the company's ID, 32 letters and digits:  npm run ${script} -- <company id>`);
  process.exit(1);
}
