import { expect } from "vitest";
import type { Identity } from "../src/identity";
import { serveMcp } from "../src/index";

// A tiny MCP client for the tests. It sends one request the way a 2026-07-28
// client does: no session and no handshake, just the protocol version, the
// method, and the name of what is being used (a tool, a prompt or a URI).
//
// It calls serveMcp, the part of the Worker that runs AFTER the token has been
// checked, with a made-up caller. So these tests check what each caller can
// reach; test/auth.test.ts checks the token itself.

// People in three companies (the IDs are made up, like Better Auth's).
export const ALICE: Identity = { userId: "uAlice", orgId: "oKarachiFoods", role: "admin" };
export const BOB: Identity = { userId: "uBob", orgId: "oKarachiFoods", role: "member" };
export const CAROL: Identity = { userId: "uCarol", orgId: "oLahoreTraders", role: "admin" };
// A third company with its own copy of the demo year, where test/orders.test.ts
// records new orders, so the other tests' totals never change.
export const DANA: Identity = { userId: "uDana", orgId: "oIslamabadMart", role: "member" };

let nextId = 1;
export function request(method: string, params: Record<string, unknown> = {}): Request {
  const name = params.name ?? params.uri;
  return new Request("http://localhost/mcp", {
    method: "POST",
    headers: {
      host: "localhost",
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
  });
}

export function send(method: string, params: Record<string, unknown> = {}, who: Identity = ALICE): Promise<Response> {
  return serveMcp(request(method, params), who);
}

// Send a request and read its one JSON answer.
export async function mcp(method: string, params: Record<string, unknown> = {}, who: Identity = ALICE) {
  const response = await send(method, params, who);
  // any: each method returns a different shape, and each test checks only the fields it needs.
  return (await response.json()) as { result?: any; error?: { code: number; message: string } };
}

export async function callTool(name: string, args: Record<string, unknown>, who: Identity = ALICE) {
  const reply = await mcp("tools/call", { name, arguments: args }, who);
  expect(reply.error).toBeUndefined();
  return reply.result;
}
