import type { AuthInfo } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Role } from "./auth";
import type { DatabaseName } from "./databases";

// Who is calling, for which company: worked out ONCE per request, here, and
// handed to everything else. Book lessons 18.10 and 18.12.
//
//   orgId     the company, from the verified token only. The user picked it
//             when they connected the app, and the token keeps it for life.
//   userId    the person, from the same token.
//   role      what the person may do in that company NOW, read from the member
//             table on every request. Membership decides which company's data a
//             call may touch. The role decides what it may do there.
//   tier      "shared" or "enterprise": how this company's data is kept apart.
//   database  which database holds its data (src/router.ts).
//   requestId names this one request in the logs and in background work.
export type Tier = "shared" | "enterprise";
export type TenantContext = {
  orgId: string;
  userId: string;
  role: Role;
  tier: Tier;
  database: DatabaseName;
  requestId: string;
};

// What the tools receive: the context without the two fields that say where
// the data lives. A tool that tried to read `tier` wouldn't compile.
export type Caller = Omit<TenantContext, "tier" | "database">;

// Better Auth's IDs are letters and digits. Anything else (such as a ":")
// could break a key's shape, so it is refused before it is used in one.
const ID = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

// The two lookups resolveTenant needs. src/index.ts supplies the real ones.
export type TenantLookups = {
  role(userId: string, orgId: string): Promise<Role | null>;
  route(orgId: string): Promise<{ tier: Tier; database: DatabaseName }>;
};

// From "the token says" to "this is allowed now". Returns null when the person
// is not a member of that company (any more), and the caller must then stop.
export async function resolveTenant(claimed: TenantEnvelope, lookups: TenantLookups): Promise<TenantContext | null> {
  const { orgId, userId, requestId } = TenantEnvelopeSchema.parse(claimed);
  const role = await lookups.role(userId, orgId);
  if (!role) return null;
  return { orgId, userId, role, ...(await lookups.route(orgId)), requestId };
}

// ---------------------------------------------------------------------------
// Names that carry the company. Every key, object and message this server ever
// stores or sends gets its name here, so two companies can't share one.
// ---------------------------------------------------------------------------

// A Workers KV key: tenantKey(ctx, "settings") -> "org:<orgId>:settings".
// Each part is escaped, so a part that holds ":" can't imitate another key.
export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: [string, ...string[]]): string {
  if (parts.some((part) => part === "")) throw new Error("A key part is empty.");
  return ["org", ID.parse(ctx.orgId), ...parts.map(encodeURIComponent)].join(":");
}

// A Durable Object name (step 11): one object per person per company. Someone
// who works for two companies gets two objects, so nothing crosses over.
export function tenantObjectName(ctx: Pick<TenantContext, "orgId" | "userId">): string {
  return `org:${ID.parse(ctx.orgId)}:user:${ID.parse(ctx.userId)}`;
}

// What every queue message, Workflow run, task and event carries (steps 12 to
// 15). It holds no role on purpose: the work may run hours later, and the role
// must be looked up again then, not remembered from now.
export const TenantEnvelopeSchema = z.object({ orgId: ID, userId: ID, requestId: z.string().min(1).max(100) });
export type TenantEnvelope = z.infer<typeof TenantEnvelopeSchema>;

export const tenantEnvelope = ({ orgId, userId, requestId }: TenantContext): TenantEnvelope => ({ orgId, userId, requestId });

// Opening an envelope is resolveTenant again: a background handler calls it
// with the message's envelope right before each write, and stops on null.

// ---------------------------------------------------------------------------
// The MCP SDK carries the context from src/index.ts to the server factory in
// authInfo.extra. Only our own code puts it there, after checking the token.
// ---------------------------------------------------------------------------
export function toAuthInfo(token: string, clientId: string, scopes: string[], tenant: TenantContext): AuthInfo {
  return { token, clientId, scopes, extra: { tenant } };
}

export function tenantFrom(authInfo: AuthInfo | undefined): TenantContext {
  const tenant = authInfo?.extra?.tenant as TenantContext | undefined;
  // This can only happen if /mcp were reached without the token check, so
  // fail loudly rather than serve anyone's sales.
  if (!tenant) throw new Error("No verified tenant for this request.");
  return tenant;
}
