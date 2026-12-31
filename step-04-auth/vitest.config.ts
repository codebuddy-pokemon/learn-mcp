import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Run the tests inside the real Workers runtime (workerd). config: true means
// "use cloudflare.config.ts", the same settings we deploy with.
export default defineConfig(async () => {
  // The sign-in database's migrations, read here in Node.js and applied to
  // the tests' own empty D1 database by test/apply-migrations.ts.
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        config: true,
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            // Test-only values: a local address and a throwaway secret.
            BETTER_AUTH_URL: "http://localhost",
            BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
          },
        },
      }),
    ],
    test: { setupFiles: ["./test/apply-migrations.ts"] },
  };
});
