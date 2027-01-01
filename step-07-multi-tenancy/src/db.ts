import { Client } from "pg";

// The only file that connects to Neon, the business database. The sign-in data
// stays in D1 (src/auth.ts), and no query ever reaches from one into the other.

// What a tool may do with the database: run one of our own SQL texts, with the
// changing values passed beside it as parameters ($1, $2 ...). A parameter can
// never become part of the SQL, so no input can change what a query does.
export type Query = <Row extends Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<Row[]>;

// Everything forTenant needs: where the database is, and which company is
// asking. src/router.ts builds it from the tenant context of the request,
// never from tool input.
export type Target = { connectionString: string; orgId: string };

// A database problem the model can be told about. It never holds the
// connection string, a row, or Postgres's own message.
export class DatabaseUnavailable extends Error {}

// A problem with what the user asked for, found inside the transaction (such as
// a product the company doesn't sell). The transaction is undone, and the
// message goes back to the model, so it must say what to do next.
export class InputProblem extends Error {}

// Something only a company admin may do, asked by a member.
export class Forbidden extends Error {
  constructor(action: string) {
    super(`Forbidden (403): only company admins can ${action}, and your role is member. Nothing was changed. Ask an admin of your company.`);
  }
}

// Run one tool call's queries for one company, then disconnect.
//
// The company is set with set_config(..., true): the third argument, true,
// means "for this transaction only". When the transaction ends, by COMMIT or
// by ROLLBACK, the setting is gone. Hyperdrive hands the same database
// connection to the next request, possibly from another company, and that
// request starts with no company at all, so it sees nothing until it sets its
// own (book lesson 19.9). The row-level security policies read this setting.
//
// "read" runs in a READ ONLY transaction, so Postgres refuses any INSERT,
// UPDATE or DELETE even if we wrote one by mistake. REPEATABLE READ means every
// query in the call sees the same moment's data. "write" is all or nothing: if
// any statement fails, ROLLBACK undoes every one of them.
//
// Each request opens its own pg Client, because a Worker may not share a
// connection between requests. With Hyperdrive that is cheap: the Client
// connects to Hyperdrive, inside Cloudflare, and Hyperdrive keeps a few real
// connections to Neon open and shares them (field guide F3).
export async function forTenant<T>(
  target: Target,
  work: (query: Query) => Promise<T>,
  mode: "read" | "write" = "read",
): Promise<T> {
  // Fail loudly before touching the database. A blank company would only see
  // nothing, but a blank company here is a bug in our own code.
  if (!target.orgId) throw new Error("forTenant needs the company from the verified token.");

  const client = new Client({
    // On Neon, "verify-full" also checks that the server really is Neon. The
    // Hyperdrive string has no sslmode, because Hyperdrive handles encryption.
    connectionString: target.connectionString.replace("sslmode=require", "sslmode=verify-full"),
    connectionTimeoutMillis: 10_000, // Neon's free plan sleeps when idle and needs a moment to wake
    query_timeout: 10_000,
  });
  // A dropped connection raises an "error" event. With no listener, it would
  // crash the whole request as an unhandled error. Log only the short code.
  let closing = false;
  client.on("error", (error) => {
    if (!closing) console.error("Neon connection lost", codeOf(error));
  });

  let connected = false;
  try {
    await client.connect();
    connected = true;
    await client.query(
      mode === "read" ? "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY" : "BEGIN TRANSACTION READ WRITE",
    );
    // The company is a parameter ($1), never pasted into the SQL.
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [target.orgId]);
    const result = await work(async (sql, params = []) => (await client.query(sql, params)).rows);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    // Nothing of this call is kept. Closing the connection would undo it too,
    // but saying so keeps a pooled connection clean.
    if (connected) await client.query("ROLLBACK").catch(() => {});
    if (error instanceof InputProblem || error instanceof Forbidden) throw error;
    // The log gets the error's code and nothing else: no rows, no password.
    console.error("Neon query failed", codeOf(error));
    throw new DatabaseUnavailable("The sales database could not answer.");
  } finally {
    // The socket reports its own closing as an error, which isn't worth a log line.
    closing = true;
    await client.end().catch(() => {});
  }
}

const codeOf = (error: unknown) => (error as { code?: string }).code ?? (error as Error).name;
