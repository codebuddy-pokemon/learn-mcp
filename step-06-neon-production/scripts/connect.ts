import { Client } from "pg";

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

export async function connect(): Promise<Client> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is missing. Add it to the file named in this npm script (see .dev.vars.example).");
  }
  const client = new Client({ connectionString: directUrl(connectionString), connectionTimeoutMillis: 60_000 }); // 60 s: a slow network or a sleeping Neon branch needs time
  // Without a listener, a dropped connection would crash the script with an
  // error that hides the real cause.
  client.on("error", (error) => console.error("Database connection lost:", error.message));
  await client.connect();
  return client;
}
