import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Everything Cloudflare needs to know about this Worker. It replaces step 02's
// wrangler.jsonc. Because it is TypeScript, a typo shows up in the typecheck.
export default defineConfig({
  worker: {
    // The Worker's name. It also becomes part of the public URL:
    // https://learn-mcp-step-03.<your-subdomain>.workers.dev
    name: "learn-mcp-step-03",

    // Locks the Workers runtime behaviour to this day (in UTC), so a later
    // Cloudflare change can't break the server.
    compatibilityDate: "2026-12-24",

    // The file that answers requests.
    entrypoint,

    // Gives the server a free https://*.workers.dev address.
    workersDev: true,

    // What the code can reach. NOTES is the Workers KV namespace that stores
    // the notes: env.NOTES in the code. Step 03 has its own, so it can never
    // change step 02's notes. Create it with:
    //   npx cf kv namespaces create --title learn-mcp-step-03-notes
    // then paste the id it prints here.
    env: {
      NOTES: bindings.kv({ id: "f8da4fefb0364944bae8cbdeec004982" }),
    },
  },
});
