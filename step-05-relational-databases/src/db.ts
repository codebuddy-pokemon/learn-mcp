import { Client } from "pg";

// The only file that connects to Neon, the business database. The sign-in data
// stays in D1 (src/auth.ts), and no query ever reaches from one into the other.

// What a tool may do with the database: run one of our own SQL texts, with the
// changing values passed beside it as parameters ($1, $2 ...). A parameter can
// never become part of the SQL, so no input can change what a query does.
export type Query = <Row extends Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<Row[]>;

// A database problem the model can be told about. It never holds the
// connection string or Postgres's own message.
export class DatabaseUnavailable extends Error {}

// Run one tool call's queries, then disconnect.
//
// Each request opens its own connection, because a Worker may not share one
// between requests. Step 6 puts Hyperdrive in between, which keeps connections
// ready.
//
// READ ONLY makes Postgres itself refuse any INSERT, UPDATE or DELETE, even if
// we wrote one by mistake. One transaction also means that every query in a
// call sees the same moment's data (REPEATABLE READ).
export async function readDatabase<T>(connectionString: string, work: (query: Query) => Promise<T>): Promise<T> {
  const client = new Client({
    // "verify-full" also checks that the server really is Neon. pg already treats
    // Neon's "require" that way, and saying so keeps a warning out of the logs.
    connectionString: connectionString.replace("sslmode=require", "sslmode=verify-full"),
    connectionTimeoutMillis: 10_000, // Neon's free plan sleeps when idle and needs a moment to wake
    query_timeout: 10_000,
  });
  // A dropped connection raises an "error" event. With no listener, it would
  // crash the whole request as an unhandled error. Log only the short code.
  let closing = false;
  client.on("error", (error) => {
    if (!closing) console.error("Neon connection lost", codeOf(error));
  });

  try {
    await client.connect();
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
    const result = await work(async (sql, params = []) => (await client.query(sql, params)).rows);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    // The log gets the error's code and nothing else: no rows, no password.
    console.error("Neon query failed", codeOf(error));
    throw new DatabaseUnavailable("The sales database could not answer.");
  } finally {
    // Closing the connection also undoes an unfinished transaction. The socket
    // reports its own closing as an error, which isn't worth a log line.
    closing = true;
    await client.end().catch(() => {});
  }
}

const codeOf = (error: unknown) => (error as { code?: string }).code ?? (error as Error).name;
