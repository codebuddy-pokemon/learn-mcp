import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Everything Cloudflare needs to know about this Worker. It replaces the older
// wrangler.jsonc. Because it is TypeScript, a typo shows up in the typecheck.
export default defineConfig(({ mode }) => ({
  worker: {
    // The Worker's name. It also becomes part of the public URL:
    // https://learn-mcp-step-05.<your-subdomain>.workers.dev
    name: "learn-mcp-step-05",

    // Locks the Workers runtime behaviour to this day (in UTC), so a later
    // Cloudflare change can't break the server.
    compatibilityDate: "2026-12-31",

    // The file that answers requests.
    entrypoint,

    // Gives the server a free https://*.workers.dev address.
    workersDev: true,

    // What the code can reach.
    //
    // AUTH_DB is the D1 database for sign-in data only: users, sessions,
    // companies and connected apps. Sales never go in it. Created with:
    //   npx cf d1 create --name learn-mcp-step-05-auth
    // The ID only names the database, so it is safe to commit. Reaching the
    // data still needs access to the Cloudflare account.
    env: {
      AUTH_DB: bindings.d1({ id: "4b900ae6-afd4-45fc-bfaa-b73dab6b90e8" }),

      // How to reach Neon, the business database. The connection string holds
      // the database password, so it is a secret: in .dev.vars for local work
      // (the dev branch), and in .env.step-05 for the first deploy (the step-05
      // branch). To change it later: npx cf workers secrets update DATABASE_URL
      DATABASE_URL: bindings.secret(),

      // The public address of this Worker. Better Auth uses it as the
      // sign-in server's name (the token's issuer), and /mcp under it is the
      // token's audience. `npm run dev` runs in "development" mode, on your
      // own computer at http://localhost:5173.
      BETTER_AUTH_URL: bindings.text(
        mode === "development" ? "http://localhost:5173" : "https://learn-mcp-step-05.codebuddy-mcp.workers.dev",
      ),

      // The key Better Auth uses to sign cookies and protect stored secrets.
      // A secret: set with `npx cf workers secrets update BETTER_AUTH_SECRET`
      // (you run it and paste the value), and in .dev.vars for local work.
      BETTER_AUTH_SECRET: bindings.secret(),
    },
  },
}));
