import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { sso } from "@better-auth/sso";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";
import { allowedClientHost, fetchClientMetadata } from "./client-metadata";

// The sign-in server ("the front desk"). Better Auth runs inside this same
// Worker and keeps its records in the D1 database AUTH_DB. It does four jobs:
//   1. signs people in with an email and password,
//   2. keeps companies, members and roles (the organization plugin),
//   3. acts as the OAuth server Claude and ChatGPT talk to (the mcp plugin),
//   4. signs access tokens with its own key, published at /api/auth/jwks,
//   5. lets a company's staff sign in with their company account (SSO).
//
// The sales tools never import this file's database. They only see the
// identity that src/tenant.ts works out from a verified token.

// The one permission our tools need. The sign-in server puts it in every
// access token, and /mcp refuses a token without it.
export const SALES_SCOPE = "sales";

// The claim in the access token that names the company the user chose when
// they connected. It is read only from a token we signed ourselves.
export const COMPANY_CLAIM = "org_id";

// The only roles. "admin" may see, invite and remove the company's members and
// change its settings; "member" may not.
export type Role = "admin" | "member";

// The settings the sign-in server needs. The Worker passes its D1 database;
// the schema tool's copy (src/auth.cli.ts) passes an empty local SQLite one.
type AuthSettings = {
  database: D1Database | import("node:sqlite").DatabaseSync;
  baseURL: string;
  secret: string;
};

// The small part of Better Auth's database layer this file uses. Going through
// it (instead of raw SQL) works the same on D1 and on the schema tool's SQLite.
type Where = { field: string; value: string | string[]; operator?: "in" };
export type Adapter = {
  findOne<T>(query: { model: string; where: Where[] }): Promise<T | null>;
  findMany<T>(query: { model: string; where: Where[]; limit?: number }): Promise<T[]>;
  create<T>(query: { model: string; data: Record<string, unknown> }): Promise<T>;
  updateMany(query: { model: string; where: Where[]; update: Record<string, unknown> }): Promise<number>;
  deleteMany(query: { model: string; where: Where[] }): Promise<number>;
};
type AuthContextLike = { $context: Promise<{ adapter: Adapter }> };

// Identity providers companies may link for SSO: Okta, Auth0 (Okta's
// developer product) and Microsoft Entra ID.
export const SSO_PROVIDER_ORIGINS = [
  "https://*.okta.com",
  "https://*.oktapreview.com",
  "https://*.auth0.com",
  "https://login.microsoftonline.com",
];

// The address of the MCP endpoint. Every access token is made for this exact
// address (its "audience"), so a token for another server is refused.
export const mcpResource = (baseURL: string) => `${baseURL}/mcp`;

// Build a new auth instance. On Workers we build one per request: an instance
// kept between requests can hold on to another request's I/O and hang (book
// field guide F3), and it would keep state in memory, which we never do.
export function createAuth({ database, baseURL, secret }: AuthSettings) {
  // The callbacks below need the finished instance to reach the database, so
  // they read it from here once betterAuth() has returned.
  let self: AuthContextLike | undefined;
  const adapter = async () => (await self!.$context).adapter;

  const auth = betterAuth({
    appName: "Stockroom sales",
    database,
    baseURL,
    secret,
    // Everything Better Auth serves lives under /api/auth.
    basePath: "/api/auth",

    // Sign-in with an email and password. Better Auth stores only a hash of
    // the password, never the password itself (book lesson 18.1).
    emailAndPassword: { enabled: true, minPasswordLength: 10 },

    // Slow down password guessing: at most 5 sign-in or sign-up tries a
    // minute from one address. The counts live in D1, because each request
    // builds a new auth instance, so counts kept in memory would always start
    // at zero. Cloudflare tells us the caller's real address.
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 100,
      customRules: {
        "/sign-in/email": { window: 60, max: 5 },
        "/sign-up/email": { window: 60, max: 5 },
      },
    },
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },

    // Session JWTs are signed with the same key as access tokens, so turn off
    // the route and header that hand them out. Otherwise a session JWT could
    // pass for an access token (Better Auth's MCP plugin docs).
    disabledPaths: ["/token"],

    // The identity providers a company may link for SSO. Better Auth fetches
    // a provider's discovery document, keys and tokens only from these hosts,
    // so a company admin can't point our server at some other address. They
    // are trusted only on the SSO routes, not for the rest of the sign-in.
    trustedOrigins: (request) => {
      const path = request ? new URL(request.url).pathname : "";
      return path.startsWith("/api/auth/sso/") || path === "/api/auth/sign-in/sso" ? SSO_PROVIDER_ORIGINS : [];
    },

    // Never join a new sign-in method (such as a company SSO account) to an
    // existing account just because the email matches. An SSO provider is
    // set up by a company admin, who could otherwise claim anyone's email.
    account: { accountLinking: { disableImplicitLinking: true } },

    databaseHooks: {
      user: {
        create: {
          // A first sign-up gets a personal company, with the new user as its
          // admin, so every user belongs to a tenant from the first minute.
          // Someone arriving through their company's SSO is skipped: the SSO
          // plugin adds them to that company instead (see sso() below).
          after: async (user, context) => {
            if (context?.path?.startsWith("/sso/")) return;
            const db = await adapter();
            const company = await db.create<{ id: string }>({
              model: "organization",
              data: {
                name: `${user.name || user.email}'s company`,
                slug: `personal-${user.id.toLowerCase()}`,
                createdAt: new Date(),
              },
            });
            await db.create({
              model: "member",
              data: { organizationId: company.id, userId: user.id, role: "admin", createdAt: new Date() },
            });
          },
        },
      },
      session: {
        create: {
          // A new session starts in one of the user's companies, so the
          // company picker has a sensible default.
          before: async (session) => {
            const first = await (await adapter()).findOne<{ organizationId: string }>({
              model: "member",
              where: [{ field: "userId", value: session.userId }],
            });
            return { data: { ...session, activeOrganizationId: first?.organizationId ?? null } };
          },
        },
      },
    },

    plugins: [
      // Signs access tokens and publishes the public half of the key at
      // /api/auth/jwks. disableSettingJwtHeader: see disabledPaths above.
      jwt({ disableSettingJwtHeader: true }),

      // Companies (Better Auth calls them organizations), members and roles.
      // The person who creates a company becomes its admin.
      //
      // An invitation can be accepted only by a signed-in person whose email
      // is VERIFIED and is the one invited: anyone can type any email when
      // they create an account. This server sends no email, so the operator
      // verifies people (see TENANCY.md, "Known limits").
      organization({
        creatorRole: "admin",
        requireEmailVerificationOnInvitation: true,
        organizationHooks: {
          // An invitation is only as good as the admin who sent it. If they
          // were removed or demoted since, it no longer opens the door.
          beforeAcceptInvitation: async ({ invitation }) => {
            if ((await roleIn(await adapter(), invitation.inviterId, invitation.organizationId)) !== "admin") {
              throw new APIError("FORBIDDEN", { message: "The person who sent this invitation is no longer an admin. Ask the company for a new one." });
            }
          },
        },
      }),

      // The OAuth server for MCP. It publishes the discovery documents, runs
      // sign-in and consent, and issues tokens bound to our /mcp address.
      mcp({
        resource: mcpResource(baseURL),
        loginPage: "/sign-in",
        consentPage: "/consent",
        scopes: ["openid", "profile", "email", "offline_access", SALES_SCOPE],
        // Ten-minute access tokens: a removed user loses access quickly.
        // The app renews them with a refresh token, without a new sign-in.
        accessTokenExpiresIn: 600,
        // A used refresh token never works again (no 30-second grace).
        refreshTokenReuseInterval: 0,

        // Consent is stored per company: approving the app for one company
        // says nothing about another. The company is the one picked on the
        // consent page, which saves it on the session.
        postLogin: {
          page: "/consent",
          // Send the user to the picker only if their session has no company
          // they still belong to.
          shouldRedirect: async ({ session }) => {
            const orgId = session.activeOrganizationId as string | undefined;
            return !orgId || !(await roleIn(await adapter(), session.userId, orgId));
          },
          consentReferenceId: async ({ session, user }) => {
            const orgId = session.activeOrganizationId as string | undefined;
            if (!orgId || !(await roleIn(await adapter(), user.id, orgId))) {
              throw new APIError("FORBIDDEN", { message: "Choose a company you belong to." });
            }
            return orgId;
          },
        },

        // Put the chosen company into every access token, at the first
        // exchange and at every refresh. Membership is checked again here, so
        // a removed user's next refresh fails (Better Auth doesn't check it).
        customAccessTokenClaims: async ({ user, referenceId }) => {
          if (!user || !referenceId || !(await roleIn(await adapter(), user.id, referenceId))) {
            throw new APIError("BAD_REQUEST", {
              error: "invalid_grant",
              error_description: "This user is no longer a member of that company.",
            });
          }
          return { [COMPANY_CLAIM]: referenceId };
        },

        // Dynamic Client Registration: the older way for an app to introduce
        // itself. The 2026-07-28 spec prefers CIMD (below) but still allows
        // DCR as a fallback, and some clients only know DCR.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: "infer",
        clientRegistrationDefaultScopes: ["openid", "profile", "email", "offline_access", SALES_SCOPE],
      }),

      // Single sign-on (book field guide F3, "sign in with your company").
      // A company admin links their company's identity provider, such as
      // Okta or Microsoft Entra ID, on the /company/sso page. Its staff then
      // sign in with their company account. SSO proves who they are; our
      // server still decides what they may do:
      //   - they join the linked company as "member", never "admin";
      //   - the access token is still ours, made for our /mcp address. The
      //     identity provider's own token is never passed on;
      //   - membership and role are still checked on every request.
      // Only a company's admin may link a provider (the plugin checks this).
      // An SSO sign-in never takes over an existing account with the same
      // email: the provider's "email verified" claim isn't trusted (the
      // plugin's default), and implicit account linking is off (below).
      sso({
        organizationProvisioning: { defaultRole: "member" },
        // One provider per company admin is plenty for this step.
        providersLimit: 1,
      }),

      // Client ID Metadata Documents: the preferred way. The app's client_id
      // is a web address describing the app, which this server fetches.
      cimd({
        fetchClientMetadataResource: fetchClientMetadata,
        metadataProfile: "mcp-2026-07-28",
        // Fetch documents only from hosts on our short list (see
        // src/client-metadata.ts for why a Worker needs this).
        isMetadataDocumentUrlAllowed: (clientIdUrl) => allowedClientHost(clientIdUrl),
      }),
    ],
  });
  self = auth as unknown as AuthContextLike;
  return auth;
}

export type Auth = ReturnType<typeof createAuth>;

// The user's role in one company, or null if they aren't a member. Read from
// Better Auth's member table every time, so a removal or a demotion counts
// from the very next request.
export async function roleIn(db: Adapter, userId: string, orgId: string): Promise<Role | null> {
  const member = await db.findOne<{ role: string }>({
    model: "member",
    where: [
      { field: "userId", value: userId },
      { field: "organizationId", value: orgId },
    ],
  });
  return toRole(member?.role);
}

// Better Auth's database layer, for code that has the auth instance.
export const authDatabase = async (auth: Auth): Promise<Adapter> => (await (auth as unknown as AuthContextLike).$context).adapter;

// Better Auth can store several roles as "admin,member".
export function toRole(stored: string | undefined): Role | null {
  const roles = stored?.split(",") ?? [];
  if (roles.includes("admin") || roles.includes("owner")) return "admin";
  if (roles.includes("member")) return "member";
  return null;
}
