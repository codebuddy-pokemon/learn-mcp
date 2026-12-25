import { describe, expect, it } from "vitest";
import { callTool, mcp } from "./mcp";

describe("summarize_notes prompt", () => {
  it("is listed with one optional argument, tag", async () => {
    const { result } = await mcp("prompts/list");
    expect(result.prompts).toHaveLength(1);
    expect(result.prompts[0].name).toBe("summarize_notes");
    expect(result.prompts[0].arguments).toEqual([
      { name: "tag", description: expect.stringContaining("follow_up"), required: false },
    ]);
  });

  it("returns a message for the model, not a finished summary", async () => {
    await callTool("create_note", { account: "Karachi Foods", kind: "call", text: "A very secret price." });

    const { result } = await mcp("prompts/get", { name: "summarize_notes", arguments: {} });
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0].role).toBe("user");
    const { text } = result.messages[0].content;
    expect(text).toContain("list_notes");
    expect(text).toContain("get_note");
    expect(text).toContain("note://{id}");
    // The server filled in a template. It did not read any notes.
    expect(text).not.toContain("secret price");
  });

  it("puts the tag into the message, and treats an empty tag as no tag", async () => {
    const tagged = await mcp("prompts/get", { name: "summarize_notes", arguments: { tag: "follow_up" } });
    expect(tagged.result.messages[0].content.text).toContain('kind "follow_up"');

    const empty = await mcp("prompts/get", { name: "summarize_notes", arguments: { tag: "" } });
    expect(empty.result.messages[0].content.text).not.toContain("kind");
  });

  it("refuses a tag that isn't a note kind", async () => {
    const { error } = await mcp("prompts/get", { name: "summarize_notes", arguments: { tag: "pricing" } });
    expect(error?.code).toBe(-32602);
  });
});
