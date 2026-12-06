import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Build one MCP tools/call request for greet, the way a 2026-07-28 client
// sends it: no session and no handshake. Every request says which protocol
// version it speaks and what it is (the Mcp-Method and Mcp-Name headers).
function greetRequest(id: number, name: string): Request {
  return new Request("https://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/call",
      "mcp-name": "greet",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: {
        name: "greet",
        arguments: { name },
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
}

// The parts of the JSON-RPC reply this test reads.
type GreetReply = {
  id: number;
  result: { structuredContent: { greeting: string } };
};

describe("stateless server", () => {
  it("answers 20 concurrent greet calls, each with its own name", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `User${i + 1}`);

    // Fire all 20 requests at once, without waiting for one before the next.
    // If any state leaked between requests, some replies would mix up names.
    const replies = await Promise.all(
      names.map(async (name, i) => {
        const response = await exports.default.fetch(greetRequest(i + 1, name));
        expect(response.status).toBe(200);
        return (await response.json()) as GreetReply;
      }),
    );

    replies.forEach((reply, i) => {
      // Each reply belongs to its own request id...
      expect(reply.id).toBe(i + 1);
      const greeting = reply.result.structuredContent.greeting;
      // ...greets exactly its own person...
      expect(greeting).toContain(`Hello, ${names[i]}!`);
      // ...and mentions nobody else. ("User1" is inside "User10", so we
      // compare whole names followed by "!".)
      for (const other of names) {
        if (other !== names[i]) expect(greeting).not.toContain(`${other}!`);
      }
    });
  });
});
