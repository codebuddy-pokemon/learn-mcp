import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { SHARED_DATABASE } from "../src/databases.ts";
import { connect, directUrl, ownerUrl } from "./connect.ts";

// Gives stockroom_app, the server's least-privilege role (migration 0005), a
// new password on one Neon branch, and writes it where it is needed, without
// ever printing it:
//
//   npm run db:role:dev  -> step-07-dev: LOCAL_DATABASE_URL in .env.step-07-dev,
//                           for npm run dev on your computer
//   npm run db:role      -> step-07: hyperdrive.json, the request for
//                           npx cf hyperdrive create (run it yourself, then delete the file)
//   npm run db:role:dedicated -> the enterprise company's own database: the same file,
//                           for a second Hyperdrive config
//
// Both files are git-ignored. Each run makes a new password, so run it again
// whenever you think a password was seen by someone.
const target = process.argv[2];
if (target !== "dev" && target !== "live" && target !== "dedicated") {
  console.error("Say which database: dev, live or dedicated.");
  process.exit(1);
}

const database = target === "dedicated" ? "HYPERDRIVE_DEDICATED_1" : SHARED_DATABASE;
// 32 random bytes, written with letters, digits, - and _ only, so the
// password needs no escaping in a URL.
const password = randomBytes(32).toString("base64url");

const client = await connect(database);
try {
  // A role's password can't be a $1 parameter, so format(..., %L) quotes it
  // safely inside Postgres, and the result is run as a second statement.
  const { rows } = await client.query<{ sql: string }>(
    "SELECT format('ALTER ROLE stockroom_app WITH LOGIN PASSWORD %L', $1::text) AS sql",
    [password],
  );
  await client.query(rows[0]!.sql);
} catch (error) {
  console.error(`Could not set the password: ${(error as Error).message}. Run the migrations on this branch first.`);
  process.exit(1);
} finally {
  await client.end();
}

// Same branch and database as the owner's string, but the connector role.
// The direct address (no "-pooler"): Hyperdrive does the pooling itself.
const url = new URL(directUrl(ownerUrl(database)));
url.username = "stockroom_app";
url.password = password;
url.searchParams.set("sslmode", "require");

if (target === "dev") {
  const file = ".env.step-07-dev";
  const lines = (await readFile(file, "utf8")).split("\n").filter((line) => line && !line.startsWith("LOCAL_DATABASE_URL="));
  await writeFile(file, `${[...lines, `LOCAL_DATABASE_URL=${url.href}`].join("\n")}\n`, { mode: 0o600 });
  console.log(`dev: stockroom_app has a new password, saved as LOCAL_DATABASE_URL in ${file}.`);
} else {
  const request = {
    name: target === "dedicated" ? "learn-mcp-step-07-dedicated-1" : "learn-mcp-step-07",
    origin: {
      scheme: "postgresql",
      host: url.hostname,
      port: 5432,
      database: url.pathname.slice(1),
      user: "stockroom_app",
      password,
    },
    // Off on purpose: the cache would key on the SQL text alone, and two
    // companies send the same SQL (book lesson 19.9, "Can a cache mix companies?").
    caching: { disabled: true },
  };
  await writeFile("hyperdrive.json", `${JSON.stringify(request, null, 2)}\n`, { mode: 0o600 });
  console.log(`${target}: stockroom_app has a new password, in hyperdrive.json. Now run: npx cf hyperdrive create --body "$(cat hyperdrive.json)"`);
  console.log("Then copy the ID it prints, and delete hyperdrive.json.");
}
