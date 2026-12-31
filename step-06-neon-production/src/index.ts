import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler, type StatelessMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { COMPANY_CLAIM, companyMembers, createAuth, currentRole, mcpResource, SALES_SCOPE, type Auth } from "./auth";
import { forTenant } from "./db";
import { identityFrom, toAuthInfo, type Identity } from "./identity";
import { companySsoPage, consentPage, signInPage, signOutPage, ssoProblemPage } from "./pages";
import { createServer } from "./server";

// The Worker's front door. It sends each request to one of three places:
//   /api/auth/* and /.well-known/*  -> Better Auth (sign-in server, discovery)
//   /sign-in, /consent, /company/sso, /sso-problem, /sign-out -> pages a person sees
//   /mcp                            -> the MCP server, only with a valid token

// Created once, when the Worker starts. The handler holds no request data.
// For each request it calls the factory with the identity that the /mcp
// route below attached after checking the token (see src/identity.ts).
//
// The sales database is reached only through Hyperdrive, as the least-privilege
// role stockroom_app, and only through forTenant, with the company from that
// same verified identity. The Worker holds no connection string of its own:
// the HYPERDRIVE binding gives a local one that only works inside Cloudflare.
//
// responseMode "json": each answer comes back as one plain JSON body, because
// our tools answer at once and never stream progress.
const mcpHandler: StatelessMcpHandler = createMcpHandler(
  ({ authInfo }) => {
    const who = identityFrom(authInfo);
    return createServer(who, {
      listMembers: (orgId) => companyMembers(authFor(env), orgId),
      sales: (work, mode) => forTenant({ connectionString: env.HYPERDRIVE.connectionString, orgId: who.orgId }, work, mode),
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
      // The role is looked up now, not read from the token: a removal or a
      // demotion counts from the very next request, not when the token ends.
      const role = userId && orgId ? await currentRole(auth, userId, orgId) : null;
      if (!role) {
        return forbidden("you are not a member of this company any more. Reconnect the app and choose a company you belong to.");
      }

      const who: Identity = { userId, orgId, role };
      const token = req.headers.get("authorization")?.replace(/^\S+\s+/, "") ?? "";
      const clientId = typeof claims.azp === "string" ? claims.azp : String(claims.client_id ?? "");
      const scopes = typeof claims.scope === "string" ? claims.scope.split(" ") : [];
      return serveMcp(req, who, token, clientId, scopes);
    },
    { resource: mcpResource(baseURL), requiredScopes: [SALES_SCOPE] },
  );
  return handle(request);
}

// Run one MCP request for a caller whose identity has already been checked.
// The tests call this directly with made-up identities, to prove that one
// company can never reach another's sales whatever the request asks for.
export function serveMcp(request: Request, who: Identity, token = "", clientId = "", scopes: string[] = []) {
  return mcpHandler.fetch(request, { authInfo: toAuthInfo(token, clientId, scopes, who) });
}

// A plain 403 for a caller we know but who may not use this server now. It
// is not a scope problem, so asking for more scopes wouldn't help.
function forbidden(message: string): Response {
  return Response.json(
    { jsonrpc: "2.0", id: null, error: { code: -32001, message: `Forbidden: ${message}` } },
    { status: 403 },
  );
}
