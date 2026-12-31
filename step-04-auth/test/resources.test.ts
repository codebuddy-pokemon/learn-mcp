import { describe, expect, it } from "vitest";
import { callTool, mcp } from "./mcp";

async function createNote(account: string, text: string): Promise<string> {
  const created = await callTool("create_note", { account, kind: "call", text });
  return created.structuredContent.note.id;
}

describe("notes as resources", () => {
  it("offers the note://{id} template", async () => {
    const { result } = await mcp("resources/templates/list");
    expect(result.resourceTemplates.map((t: { uriTemplate: string }) => t.uriTemplate)).toEqual(["note://{id}"]);
  });

  it("lists a new note and reads its text back", async () => {
    const id = await createNote("Karachi Foods", "Ali wants a price list by Friday.");

    const list = await mcp("resources/list");
    const listed = list.result.resources.find((r: { uri: string }) => r.uri === `note://${id}`);
    expect(listed.title).toContain("Karachi Foods");

    const read = await mcp("resources/read", { uri: listed.uri });
    expect(read.result.contents).toEqual([
      { uri: `note://${id}`, mimeType: "text/plain", text: "Ali wants a price list by Friday." },
    ]);
  });

  it("pages the list: 60 notes arrive as two pages with none missing", async () => {
    const ids = await Promise.all(Array.from({ length: 60 }, (_, i) => createNote(`Shop ${i}`, `Note ${i}`)));

    const uris: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const { result } = await mcp("resources/list", cursor ? { cursor } : {});
      uris.push(...result.resources.map((r: { uri: string }) => r.uri));
      cursor = result.nextCursor;
      pages++;
    } while (cursor);

    expect(pages).toBeGreaterThan(1);
    for (const id of ids) expect(uris).toContain(`note://${id}`);
  });

  it("answers with a clear error for a deleted, unknown or malformed address", async () => {
    const id = await createNote("Karachi Foods", "Temporary.");
    await callTool("delete_note", { id });

    for (const uri of [`note://${id}`, `note://${crypto.randomUUID()}`, "note://not-a-real-id"]) {
      const { result, error } = await mcp("resources/read", { uri });
      expect(result).toBeUndefined();
      expect(error?.code).toBe(-32602);
    }
  });
});
