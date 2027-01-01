import type { Adapter, Role } from "./auth";
import { toRole } from "./auth";
import { Forbidden, InputProblem } from "./db";
import type { Caller } from "./tenant";

// A company's people (book lesson 18.14): who is in it, inviting, removing.
//
// Better Auth's own endpoints for this expect a browser session, not the AI
// app's token, so these functions write through its database layer and check
// the admin role themselves. Each one works on caller.orgId and nothing else.

export type Member = { name: string; email: string; role: Role };
type MemberRow = { userId: string; organizationId: string; role: string };

const INVITATION_HOURS = 48;

function requireAdmin(caller: Caller, action: string) {
  if (caller.role !== "admin") throw new Forbidden(action);
}

export async function listMembers(db: Adapter, caller: Caller): Promise<Member[]> {
  requireAdmin(caller, "list the company's members");
  const rows = await db.findMany<MemberRow>({ model: "member", where: [{ field: "organizationId", value: caller.orgId }], limit: 100 });
  if (rows.length === 0) return [];
  const users = await db.findMany<{ id: string; name: string; email: string }>({
    model: "user",
    where: [{ field: "id", value: rows.map((m) => m.userId), operator: "in" }],
  });
  const byId = new Map(users.map((u) => [u.id, u]));
  return rows.map((m) => ({ name: byId.get(m.userId)?.name ?? "", email: byId.get(m.userId)?.email ?? "", role: toRole(m.role) ?? "member" }));
}

export type MyCompany = { name: string; role: Role; current: boolean };

// The one question that looks past the current company, and only at the
// caller's own memberships: names and roles, never another company's data.
export async function listMyCompanies(db: Adapter, caller: Caller): Promise<MyCompany[]> {
  const rows = await db.findMany<MemberRow>({ model: "member", where: [{ field: "userId", value: caller.userId }], limit: 100 });
  if (rows.length === 0) return [];
  const companies = await db.findMany<{ id: string; name: string }>({
    model: "organization",
    where: [{ field: "id", value: rows.map((m) => m.organizationId), operator: "in" }],
  });
  const roles = new Map(rows.map((m) => [m.organizationId, toRole(m.role) ?? "member"]));
  return companies.map((c) => ({ name: c.name, role: roles.get(c.id)!, current: c.id === caller.orgId }));
}

export async function inviteMember(db: Adapter, caller: Caller, invite: { email: string; role: Role }) {
  requireAdmin(caller, "invite people");
  const email = invite.email.toLowerCase();
  // Says "already a member" only about this company. Whether the email has an
  // account, or belongs to some other company, is not the admin's to know.
  if (await memberByEmail(db, caller.orgId, email)) throw new InputProblem(`${email} is already in your company, so no invitation was made.`);

  // A new invitation replaces an older one for the same person.
  await cancelInvitations(db, caller.orgId, email);
  const expiresAt = new Date(Date.now() + INVITATION_HOURS * 3_600_000);
  const { id } = await db.create<{ id: string }>({
    model: "invitation",
    data: { organizationId: caller.orgId, email, role: invite.role, status: "pending", inviterId: caller.userId, expiresAt, createdAt: new Date() },
  });
  return { id, email, role: invite.role, expiresAt: expiresAt.toISOString() };
}

export async function removeMember(db: Adapter, caller: Caller, address: string) {
  requireAdmin(caller, "remove people");
  const email = address.toLowerCase();
  const member = await memberByEmail(db, caller.orgId, email);
  if (!member) {
    throw new InputProblem(`Nobody with the email ${email} is in your company, so nobody was removed. Use list_company_members to see the right address.`);
  }
  if (toRole(member.role) === "admin") {
    const everyone = await db.findMany<MemberRow>({ model: "member", where: [{ field: "organizationId", value: caller.orgId }] });
    if (everyone.filter((m) => toRole(m.role) === "admin").length === 1) {
      throw new InputProblem(`${email} is the company's only admin, so nobody was removed. A company without an admin could never be managed again. Invite another admin first.`);
    }
  }

  const theirs = [{ field: "userId", value: member.userId }];
  // From this line on, their very next call gets a 403: the role is read on every request.
  await db.deleteMany({ model: "member", where: [...theirs, { field: "organizationId", value: caller.orgId }] });
  // Then throw away what their apps kept for this company: the tokens they
  // renew with, and the consent. Their other companies aren't touched.
  for (const model of ["oauthRefreshToken", "oauthAccessToken", "oauthConsent"]) {
    await db.deleteMany({ model, where: [...theirs, { field: "referenceId", value: caller.orgId }] });
  }
  await cancelInvitations(db, caller.orgId, email);

  // Company sign-in adds staff back when they sign in, so the admin must also
  // close the account at their own identity provider.
  const sso = await db.findOne({ model: "ssoProvider", where: [{ field: "organizationId", value: caller.orgId }] });
  return { email, alsoRemoveFromCompanySignIn: sso !== null };
}

async function memberByEmail(db: Adapter, orgId: string, email: string): Promise<MemberRow | null> {
  const user = await db.findOne<{ id: string }>({ model: "user", where: [{ field: "email", value: email }] });
  if (!user) return null;
  return db.findOne<MemberRow>({ model: "member", where: [{ field: "userId", value: user.id }, { field: "organizationId", value: orgId }] });
}

const cancelInvitations = (db: Adapter, orgId: string, email: string) =>
  db.updateMany({
    model: "invitation",
    where: [{ field: "organizationId", value: orgId }, { field: "email", value: email }, { field: "status", value: "pending" }],
    update: { status: "canceled" },
  });
