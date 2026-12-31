import { builtinModules } from "node:module";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Two groups of tests:
//   worker      runs inside the real Workers runtime (workerd), as deployed
//   migrations  runs in Node.js, because the migration scripts do too
export default defineConfig(async () => {
  // The sign-in database's migrations, read here in Node.js and applied to
  // the tests' own empty D1 database by test/apply-migrations.ts.
  const migrations = await readD1Migrations("./migrations");
  return {
    test: {
      projects: [
        {
          plugins: [
            // config: true means "use cloudflare.config.ts", the same settings we deploy with.
            cloudflareTest(({ inject }) => ({
              config: true,
              miniflare: {
                bindings: {
                  TEST_MIGRATIONS: migrations,
                  // Test-only values: a local address, a throwaway secret, and
                  // the Postgres that test/database.ts started for this run.
                  BETTER_AUTH_URL: "http://localhost",
                  BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
                  DATABASE_URL: inject("databaseUrl"),
                },
              },
            })),
          ],
          test: {
            name: "worker",
            include: ["test/*.test.ts"],
            exclude: ["test/migrations.test.ts"],
            globalSetup: ["./test/database.ts"],
            setupFiles: ["./test/apply-migrations.ts"],
            // Bundle pg the way a deploy does. Otherwise it loads its Node.js
            // half, which can't open a connection from a Worker.
            deps: {
              optimizer: {
                ssr: {
                  enabled: true,
                  include: ["pg"],
                  rolldownOptions: {
                    platform: "node" as const, // leave Node's own modules (net, tls ...) to the runtime
                    external: [...builtinModules, /^(node|cloudflare):/],
                    resolve: { conditionNames: ["workerd", "import", "require", "default"] },
                  },
                },
              },
            },
          },
        },
        { test: { name: "migrations", environment: "node", include: ["test/migrations.test.ts"], testTimeout: 30_000 } },
      ],
    },
  };
});
