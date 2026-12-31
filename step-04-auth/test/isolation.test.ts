import { describe, expect, it } from "vitest";
import { ALICE, BOB, CAROL, callTool, mcp } from "./mcp";

// Tenant isolation: one user must never read, list or delete another user's
// notes, inside the same company or across companies, even when they know or
// guess the note's ID. The caller always comes from the verified token, so
// these tests only change WHO calls, never what the request says.

// Alice in another company: same person, different tenant.
const ALICE_AT_LAHORE = { ...ALICE, orgId: CAROL.orgId };

async function alicesNote(): Promise<string> {
  const created = await callTool("create_note", { account: "Karachi Foods", kind: "call", text: "Alice's private note." }, ALICE);
  return created.structuredContent.note.id;
}

describe("tenant isolation", () => {
  for (const [who, intruder] of [
    ["a colleague in the same company", BOB],
    ["someone in another company", CAROL],
    ["the same user in another company", ALICE_AT_LAHORE],
  ] as const) {
    it(`hides a note from ${who}`, async () => {
      const id = await alicesNote();

      const read = await callTool("get_note", { id }, intruder);
      expect(read.isError).toBe(true);

      const list = await callTool("list_notes", { limit: 50 }, intruder);
      expect(list.structuredContent.notes.map((n: { id: string }) => n.id)).not.toContain(id);

      const resource = await mcp("resources/read", { uri: `note://${id}` }, intruder);
      expect(resource.error?.code).toBe(-32602);

      const resources = await mcp("resources/list", {}, intruder);
      expect(resources.result.resources.map((r: { uri: string }) => r.uri)).not.toContain(`note://${id}`);

      const deleted = await callTool("delete_note", { id }, intruder);
      expect(deleted.isError).toBe(true);

      // The note is still there for its owner.
      const own = await callTool("get_note", { id }, ALICE);
      expect(own.structuredContent.note.text).toBe("Alice's private note.");
    });
  }

  it("marks every caller-dependent list and read as private, so no shared cache mixes them up", async () => {
    const id = await alicesNote();
    const list = await mcp("resources/list", {}, ALICE);
    expect(list.result.cacheScope).toBe("private");
    const read = await mcp("resources/read", { uri: `note://${id}` }, ALICE);
    expect(read.result.cacheScope).toBe("private");
  });

  it("takes no user or company from tool input: extra fields are ignored, not obeyed", async () => {
    const id = await alicesNote();
    // Carol's request names Alice's company and user. The schema drops the
    // unknown fields, and the server still uses Carol's own identity.
    const sneaky = await callTool("get_note", { id, orgId: ALICE.orgId, userId: ALICE.userId }, CAROL);
    expect(sneaky.isError).toBe(true);
  });
});

describe("list_company_members (admin only)", () => {
  it("refuses a member with a clear 403-style error", async () => {
    const result = await callTool("list_company_members", {}, BOB);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("403");
    expect(result.content[0].text).toContain("admin");
  });
});
