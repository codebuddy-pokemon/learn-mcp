import type { AuthInfo } from "@modelcontextprotocol/server";
import type { Role } from "./auth";

// Who is calling: the user, the company they chose when they connected, and
// their role in that company right now. src/index.ts works this out once per
// request from a verified token and a fresh look at the member table, and
// every tool receives it. No tool ever takes a user or company ID as input, so the
// model can't ask for someone else's data.
export type Identity = {
  userId: string;
  orgId: string;
  role: Role;
};

// The MCP SDK carries the identity from src/index.ts to the server factory in
// authInfo.extra. Only our own code puts it there, after checking the token.
export function toAuthInfo(token: string, clientId: string, scopes: string[], who: Identity): AuthInfo {
  return { token, clientId, scopes, extra: { identity: who } };
}

export function identityFrom(authInfo: AuthInfo | undefined): Identity {
  const who = authInfo?.extra?.identity as Identity | undefined;
  // This can only happen if /mcp were reached without the token check, so
  // fail loudly rather than serve anyone's sales.
  if (!who) throw new Error("No verified identity for this request.");
  return who;
}
