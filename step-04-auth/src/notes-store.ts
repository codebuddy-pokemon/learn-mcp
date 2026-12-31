// The notes store: the only file that talks to Workers KV. Tools call these
// functions instead of using KV directly, so the storage details (key names,
// metadata) live in one place.
//
// Why KV and not a variable in memory? Cloudflare runs many copies of this
// Worker around the world and starts or stops them at any time. A note kept
// in one copy's memory would be missing when another copy answers the next
// call (book lesson 17.4). KV is shared by every copy.

// The one list of note kinds. The tools and the prompt both use it.
export const NOTE_KINDS = ["call", "meeting", "follow_up", "general"] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

export type Note = {
  id: string;
  account: string;
  kind: NoteKind;
  text: string;
  createdAt: string;
};

export type NoteSummary = Omit<Note, "text"> & { preview: string };

// Small facts stored beside each key. KV's list() returns them without a
// second read, so list_notes costs one KV call instead of one per note.
type NoteMetadata = Omit<NoteSummary, "id">;

// Every note lives under its owner's prefix, then "note:<id>":
//   org:<orgId>:user:<userId>:note:<noteId>
// `owner` is that prefix, built by userKeyPrefix() in src/identity.ts from the
// verified token, never from tool input. Every function below takes it, so no
// read, list or delete can happen without naming whose notes it touches, and
// list() only ever sees keys under that one owner.
export type Owner = { prefix: string };

const notesPrefix = (owner: Owner) => `${owner.prefix}note:`;
const keyFor = (owner: Owner, id: string) => `${notesPrefix(owner)}${id}`;

export async function saveNote(kv: KVNamespace, owner: Owner, note: Note): Promise<void> {
  const metadata: NoteMetadata = {
    account: note.account,
    kind: note.kind,
    createdAt: note.createdAt,
    preview: note.text.slice(0, 80),
  };
  await kv.put(keyFor(owner, note.id), JSON.stringify(note), { metadata });
}

export async function getNote(kv: KVNamespace, owner: Owner, id: string): Promise<Note | null> {
  return kv.get<Note>(keyFor(owner, id), "json");
}

// Returns false when there was no such note, so the tool can say so.
export async function deleteNote(kv: KVNamespace, owner: Owner, id: string): Promise<boolean> {
  const existing = await kv.get(keyFor(owner, id));
  if (existing === null) return false;
  await kv.delete(keyFor(owner, id));
  return true;
}

export async function listNotes(
  kv: KVNamespace,
  owner: Owner,
  limit: number,
  cursor?: string,
): Promise<{ notes: NoteSummary[]; nextCursor: string | null }> {
  const prefix = notesPrefix(owner);
  const page = await kv.list<NoteMetadata>({ prefix, limit, cursor });
  const notes = page.keys
    .filter((k) => k.metadata) // skip any key written without metadata
    .map((k) => ({ id: k.name.slice(prefix.length), ...k.metadata! }));
  return { notes, nextCursor: page.list_complete ? null : page.cursor };
}
