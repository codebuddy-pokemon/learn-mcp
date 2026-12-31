import { describe, expect, it } from "vitest";
import { callTool, send } from "./mcp";

// Open a subscriptions/listen stream, as an app does, and return a function
// that waits for the next message on it.
async function listen() {
  const response = await send("subscriptions/listen", { notifications: { resourcesListChanged: true } });
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  async function nextMethod(): Promise<string> {
    for (;;) {
      // Each message ends with a blank line. Lines starting with ":" only keep the stream alive.
      const end = buffer.indexOf("\n\n");
      if (end === -1) {
        const { value, done } = await reader.read();
        if (done) throw new Error("The stream closed before the next message.");
        buffer += value;
        continue;
      }
      const message = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const data = message.split("\n").find((line) => line.startsWith("data: "));
      if (data) return JSON.parse(data.slice("data: ".length)).method;
    }
  }
  return { nextMethod, close: () => reader.cancel() };
}

describe("list-changed notification", () => {
  it("tells a listening app when a note is created and deleted, but not when a delete fails", async () => {
    const stream = await listen();
    expect(await stream.nextMethod()).toBe("notifications/subscriptions/acknowledged");

    const created = await callTool("create_note", { account: "Karachi Foods", kind: "call", text: "Hello" });
    expect(await stream.nextMethod()).toBe("notifications/resources/list_changed");

    const { id } = created.structuredContent.note;
    await callTool("delete_note", { id });
    expect(await stream.nextMethod()).toBe("notifications/resources/list_changed");

    // Deleting it again changes nothing, so no message may arrive.
    const again = await callTool("delete_note", { id });
    expect(again.isError).toBe(true);
    const quiet = new Promise<string>((resolve) => setTimeout(() => resolve("nothing arrived"), 300));
    expect(await Promise.race([stream.nextMethod(), quiet])).toBe("nothing arrived");

    await stream.close();
  });
});
