import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Everything Cloudflare needs to know about this Worker. It replaces the older
// wrangler.jsonc. Because it is TypeScript, a typo shows up in the typecheck.
export default defineConfig(({ mode }) => ({
  worker: {
    // The Worker's name. It also becomes part of the public URL:
    // https://learn-mcp-step-04.<your-subdomain>.workers.dev
    name: "learn-mcp-step-04",

    // Locks the Workers runtime behaviour to this day (in UTC), so a later
    // Cloudflare change can't break the server.
    compatibilityDate: "2026-12-27",

    // The file that answers requests.
    entrypoint,

    // Gives the server a free https://*.workers.dev address.
    workersDev: true,

    // What the code can reach. NOTES is the Workers KV namespace that stores
    // the notes: env.NOTES in the code. Step 04 has its own, so it can never
    // change step 03's notes. Created with:
    //   npx cf kv namespaces create --title learn-mcp-step-04-notes
    //
    // AUTH_DB is the D1 database for sign-in data only: users, sessions,
    // companies and connected apps. Notes never go in it. Created with:
    //   npx cf d1 create --name learn-mcp-step-04-auth
    //
    // These IDs only name the storage, so they are safe to commit. Reaching the
    // data still needs access to the Cloudflare account.
    env: {
      NOTES: bindings.kv({ id: "6db45346cde44d8d9538c5ab019edc1a" }),
      AUTH_DB: bindings.d1({ id: "790a45a2-21e8-4e36-9101-2fb33c9ecc7d" }),

      // The public address of this Worker. Better Auth uses it as the
      // sign-in server's name (the token's issuer), and /mcp under it is the
      // token's audience. `npm run dev` runs in "development" mode, on your
      // own computer at http://localhost:5173.
      BETTER_AUTH_URL: bindings.text(
        mode === "development" ? "http://localhost:5173" : "https://learn-mcp-step-04.codebuddy-mcp.workers.dev",
      ),

      // The key Better Auth uses to sign cookies and protect stored secrets.
      // A secret: set with `npx cf workers secrets update BETTER_AUTH_SECRET`
      // (you run it and paste the value), and in .dev.vars for local work.
      BETTER_AUTH_SECRET: bindings.secret(),
    },
  },
}));
