import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler, type StatelessMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { authDatabase, COMPANY_CLAIM, createAuth, mcpResource, roleIn, SALES_SCOPE, type Auth } from "./auth";
import { openCursor, sealCursor } from "./cursor";
import { DatabaseUnavailable } from "./db";
import { inviteMember, listMembers, listMyCompanies, removeMember } from "./members";
import { companySsoPage, consentPage, invitationPage, signInPage, signOutPage, ssoProblemPage } from "./pages";
import { routeFor, salesFor } from "./router";
import { createServer } from "./server";
import { readSettings, saveSettings } from "./settings";
import { resolveTenant, tenantFrom, toAuthInfo, type Caller, type TenantContext } from "./tenant";

// The Worker's front door. It sends each request to one of three places:
//   /api/auth/* and /.well-known/*  -> Better Auth (sign-in server, discovery)
//   /sign-in, /consent, /invitation, /company/sso, /sso-problem, /sign-out -> pages a person sees
//   /mcp                            -> the MCP server, only with a valid token

// Created once, when the Worker starts. The handler holds no request data.
// For each request it calls the factory with the tenant context that the /mcp
// route below attached after checking the token (see src/tenant.ts).
//
// Everything a tool can reach is tied to that one company here, before any
// tool runs. The tools get no binding, no connection string and no tier.
//
// responseMode "json": each answer comes back as one plain JSON body, because
// our tools answer at once and never stream progress.
const mcpHandler: StatelessMcpHandler = createMcpHandler(
  ({ authInfo }) => {
    const tenant = tenantFrom(authInfo);
    const { tier: _tier, database: _database, ...caller } = tenant;
    const sales = salesFor(env, tenant);
    const members = async () => authDatabase(authFor(env));
    return createServer(caller satisfies Caller, {
      sales,
      readSettings: () => readSettings(env.COMPANY_CACHE, sales, caller),
      saveSettings: (changes) => saveSettings(env.COMPANY_CACHE, sales, caller, changes),
      sealCursor: (position) => sealCursor(env.BETTER_AUTH_SECRET, caller, position),
      openCursor: (cursor) => openCursor(env.BETTER_AUTH_SECRET, caller, cursor),
      listMembers: async () => listMembers(await members(), caller),
      listMyCompanies: async () => listMyCompanies(await members(), caller),
      inviteMember: async (invite) => {
        const { id, ...invitation } = await inviteMember(await members(), caller, invite);
        return { ...invitation, link: `${env.BETTER_AUTH_URL}/invitation?id=${id}` };
      },
      removeMember: async (email) => removeMember(await members(), caller, email),
    });
  },
  { route: "/mcp", responseMode: "json" },
);

// The sign-in server for this request, built from the Worker's settings.
export function authFor(settings: Pick<Env, "AUTH_DB" | "BETTER_AUTH_URL" | "BETTER_AUTH_SECRET">): Auth {
  return createAuth({
    database: settings.AUTH_DB,
    baseURL: settings.BETTER_AUTH_URL,
    secret: settings.BETTER_AUTH_SECRET,
  });
}

export default {
  async fetch(request, workerEnv) {
    const { pathname } = new URL(request.url);
    const auth = authFor(workerEnv);

    // Better Auth answers its own routes, including the discovery documents
    // an app reads after its first 401 (book lesson 18.3).
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
      return auth.handler(request);
    }
    if (pathname === "/sign-in" && request.method === "GET") return signInPage();
    if (pathname === "/consent" && request.method === "GET") return consentPage(request, auth);
    if (pathname === "/invitation" && request.method === "GET") return invitationPage(request, auth);
    if (pathname === "/company/sso" && request.method === "GET") return companySsoPage(request, auth, workerEnv.BETTER_AUTH_URL);
    if (pathname === "/sso-problem" && request.method === "GET") return ssoProblemPage(request);
    if (pathname === "/sign-out" && request.method === "GET") return signOutPage();

    if (pathname === "/mcp") {
      // A browser-based MCP client (such as the MCP Inspector) first sends an
      // OPTIONS "preflight" with no token. Answer it before the lock, or the
      // browser never sends the real request.
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: MCP_CORS });
      return withMcpCors(await protectedMcp(request, auth, workerEnv.BETTER_AUTH_URL));
    }

    return new Response("Stockroom sales MCP server. Connect an AI app to /mcp.", {
      status: pathname === "/" ? 200 : 404,
    });
  },
} satisfies ExportedHandler<Env>;

// CORS for /mcp. Any web page may call it ("*") because the server trusts only
// the bearer token, never a browser cookie, so another site gains nothing from
// sending a request without one. WWW-Authenticate is exposed so a browser
// client can read the 401's sign-in pointer.
const MCP_CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Method, Mcp-Name",
  "Access-Control-Expose-Headers": "WWW-Authenticate",
  "Access-Control-Max-Age": "86400",
};

function withMcpCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(MCP_CORS)) headers.set(name, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

// /mcp behind the lock. requireMcpAuth checks the token's signature with our
// public key, and its issuer, audience (our /mcp address) and expiry. With no
// token, or a bad one, it answers 401 with a WWW-Authenticate header that
// points to our discovery document, which starts the sign-in (lesson 18.2).
// A good token without the "sales" scope gets 403 insufficient_scope.
function protectedMcp(request: Request, auth: Auth, baseURL: string): Promise<Response> {
  const handle = requireMcpAuth(
    auth,
    async (req, claims) => {
      const userId = typeof claims.sub === "string" ? claims.sub : "";
      const orgId = typeof claims[COMPANY_CLAIM] === "string" ? (claims[COMPANY_CLAIM] as string) : "";
      if (!userId || !orgId) return forbidden("this sign-in names no company. Reconnect the app and choose one.");

      // Once per request: is this person still in that company, with which
      // role, and where does the company's data live? A removal or a demotion
      // counts from the very next request, not when the token ends.
      let tenant: TenantContext | null;
      try {
        tenant = await resolveTenant({ orgId, userId, requestId: crypto.randomUUID() }, {
          role: async (user, org) => roleIn(await authDatabase(auth), user, org),
          route: (org) => routeFor(env, org),
        });
      } catch (error) {
        if (!(error instanceof DatabaseUnavailable)) throw error;
        return problem(503, "The sales server's database didn't answer. It may be waking up. Try again in a few seconds.");
      }
      if (!tenant) {
        return forbidden("you are not a member of this company any more. Reconnect the app and choose a company you belong to.");
      }

      const token = req.headers.get("authorization")?.replace(/^\S+\s+/, "") ?? "";
      const clientId = typeof claims.azp === "string" ? claims.azp : String(claims.client_id ?? "");
      const scopes = typeof claims.scope === "string" ? claims.scope.split(" ") : [];
      return serveMcp(req, tenant, token, clientId, scopes);
    },
    { resource: mcpResource(baseURL), requiredScopes: [SALES_SCOPE] },
  );
  return handle(request);
}

// Run one MCP request for a tenant whose context has already been resolved.
// The tests call this directly with made-up people, to prove that one company
// can never reach another's sales whatever the request asks for.
export async function serveMcp(request: Request, tenant: TenantContext, token = "", clientId = "", scopes: string[] = []) {
  const started = Date.now();
  const copy = request.clone();
  const response = await mcpHandler.fetch(request, { authInfo: toAuthInfo(token, clientId, scopes, tenant) });
  await logRequest(copy, response.clone(), tenant, clientId, Date.now() - started);
  return response;
}

// One log line per request (book lesson 18.12, rule 6): which company, person
// and app, which tool, which database, and how it went. Never the token, the
// tool's input or its result.
async function logRequest(request: Request, response: Response, tenant: TenantContext, clientId: string, ms: number) {
  type Asked = { method?: unknown; params?: { name?: unknown } };
  type Answered = { error?: unknown; result?: { isError?: boolean } };
  const asked = (await request.json().catch(() => ({}))) as Asked;
  const answered = (await response.json().catch(() => ({}))) as Answered;
  const { requestId, orgId, userId, database } = tenant;
  const outcome = !response.ok || answered.error ? "refused" : answered.result?.isError ? "tool_error" : "ok";
  const short = (value: unknown) => (typeof value === "string" ? value.slice(0, 64) : null);
  console.log(JSON.stringify({ event: "mcp", requestId, orgId, userId, app: short(clientId), method: short(asked?.method), tool: short(asked?.params?.name), database, outcome, ms }));
}

// A plain 403 for a caller we know but who may not use this server now. It
// is not a scope problem, so asking for more scopes wouldn't help.
const forbidden = (message: string) => problem(403, `Forbidden: ${message}`);

function problem(status: 403 | 503, message: string): Response {
  return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message } }, { status });
}
