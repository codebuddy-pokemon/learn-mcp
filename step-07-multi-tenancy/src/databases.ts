// The list of business databases, in one place. The Worker's router
// (src/router.ts) and the scripts on your computer both read it, so a database
// can't be served by one and forgotten by the other.
//
// Each entry is the name of a Hyperdrive binding in cloudflare.config.ts, with
// the name of the owner's connection string in .env.step-07, which only the
// scripts use. The names say nothing about which customer is behind them.
export const SHARED_DATABASE = "HYPERDRIVE";

export const DATABASES = {
  // Most companies: one database, kept apart by row-level security.
  HYPERDRIVE: { ownerUrl: "DATABASE_URL" },
  // One enterprise company, in a Neon project of its own.
  HYPERDRIVE_DEDICATED_1: { ownerUrl: "DATABASE_URL_DEDICATED_1" },
} as const;

export type DatabaseName = keyof typeof DATABASES;

export const isDatabaseName = (name: string): name is DatabaseName => Object.hasOwn(DATABASES, name);
