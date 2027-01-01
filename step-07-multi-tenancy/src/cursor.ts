import type { Caller } from "./tenant";

// The handle that list_orders gives out for its next page (book lesson 18.12,
// rule 4). It holds the position, and a seal made from the position, the
// company AND the person. A handle copied from another company, or from a
// colleague, has the wrong seal and is refused.
//
// Row-level security already stops a copied handle from showing another
// company's rows. The seal makes sure it does nothing at all.
export type Position = { date: string; id: string };

export async function sealCursor(secret: string, caller: Caller, position: Position): Promise<string> {
  const text = JSON.stringify({ v: 2, ...position });
  return `${toText(new TextEncoder().encode(text))}.${toText(new Uint8Array(await crypto.subtle.sign("HMAC", await key(secret), sealed(caller, text))))}`;
}

// The position, or null for a handle that isn't this person's own.
export async function openCursor(secret: string, caller: Caller, cursor: string): Promise<Position | null> {
  try {
    const [body = "", seal = ""] = cursor.split(".");
    const text = new TextDecoder().decode(toBytes(body));
    // verify() compares in constant time, so nobody can guess a seal bit by bit.
    if (!(await crypto.subtle.verify("HMAC", await key(secret), toBytes(seal), sealed(caller, text)))) return null;
    const { date, id } = JSON.parse(text) as Position;
    return { date, id };
  } catch {
    return null; // not a handle at all: the same answer
  }
}

const sealed = (caller: Caller, text: string) => new TextEncoder().encode(JSON.stringify(["list_orders", caller.orgId, caller.userId, text]));
const key = (secret: string) =>
  crypto.subtle.importKey("raw", new TextEncoder().encode(`cursor:${secret}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
const toText = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const toBytes = (text: string) => Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
