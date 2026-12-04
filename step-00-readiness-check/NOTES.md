# Step 00: Readiness check notes

Date: 2026-12-04

## Tool versions

| Tool | Version |
| --- | --- |
| Node.js | v24.23.0 (updated from 24.11.0 with nvm) |
| npm | 11.6.1 |
| Git | 2.54.0 (Apple Git-157) |
| Wrangler | 4.171.0 |

## Results

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Yes, once this file is committed, tagged `step-00-done` and pushed | |
| 2. The terminal | Yes | |
| 3. Reading TypeScript | Not yet: retry with a new function | 13.6, 14.4, 14.5 (to do) |
| 4. HTTP, JSON and APIs | Yes | |
| 5. SQL basics | Not yet: got WHERE right, missed that GROUP BY gives one row per group | 19.2, 19.3 (to do) |
| 6. Keeping secrets safe | Not yet: rotate a leaked key first, then clean up | Field guide F0, 17.8 (to do) |
| 7. Working with Claude in a Claude project | Yes | |

## Reflection

- What I learned: How to check my tools from the terminal and update Node with nvm, that `export` only lasts for one terminal window, and how to read an HTTP response (status, headers, JSON body).
- What was hard, and how I got past it: Tracing the TypeScript function. I guessed it returned `raw`, but `safeParse` fails on 2.5 and the function stops at the first `return`. GROUP BY also caught me out: it gives one row per group. Going through each line in order helped.
- What I will learn next on my own: Read 14.4, 14.5 and 13.6 (schemas and functions), 19.2 and 19.3 (SQL), and F0 and 17.8 (secrets), then retry checks 3, 5 and 6 before Step 01.
