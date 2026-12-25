# Step 03 notes: Resources and prompts

Live server: https://learn-mcp-step-03.codebuddy-mcp.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 3.5 · at home 0 · total 3.5

## What I built and how to run it

The step 02 notes server, now offering the same notes in all three MCP ways: four tools, one resource per note (`note://{id}`) and one prompt (`summarize_notes`). It also tells listening apps when the list of notes changes.

```bash
npm install
npm run typecheck
npm test            # 12 tests in the Workers runtime
npm run dev         # local server at http://localhost:5173/mcp
npm run deploy
```

| File | What it does |
| --- | --- |
| `cloudflare.config.ts` | The Worker's name, date and KV storage (replaces `wrangler.jsonc`) |
| `src/index.ts` | The Worker's front door; connects the tools to the list-changed message |
| `src/server.ts` | The four tools, plus one line each to add the resources and the prompt |
| `src/resources.ts` | The `note://{id}` template, `resources/list` in pages and `resources/read` |
| `src/prompts.ts` | The `summarize_notes` message |
| `src/notes-store.ts` | The only file that talks to KV |

## Tool, resource or prompt?

| Feature | Type | Who decides | Why |
| --- | --- | --- | --- |
| `list_notes` | Tool | The model | It looks for notes in the middle of an answer |
| `get_note` | Tool | The model | Same data as the resource, kept because not every app shows resources |
| `create_note` | Tool | The model | It changes data |
| `delete_note` | Tool | The model | It changes data, and `destructiveHint` lets the app ask first |
| `note://{id}` | Resource | The app or the user | Reference information a rep attaches to a chat; reading it changes nothing |
| `summarize_notes` | Prompt | The user | Predefined instructions a manager picks from a menu |

What should move: nothing. Two suggestions for later: `summarize_notes` is a better fit for a skill (step 10), and finding notes by a word, such as "Karachi", should be a new search tool, because the model must supply the word.

## My decisions

- **Reading never changes data.** An app can open a resource at any time, more than once, so marking a note as read would need a tool.
- **Our own paged list.** SDK 2.4.0's built-in resource list drops `nextCursor`, so an app could not see past the first page. The server answers `resources/list` itself, 50 notes a page, and a test reads 60 notes across pages.
- **`tag` means note kind.** Notes have a kind (call, meeting, follow_up, general) and no tags, so the prompt filters by kind instead of adding a field.
- **List-changed is a hint.** The message reaches only apps with an open `subscriptions/listen` stream on the same copy of the Worker. That is enough here, because an app can ask for the list again at any time. It is sent only after a note is really saved or deleted.

## Why MCP prompts are rarely used today

| | MCP prompt | Skill over MCP (step 10) |
| --- | --- | --- |
| Who picks it | The user, from a menu | The model, when the task needs it |
| When it loads | When the user runs it | When the model reads it for a matching task |
| Across apps | Depends on each app having a prompt menu | Doesn't depend on the user finding a menu |

## Testing

Tested on 2026-12-25 against the live server.

| Client | Tools | Resource | Prompt |
| --- | --- | --- | --- |
| MCP Inspector | Works: `create_note` saved the test note | Works: the note opens at its `note://` address | Works: returns the message with the tag and dates filled in |
| Claude (desktop app) | Works: a typed request was answered from the notes | Not shown in the **+** menu or on the connector's page | Not shown in the **+** menu or on the connector's page |
| ChatGPT | Works: a typed request was answered from the notes | Not shown in the **+** menu, or after typing `/` or `@` | Not shown in the **+** menu, or after typing `/` or `@` |

- The connector's page in Claude lists only the four tools, grouped as read-only and write/delete, which matches their annotations.
- ChatGPT's **+** menu lists the server itself (`codebudyy-mcp MCP3`), but not its notes or its prompt. The fallback is the tools, which work there.
- A typed "Summarize this week's notes" uses the tools, not the prompt. ChatGPT summarized the calendar week (21 to 27 December), while the prompt asks for the last 7 days.
- This is why the tools stay beside the resource and the prompt: the same notes are reachable in every client.

Screenshots: `claude.png` and `chatgpt.png` (typed requests), `claude-connector.png` (what Claude lists), `chatgpt-menu.png` (what ChatGPT's **+** menu lists), `inspector-resource.png` and `inspector-prompt.png` (the note opened as a resource and the prompt run).

## Quiz (3/3)

1. **Delete `get_note` because the resource returns the same text?** No, keep both. The model can call `get_note` whenever it needs a note, while the app or the user selects the resource. Also, not every MCP client supports resources.
2. **What does the server send back for `summarize_notes`?** Only the predefined instructions with the tag filled in. The AI model follows them, retrieves the notes and writes the summary, not the server.
3. **Does the list-changed message contain the new note?** No, it only says the list has changed. The client then calls `resources/list`, and `resources/read` if it needs one note.

## Practice

Practice: 1 D, 2 A, 3 B, 4 C, 5 D, 6 A, 7 B, 8 C, 9 D, 10 B, 11 C, 12 B, 13 A, 14 D, 15 A

Score: 15/15, answered one at a time with a short background and a hint before each question.

## Reflection

- **What I learned:** The difference between tools, resources and prompts, who selects each of them, and how the MCP client communicates with the MCP server. I also understood how notifications inform the client when a resource list changes.
- **What was hard, and how I got past it:** At first I was quite confused between tools, resources and prompts. Practical examples, diagrams and practice questions helped me understand when and why we use each of them.
- **What I will learn next on my own:** I want to practise more scenarios around tools and prompts, because I want to build my concepts strong. I also want to understand how skills work over MCP.
