import { createExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect } from "vitest";
import worker from "../src/index";

// A tiny MCP client for the tests. It sends one request the way a 2026-07-28
// client does: no session and no handshake, just the protocol version, the
// method, and the name of what is being used (a tool, a prompt or a URI).
//
// It calls the Worker's fetch directly, still inside the Workers runtime. The
// runtime won't let one request touch another request's stream, so a test that
// listens on a stream while it creates a note must do both in one place.
let nextId = 1;
export async function send(method: string, params: Record<string, unknown> = {}): Promise<Response> {
  const name = params.name ?? params.uri;
  return worker.fetch(
    new Request<unknown, IncomingRequestCfProperties>("https://example.com/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": method,
        ...(typeof name === "string" ? { "mcp-name": name } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: nextId++,
        method,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    }),
    env,
    createExecutionContext(),
  );
}

// Send a request and read its one JSON answer.
export async function mcp(method: string, params: Record<string, unknown> = {}) {
  const response = await send(method, params);
  // any: each method returns a different shape, and each test checks only the fields it needs.
  return (await response.json()) as { result?: any; error?: { code: number; message: string } };
}

export async function callTool(name: string, args: Record<string, unknown>) {
  const reply = await mcp("tools/call", { name, arguments: args });
  expect(reply.error).toBeUndefined();
  return reply.result;
}
