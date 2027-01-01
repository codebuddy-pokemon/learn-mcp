// Fetching Client ID Metadata Documents (CIMD).
//
// When Claude or ChatGPT connects, its client_id is a web address, such as
// https://chatgpt.com/oauth/client.json. The sign-in server fetches that
// document to learn the app's name and where to send the user back.
//
// Fetching an address a stranger chose is risky: it could point inside a
// private network the Worker can reach but the attacker can't (SSRF, book
// lesson 18.5). Better Auth asks the runtime to check the real network address
// and connect to that same address, which a Worker cannot do. So we do what a
// Worker can, and add a short list of trusted hosts. A list is stricter than
// the full check, not the same thing.

// The hosts whose documents we accept. To trust a new app, add its host here
// in a reviewed change.
export const CLIENT_METADATA_HOSTS = ["claude.ai", "claude.com", "chatgpt.com"] as const;

const TIMEOUT_MS = 5_000;

// True if a client_id URL is https, on a trusted host and on the standard port.
export function allowedClientHost(clientIdUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(clientIdUrl);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    (CLIENT_METADATA_HOSTS as readonly string[]).includes(url.hostname)
  );
}

// The transport Better Auth's cimd() plugin calls for each document.
export async function fetchClientMetadata(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  if (!allowedClientHost(url.href)) {
    return new Response("Client metadata host not allowed", { status: 403 });
  }

  // A time limit, joined with any abort signal Better Auth passes.
  const signals = [AbortSignal.timeout(TIMEOUT_MS), init?.signal].filter((s): s is AbortSignal => !!s);

  return fetch(url, {
    method: init?.method ?? "GET",
    headers: init?.headers,
    signal: AbortSignal.any(signals),
    // Never follow a redirect: it could lead to a private address. Better
    // Auth asks for redirect: "error", which a Worker's fetch rejects, so we
    // use "manual". A 301, 302, 303, 307 or 308 then comes back as it is, and
    // Better Auth refuses it. A 304 Not Modified is not a redirect: Better
    // Auth gets it when it revalidates a cached document (If-None-Match).
    redirect: "manual",
  });
}
