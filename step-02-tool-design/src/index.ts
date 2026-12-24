import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Created once, when the Worker starts. The handler holds no request data:
// it only knows to answer at /mcp and to call createServer for each request.
//
// responseMode "json": each answer comes back as one plain JSON body instead
// of a server-sent-event stream. Our tools answer instantly and never stream
// progress, so JSON is simpler, and some clients wait forever on a stream.
const mcpHandler = createMcpHandler(createServer, {
  route: "/mcp",
  responseMode: "json",
});

// The Worker itself. Cloudflare calls fetch for every incoming HTTP request.
// We wrap the handler in an object, because Wrangler treats a bare function
// as the default export differently.
export default {
  fetch(request, env, ctx) {
    return mcpHandler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
