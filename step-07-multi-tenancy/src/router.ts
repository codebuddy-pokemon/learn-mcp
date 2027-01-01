import { DatabaseUnavailable, forTenant, type Query } from "./db";
import { isDatabaseName, SHARED_DATABASE, type DatabaseName } from "./databases";
import type { TenantContext, Tier } from "./tenant";

// The tenant router: the one place that turns a company into a database.
//
//   shared tier      -> the shared database, through HYPERDRIVE
//   enterprise tier  -> the company's own database, through its own binding
//
// The tools never see any of this. They ask for "the sales database" and get a
// query function that is already connected to the right place, with the company
// set for one transaction. Row-level security is on in BOTH kinds of database,
// so even a routing mistake shows a company nothing instead of someone else's rows.

// Each database's connection string. A Hyperdrive binding gives one that only
// works inside Cloudflare.
export type Connections = Record<DatabaseName, { connectionString: string }>;

// Which database is this company's? Read from the tenants table (migration
// 0006) in the shared database. Row-level security covers that table too, so a
// company can only ever read its own line.
export const TENANT_ROUTE_SQL = `SELECT tier, database_binding AS database FROM tenants WHERE org_id = $1`;

export async function routeFor(connections: Connections, orgId: string): Promise<{ tier: Tier; database: DatabaseName }> {
  const [row] = await forTenant({ connectionString: connections[SHARED_DATABASE].connectionString, orgId }, (query) =>
    query<{ tier: Tier; database: string }>(TENANT_ROUTE_SQL, [orgId]),
  );
  // No line means the shared tier: a company that signed up by itself. Only
  // the operator's script (scripts/dedicate.ts) writes an enterprise line.
  if (!row) return { tier: "shared", database: SHARED_DATABASE };
  // A line naming a database we don't have is a setup mistake. Stop there.
  // Falling back to the shared database would write an enterprise customer's
  // orders into the very place their contract says they must not be.
  if (!isDatabaseName(row.database)) {
    console.error(JSON.stringify({ event: "unknown_database", orgId, database: row.database }));
    throw new DatabaseUnavailable("This company's database isn't connected.");
  }
  return { tier: row.tier, database: row.database };
}

// The sales database of one request's company, for the tools.
export function salesFor(connections: Connections, tenant: TenantContext) {
  return <T>(work: (query: Query) => Promise<T>, mode?: "read" | "write"): Promise<T> => {
    const connection = connections[tenant.database];
    // The binding is missing, for example on your own computer. Never fall back.
    if (!connection?.connectionString) throw new DatabaseUnavailable("This company's database isn't connected.");
    return forTenant({ connectionString: connection.connectionString, orgId: tenant.orgId }, work, mode);
  };
}
