// ⚠️ A DELIBERATELY BAD tool, kept only for comparison (see TOOL-DESIGN.md).
// It is NOT registered on the live server: nothing imports this file except
// to show what not to do. Compare it with the four notes tools in server.ts.

import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";

export function registerBadNotesTool(server: McpServer): void {
  server.registerTool(
    // Vague name: "do it" with what? It shares no words with what users say
    // ("note", "log", "remember"), so a tool search may never find it.
    "handle",
    {
      // No title and no description: the model must guess what this does.
      inputSchema: z.object({
        // A free-text "action" hides four jobs behind one tool, so a harmless
        // read and a delete share one schema and one set of annotations.
        action: z.string(),
        // Loose types: any string, any length, nothing required.
        data: z.string().optional(),
        id: z.string().optional(),
      }),
      // No annotations: the host can't tell this tool may delete data,
      // so it has no reason to ask the user first.
    },
    async ({ action, data, id }) => {
      if (action === "delete" && id) await env.NOTES.delete(id);
      if (action === "add") await env.NOTES.put(String(Date.now()), data ?? "");
      if (action === "get" && id) {
        const value = await env.NOTES.get(id);
        // No structured content, and the raw note is returned with no label
        // saying it is data rather than instructions.
        return { content: [{ type: "text", text: value ?? "ERR_404" }] };
      }
      // An opaque reply: the model can't tell success from failure.
      return { content: [{ type: "text", text: "ok" }] };
    },
  );
}
