import { afterEach, describe, expect, it, vi } from "vitest";
import { allowedClientHost, fetchClientMetadata } from "../src/client-metadata";

// Our fetcher for Client ID Metadata Documents. It must never follow a
// redirect (it could lead to a private address), but must let 304 Not
// Modified through, because Better Auth revalidates cached documents.

afterEach(() => vi.restoreAllMocks());

const DOC = "https://chatgpt.com/oauth/client.json";

function fakeFetch(status: number, headers: Record<string, string> = {}) {
  return vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(status === 304 ? null : "{}", { status, headers }));
}

describe("client metadata fetcher", () => {
  it("accepts only https documents on the trusted hosts", () => {
    expect(allowedClientHost(DOC)).toBe(true);
    expect(allowedClientHost("https://claude.ai/oauth/client.json")).toBe(true);
    expect(allowedClientHost("http://chatgpt.com/oauth/client.json")).toBe(false);
    expect(allowedClientHost("https://chatgpt.com:8443/client.json")).toBe(false);
    expect(allowedClientHost("https://evil.example/client.json")).toBe(false);
    expect(allowedClientHost("https://chatgpt.com.evil.example/client.json")).toBe(false);
    expect(allowedClientHost("https://user:pass@chatgpt.com/client.json")).toBe(false);
    expect(allowedClientHost("not a url")).toBe(false);
  });

  it("never fetches from a host off the list", async () => {
    const spy = fakeFetch(200);
    const response = await fetchClientMetadata("https://169.254.169.254/latest/meta-data");
    expect(response.status).toBe(403);
    expect(spy).not.toHaveBeenCalled();
  });

  for (const status of [301, 302, 303, 307, 308]) {
    it(`hands a ${status} redirect back unfollowed, so Better Auth refuses it`, async () => {
      const spy = fakeFetch(status, { location: "http://10.0.0.1/secret" });
      const response = await fetchClientMetadata(DOC, { redirect: "error" });
      expect(response.status).toBe(status);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][1]?.redirect).toBe("manual");
    });
  }

  it("lets 304 Not Modified through for a cached document", async () => {
    fakeFetch(304);
    const response = await fetchClientMetadata(DOC, { headers: { "if-none-match": '"abc"' } });
    expect(response.status).toBe(304);
  });
});
