import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Run the tests inside the real Workers runtime (workerd). config: true means
// "use cloudflare.config.ts", the same settings we deploy with.
export default defineConfig({
  plugins: [cloudflareTest({ config: true })],
});
