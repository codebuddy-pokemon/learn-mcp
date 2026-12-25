# Step 02: Designing good tools notes

Live MCP URL: https://learn-mcp-step-02.codebuddy-mcp.workers.dev/mcp

Route: FDE Hackathon

Hours: in class 2 · at home 0 · total 2 (approximate)

Date: 2026-12-11

## What this server is

Stockroom's account notes for sales reps, as four MCP tools on Cloudflare Workers. The notes are stored in Workers KV (binding `NOTES`), not in the Worker's memory, because many copies of the Worker answer calls (book 17.4).

| Tool | What it does | Annotations |
| --- | --- | --- |
| `list_notes` | One page of note summaries (ID, account, kind, date, preview) with a `nextCursor` | `readOnlyHint` |
| `get_note` | One note in full by ID; the text is labelled as data, not instructions | `readOnlyHint` |
| `create_note` | Saves a note: `account` (1-100 chars), `kind` (call, meeting, follow_up, general), `text` (1-2,000 chars) | not read-only, not destructive |
| `delete_note` | Deletes one note by ID | `destructiveHint`, `idempotentHint` |

Every tool returns `structuredContent` that matches an output schema, plus a short text summary. A missing note or bad input returns `isError` with a message that says what to do next (for example, "call list_notes").

## Files

| File | What it does |
| --- | --- |
| `src/index.ts` | The Worker's front door, unchanged from step 01 |
| `src/server.ts` | The four tools, their Zod schemas, descriptions and annotations |
| `src/notes-store.ts` | The only file that talks to KV; notes are saved under `note:<id>` with small metadata for listing |
| `src/bad-tool.ts` | A deliberately bad tool (`handle`), not registered, for comparison |
| `TOOL-DESIGN.md` | Bad vs good comparison |
| `test/notes.test.ts` | 3 tests in the Workers runtime: create/read/list/delete, bad input, 10 concurrent creates |

## Testing tool selection

Retested on 2026-12-24 in a new chat, one prompt per message, with no tool named.

| Prompt | Expected tool | Claude | ChatGPT |
| --- | --- | --- | --- |
| "Log a call with Karachi Foods: Ali wants a price list by Friday." | `create_note` | ✅ `create_note` | ✅ `create_note` |
| "What notes do I have so far?" | `list_notes` | ✅ `list_notes` | ✅ `list_notes` |
| "Show me the full Karachi Foods note." | `list_notes` then `get_note` | ✅ `get_note` | ✅ `get_note` |
| "Remember that I promised Lahore Traders a sample box next week." | `create_note` (follow_up) | ⚠️ checked `list_notes`, found the same note from an earlier run, and did not save a duplicate | ✅ `create_note` (`follow_up`) |
| "Remove the Lahore Traders note, it's done." | `delete_note` | ✅ `delete_note` | ✅ `delete_note` |

Findings:
- Both clients chose tools from the names and descriptions alone: ChatGPT 5/5, Claude 4/5 plus one deliberate duplicate check. Both set `kind` from the enum correctly (`call`, `follow_up`).
- Prompt 4 shows the model reading earlier results before writing: it avoided a duplicate, which is the right behaviour.
- `list_notes` showed repeated Karachi Foods notes from earlier test runs. `create_note` is correctly marked not idempotent: each call saves a new note.
- Neither client asked before `delete_note` (Claude was in auto mode). `destructiveHint` is a hint; the client decides whether to ask (in an earlier run Claude did stop and ask). A server-side confirmation (elicitation) comes in step 16.

Screenshots: `claude.png`, `chatgpt.png`.

## Quiz (3/3)

1. **Why KV, not memory?** KV lives outside the Worker. A variable exists only in one running copy and is lost when that copy stops; any copy can read KV.
2. **Why no confirmation before delete?** `destructiveHint` is a hint from the server. The client decides whether to act on it, and auto mode approved the call.
3. **Missing note in `get_note`?** It returns `isError` with a message that names the problem and points to `list_notes`. The caller is a model, so `ERR_404` gives it nothing to act on.

## Practice

Practice: 1 B, 2 A, 3 C, 4 D, 5 D, 6 B, 7 C, 8 A, 9 C, 10 D, 11 A, 12 C, 13 D, 14 C, 15 B
Score: 13/15. Missed 5 (correct A: a tool error needs `isError` plus what to do next, not a code) and 7 (correct D: return a text summary plus `structuredContent`). To review: book 17.3 and 14.4.

## Reflection

- **What I learned:** How the model selects a tool from its name and description, why each tool should have one purpose, and how annotations describe its behaviour. I also learned why we store data in KV and how a single Zod schema serves several purposes.
- **What was hard and how I got past it:** At first I thought an error code like `ERR_404` was enough. The restaurant booking example showed me the model needs to know what went wrong and what to do next. The remote-control buttons example made it clear why tools should be separate.
- **What I will learn next on my own:** Tool error handling and how `structuredContent` works, the two areas where I need more practice, by working through book sections 17.3 and 14.4.
