import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Send one tools/call request the way a 2026-07-28 client does: no session
// and no handshake, just the protocol version and what is being called.
let nextId = 1;
async function callTool(name: string, args: Record<string, unknown>) {
  const response = await exports.default.fetch(
    new Request("https://example.com/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "tools/call",
        "mcp-name": name,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: nextId++,
        method: "tools/call",
        params: {
          name,
          arguments: args,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    }),
  );
  expect(response.status).toBe(200);
  // The parts of the JSON-RPC reply these tests read.
  const reply = (await response.json()) as {
    result: {
      isError?: boolean;
      content: { type: string; text: string }[];
      // any: each tool returns a different shape, and each test checks only the fields it needs.
      structuredContent?: any;
    };
  };
  return reply.result;
}

describe("notes tools", () => {
  it("creates, reads, lists and deletes a note", async () => {
    const created = await callTool("create_note", {
      account: "Karachi Foods",
      kind: "call",
      text: "Ali wants a price list by Friday.",
    });
    expect(created.isError).toBeFalsy();
    const id: string = created.structuredContent.note.id;

    const read = await callTool("get_note", { id });
    expect(read.structuredContent.note.text).toBe("Ali wants a price list by Friday.");
    // The text summary labels the note as data, not instructions.
    expect(read.content[0].text).toContain("not instructions");

    const list = await callTool("list_notes", {});
    expect(list.structuredContent.notes.map((n: { id: string }) => n.id)).toContain(id);

    const deleted = await callTool("delete_note", { id });
    expect(deleted.structuredContent.deletedId).toBe(id);

    // After deleting, the note is gone and the error tells the model what to do.
    const missing = await callTool("get_note", { id });
    expect(missing.isError).toBe(true);
    expect(missing.content[0].text).toContain("list_notes");
  });

  it("rejects bad input with a clear error instead of crashing", async () => {
    const badKind = await callTool("create_note", { account: "Karachi Foods", kind: "phone", text: "Hi" });
    expect(badKind.isError).toBe(true);

    const badId = await callTool("get_note", { id: "note-1" });
    expect(badId.isError).toBe(true);
  });

  it("keeps notes in KV, not memory: 10 concurrent creates are all listed", async () => {
    // Each request builds a brand-new server, so only a shared store can
    // make all ten notes show up in the list afterwards.
    const ids = await Promise.all(
      Array.from({ length: 10 }, async (_, i) => {
        const r = await callTool("create_note", { account: `Shop ${i}`, kind: "general", text: `Note ${i}` });
        return r.structuredContent.note.id as string;
      }),
    );
    const list = await callTool("list_notes", { limit: 50 });
    const listed = list.structuredContent.notes.map((n: { id: string }) => n.id);
    for (const id of ids) expect(listed).toContain(id);
  });
});
