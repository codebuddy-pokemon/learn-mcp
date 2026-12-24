# Bad tool vs good tools

`src/bad-tool.ts` holds one deliberately bad tool, `handle`. It is not registered on the server. The good versions are the four notes tools in `src/server.ts`.

| | Bad: `handle` | Good: `list_notes`, `get_note`, `create_note`, `delete_note` |
| --- | --- | --- |
| Name | `handle` says nothing and shares no words with "note", "log" or "remember", so a client that searches tools by the user's words may never find it | Each name is a verb plus "note", the word users say |
| Description | None, so the model guesses | Says what the tool does, when to use it, and which tool to call first (for example, `list_notes` before `get_note` when the ID is unknown) |
| Granularity | One tool with an `action` string does four jobs | Four tools, one job each, each with its own schema and annotations |
| Input schema | Any string, any length, nothing required; a typo like `"remove"` silently does nothing | Required fields, length limits, a `kind` enum and a UUID check, so a bad call fails early with a clear message |
| Output | Plain `"ok"` or `"ERR_404"` text | Structured content matching an output schema, plus a short text summary |
| Annotations | None: the host can't tell it may delete data | `readOnlyHint` on the reads, `destructiveHint` on `delete_note`, so the host can ask before deleting |
| Errors | `"ERR_404"` looks like a server failure | `isError` with what went wrong and what to do next ("call list_notes to see the IDs") |
| Untrusted text | Returns the raw note | Labels the note text as data written by a person, not instructions (book 17.7) |

## Why the good version is called correctly more often

The model never reads our code. It picks a tool, and fills in its arguments, only from the name, the description and the schema (book 17.2). The bad tool gives it nothing to go on, so it either skips the tool or guesses an `action` value. The good tools spell out when to use each one, and the schema refuses anything outside the allowed shape, so a wrong call becomes a clear error the model can fix on its next try (book 17.3).
