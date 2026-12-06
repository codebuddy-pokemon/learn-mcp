import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// ---------------------------------------------------------------------------
// Schemas. One Zod schema per input and output gives us three things at once:
// the TypeScript type, the runtime check, and the JSON Schema the model reads.
// ---------------------------------------------------------------------------

const GreetInput = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .describe("The name of the person to greet, for example \"Ayesha\"."),
});

const GreetOutput = z.object({
  greeting: z.string().describe("The full greeting sentence."),
});

const GetTimeInput = z.object({
  timezone: z
    .string()
    .max(64)
    .optional()
    .describe(
      "An IANA time zone name such as \"Asia/Karachi\" or \"Europe/London\". Leave it out for UTC.",
    ),
});

const GetTimeOutput = z.object({
  timezone: z.string().describe("The IANA time zone the time is shown in."),
  localTime: z.string().describe("The current date and time in that zone, readable by a person."),
  iso: z.string().describe("The same moment in ISO 8601 UTC format."),
});

// The factory: the handler calls this once for EVERY request, so each request
// gets its own brand-new server. Nothing here is shared between requests,
// which is why two users can never see each other's data.
export function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "1.0.0",
  });

  // The description is a prompt for the model: it says what the tool does
  // AND when to use it, so the model doesn't pick greet for a time question.
  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      description:
        "Write a short, friendly greeting for a person by name. Use this when the user asks you to greet, welcome or say hello to someone. Not for questions about the time.",
      inputSchema: GreetInput,
      outputSchema: GreetOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ name }) => {
      const result = { greeting: `Hello, ${name}! Welcome to Stockroom's MCP server. 👋` };
      return {
        content: [{ type: "text", text: result.greeting }],
        structuredContent: result,
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Get the current date and time, either in UTC or in a given IANA time zone (for example \"Asia/Karachi\" for Pakistan). Use this when the user asks what time or date it is somewhere.",
      inputSchema: GetTimeInput,
      outputSchema: GetTimeOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ timezone }) => {
      const zone = timezone ?? "UTC";
      const now = new Date();

      let localTime: string;
      try {
        localTime = new Intl.DateTimeFormat("en-GB", {
          timeZone: zone,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);
      } catch {
        // A clear, recoverable error: the model can read it and retry
        // with a valid zone instead of the call just failing.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `"${zone}" is not a valid IANA time zone. Try a name like "Asia/Karachi", "America/New_York" or "UTC".`,
            },
          ],
        };
      }

      const result = { timezone: zone, localTime, iso: now.toISOString() };
      return {
        content: [{ type: "text", text: `It is ${localTime} (${zone}).` }],
        structuredContent: result,
      };
    },
  );

  return server;
}
