import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Everything Cloudflare needs to know about this Worker. It replaces the older
// wrangler.jsonc. Because it is TypeScript, a typo shows up in the typecheck.
export default defineConfig(({ mode }) => ({
  worker: {
    // The Worker's name. It also becomes part of the public URL:
    // https://learn-mcp-step-06.<your-subdomain>.workers.dev
    name: "learn-mcp-step-06",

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
    //   npx cf d1 create --name learn-mcp-step-06-auth
    // The ID only names the database, so it is safe to commit. Reaching the
    // data still needs access to the Cloudflare account.
    env: {
      AUTH_DB: bindings.d1({ id: "f1b08bb5-a999-4ea3-9373-e2d8e8ff9bc8" }),

      // How to reach Neon, the business database: through Hyperdrive, which
      // keeps a few connections to Neon open and shares them between requests
      // (book lesson 19.17, field guide F3). It logs in as stockroom_app, the
      // least-privilege role, and its query cache is off, because a cache
      // doesn't know which company asked (book lesson 19.9). Created with:
      //   npx cf hyperdrive create --body "$(cat hyperdrive.json)"
      // The ID only names the config, so it is safe to commit.
      //
      // Locally, `npm run dev` connects straight to the step-06-dev branch as
      // stockroom_app. That string holds a password, so it is read from
      // LOCAL_DATABASE_URL in the git-ignored .env.step-06-dev, never written here.
      HYPERDRIVE: bindings.hyperdrive({
        id: "d2f9161bd6e14df4b5c7898169088273",
        dev: { connectionString: process.env.LOCAL_DATABASE_URL },
      }),

      // The public address of this Worker. Better Auth uses it as the
      // sign-in server's name (the token's issuer), and /mcp under it is the
      // token's audience. `npm run dev` runs in "development" mode, on your
      // own computer at http://localhost:5173.
      BETTER_AUTH_URL: bindings.text(
        mode === "development" ? "http://localhost:5173" : "https://learn-mcp-step-06.codebuddy-mcp.workers.dev",
      ),

      // The key Better Auth uses to sign cookies and protect stored secrets.
      // A secret: set with `npx cf workers secrets update BETTER_AUTH_SECRET`
      // (you run it and paste the value), and in .dev.vars for local work.
      BETTER_AUTH_SECRET: bindings.secret(),
    },
  },
}));
