import { createMcpHandler, type StatelessMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Created once, when the Worker starts. The handler holds no request data:
// it only knows to answer at /mcp and to call createServer for each request.
//
// responseMode "json": each answer comes back as one plain JSON body instead
// of a server-sent-event stream. Our tools answer instantly and never stream
// progress, so JSON is simpler, and some clients wait forever on a stream.
// (subscriptions/listen is the exception: the SDK always streams that one.)
//
// createServer gets one function: how to say "the list of notes has changed".
// It publishes to every app holding a subscriptions/listen stream open on THIS
// handler. Cloudflare runs many copies of the Worker, each with its own handler,
// so an app connected to another copy won't hear it. That is fine here: the
// message is only a hint to refresh, and an app can call resources/list anytime.
const mcpHandler: StatelessMcpHandler = createMcpHandler(
  () => createServer(() => mcpHandler.notify.resourcesChanged()),
  { route: "/mcp", responseMode: "json" },
);

// The Worker itself. Cloudflare calls fetch for every incoming HTTP request.
// We wrap the handler in an object, because the Workers runtime expects an object
// with a fetch method as the default export.
export default {
  fetch(request, env, ctx) {
    return mcpHandler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
