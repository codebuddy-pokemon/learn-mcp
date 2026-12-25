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

// Every note lives under "note:<id>". The prefix lets list() find only notes.
const PREFIX = "note:";
const keyFor = (id: string) => `${PREFIX}${id}`;

export async function saveNote(kv: KVNamespace, note: Note): Promise<void> {
  const metadata: NoteMetadata = {
    account: note.account,
    kind: note.kind,
    createdAt: note.createdAt,
    preview: note.text.slice(0, 80),
  };
  await kv.put(keyFor(note.id), JSON.stringify(note), { metadata });
}

export async function getNote(kv: KVNamespace, id: string): Promise<Note | null> {
  return kv.get<Note>(keyFor(id), "json");
}

// Returns false when there was no such note, so the tool can say so.
export async function deleteNote(kv: KVNamespace, id: string): Promise<boolean> {
  const existing = await kv.get(keyFor(id));
  if (existing === null) return false;
  await kv.delete(keyFor(id));
  return true;
}

export async function listNotes(
  kv: KVNamespace,
  limit: number,
  cursor?: string,
): Promise<{ notes: NoteSummary[]; nextCursor: string | null }> {
  const page = await kv.list<NoteMetadata>({ prefix: PREFIX, limit, cursor });
  const notes = page.keys
    .filter((k) => k.metadata) // skip any key written without metadata
    .map((k) => ({ id: k.name.slice(PREFIX.length), ...k.metadata! }));
  return { notes, nextCursor: page.list_complete ? null : page.cursor };
}
