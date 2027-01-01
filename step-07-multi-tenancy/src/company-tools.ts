import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Member, MyCompany } from "./members";
import { databaseError, toolError } from "./server";
import { SettingsSchema, type Settings } from "./settings";

// The tools about the company itself: its settings and its people. None takes
// a company ID or a user ID. A person is named by email, and only ever looked
// for inside the caller's own company.

export type CompanyServices = {
  readSettings(): Promise<Settings>;
  saveSettings(changes: Partial<Settings>): Promise<Settings>;
  listMembers(): Promise<Member[]>;
  listMyCompanies(): Promise<MyCompany[]>;
  inviteMember(invite: { email: string; role: "admin" | "member" }): Promise<{ email: string; role: "admin" | "member"; expiresAt: string; link: string }>;
  removeMember(email: string): Promise<{ email: string; alsoRemoveFromCompanySignIn: boolean }>;
};

const RoleSchema = z.enum(["admin", "member"]);
const EmailSchema = z.email().max(200);

const MemberSchema = z.object({
  name: z.string().describe("The member's name."),
  email: z.string().describe("The member's email address."),
  role: RoleSchema.describe("What the member may do in the company."),
});

const UpdateSettingsInput = z.object({
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/)
    .optional()
    .describe("The three-letter currency code, such as PKR or USD. This only changes the label on amounts: nothing is converted."),
  fiscalYearStartMonth: SettingsSchema.shape.fiscalYearStartMonth.optional(),
  salesThreshold: SettingsSchema.shape.salesThreshold.optional(),
});

const describeSettings = (s: Settings) =>
  `Currency: ${s.currency}. Financial year starts in month ${s.fiscalYearStartMonth}. An order above ${s.currency} ${s.salesThreshold} counts as large.`;

export function registerCompanyTools(server: McpServer, services: CompanyServices): void {
  const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

  server.registerTool(
    "list_my_companies",
    {
      title: "List my companies",
      description:
        "List the companies the signed-in user belongs to, their role in each, and which one this connection is for. Use this when the user asks which company they are working in, or wants to see or switch to another company. No tool can switch companies: this connection stays with one company. To work in another, the user must disconnect this app and connect it again, and choose that company when asked.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        companies: z.array(z.object({ name: z.string(), role: RoleSchema, current: z.boolean().describe("True for the company this connection is for.") })),
      }),
      annotations: readOnly,
    },
    async () => {
      const companies = await services.listMyCompanies();
      const lines = companies.map((c) => `- ${c.name}: ${c.role}${c.current ? " (this connection)" : ""}`);
      return {
        content: [{ type: "text", text: `${lines.join("\n")}\nTo work in another company, disconnect this app, connect it again and choose that company.` }],
        structuredContent: { companies },
      };
    },
  );

  server.registerTool(
    "get_company_settings",
    {
      title: "Show company settings",
      description:
        "Show the settings of the signed-in user's company: its currency, the month its financial year starts, and the amount above which an order counts as large. Any member may use this. To change them, use update_company_settings.",
      inputSchema: z.object({}),
      outputSchema: SettingsSchema,
      annotations: readOnly,
    },
    async () => {
      try {
        const settings = await services.readSettings();
        return { content: [{ type: "text", text: describeSettings(settings) }], structuredContent: settings };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Change company settings",
      description:
        "Change one or more settings of the signed-in user's company: currency, financial year start or large-order amount. Only company admins may use this, and it affects everyone in the company. Give only the fields the user asked to change; the others stay as they are. Changing the currency relabels amounts and converts nothing, so tell the user that before you do it.",
      inputSchema: UpdateSettingsInput,
      outputSchema: SettingsSchema,
      // It overwrites the old values, so destructive. The same call twice ends the same way.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (changes) => {
      if (Object.values(changes).every((value) => value === undefined)) {
        return toolError("Nothing to change: give at least one of currency, fiscalYearStartMonth or salesThreshold. Use get_company_settings to see the values now.");
      }
      try {
        const settings = await services.saveSettings(changes);
        return { content: [{ type: "text", text: `Saved. ${describeSettings(settings)}` }], structuredContent: settings };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in the signed-in user's company, with each person's name, email and role (admin or member). Only company admins may use this. Use it when an admin asks who is in their team or who has admin rights. These are the user's colleagues, not the shops that buy from them: for those, use answer_business_question.",
      inputSchema: z.object({}),
      outputSchema: z.object({ members: z.array(MemberSchema) }),
      annotations: readOnly,
    },
    async () => {
      try {
        const members = await services.listMembers();
        const lines = members.map((m) => `- ${m.name} <${m.email}>: ${m.role}`);
        return { content: [{ type: "text", text: `${members.length} member(s) in your company:\n${lines.join("\n")}` }], structuredContent: { members } };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "invite_member",
    {
      title: "Invite someone to the company",
      description:
        "Invite a person to the signed-in user's company by email, as a member or an admin. Only company admins may use this. It returns a link, valid for 48 hours, that works only for that email address. The server sends no email, so give the user the link and ask them to send it themselves. Inviting the same person again replaces the older link. Invite as admin only if the user says so.",
      inputSchema: z.object({
        email: EmailSchema.describe("The email address of the person to invite."),
        role: RoleSchema.default("member").describe("What they may do: member (use the sales tools) or admin (also manage people and settings). Defaults to member."),
      }),
      outputSchema: z.object({ email: z.string(), role: RoleSchema, expiresAt: z.string(), link: z.string().describe("The page where the invited person joins.") }),
      // Not idempotent: each call makes a new link and ends the old one.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (invite) => {
      try {
        const invitation = await services.inviteMember(invite);
        return {
          content: [{ type: "text", text: `Invitation for ${invitation.email} as ${invitation.role}, valid until ${invitation.expiresAt}. No email was sent. Send them this link: ${invitation.link}` }],
          structuredContent: invitation,
        };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove someone from the company",
      description:
        "Remove a person from the signed-in user's company by email. Only company admins may use this. They lose access on their very next call, and must be invited again to come back. Orders they recorded stay. Confirm the email address with the user before you call this. The company's only admin can't be removed.",
      inputSchema: z.object({ email: EmailSchema.describe("The email address of the member to remove, as list_company_members shows it.") }),
      outputSchema: z.object({
        email: z.string(),
        alsoRemoveFromCompanySignIn: z.boolean().describe("True if the company uses its own sign-in (SSO). The person must be removed there too, or signing in would add them again."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ email }) => {
      try {
        const removed = await services.removeMember(email);
        const warning = removed.alsoRemoveFromCompanySignIn
          ? " Your company uses its own sign-in (SSO): close their account there too, or signing in would add them again."
          : "";
        return { content: [{ type: "text", text: `${removed.email} was removed and has no access from now on.${warning}` }], structuredContent: removed };
      } catch (error) {
        return databaseError(error);
      }
    },
  );
}
