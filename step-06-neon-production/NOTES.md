# Step 06 notes: Neon in Production

Live server: https://learn-mcp-step-06.codebuddy-mcp.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 2.25 · at home 0 · total 2.25

## What I built and how to run it

The step 05 server now pages through orders, summarizes sales and records new orders. It reaches Neon only through Hyperdrive, with a connector role that row-level security can't skip. Every query runs inside one helper, `forTenant`, which sets the company from the sign-in token for one transaction only.

| Tool | What it does |
| --- | --- |
| `list_orders` | One page of orders, newest first, with filters, a cursor for the next page and the totals of all matching orders |
| `get_order` | One order with its lines. A missing order and another company's order get the same "not found" |
| `get_sales_summary` | Totals by month, product or customer |
| `create_order` | Saves an order and its lines in one transaction, at today's catalog prices. Not read-only, not idempotent |
| `describe_schema`, `answer_business_question`, `compare_designs` | Kept from step 05 |
| `list_company_members` | Admin only, kept from step 04 |

```bash
npm install
npm run typecheck
npm test                         # 79 tests, against a real Postgres the test run owns
npm run migrate:local            # D1 sign-in tables on my machine
npm run db:migrate:dev           # Neon step-06-dev branch, as the owner (.env.step-06-dev)
npm run db:role:dev              # gives stockroom_app a password, writes LOCAL_DATABASE_URL
npm run dev                      # local server, Hyperdrive's local connection string
npm run migrate:remote           # D1 sign-in tables online
npm run db:migrate               # Neon step-06 branch (.env.step-06)
npm run db:role                  # writes hyperdrive.json for `cf hyperdrive create`, then delete it
npm run deploy
npm run db:seed -- <company id>  # copies the sample sales into my own company
```

All four secret files (`.dev.vars`, `.dev.vars.live`, `.env.step-06-dev`, `.env.step-06`) are git-ignored and described in `.dev.vars.example`. The Worker has no `DATABASE_URL`: its only way to the database is the `HYPERDRIVE` binding (query caching off).

| File | What it does |
| --- | --- |
| `db/migrations/0005_row_level_security.sql` | Forces row-level security on all nine business tables, creates `stockroom_app` with `NOBYPASSRLS`, gives it only `SELECT` and `INSERT` on orders and order lines, and takes `TRUNCATE` away from the owner |
| `src/db.ts` | `forTenant`: opens the transaction, sets `app.tenant_id` with `set_config(..., true)`, runs the tool's queries |
| `src/orders.ts` | The queries for paging, one order and new orders |
| `scripts/connector-role.ts` | Sets the connector role's password and builds its connection string |
| `test/data-matrix.test.ts` | Every table and tool, as each company, through the connector role |
| `test/query-check.test.ts` | Every tool query, as a role that skips row-level security |
| `test/roles.test.ts` | The rights of each role, forced RLS, no unsafe functions or views |

## Which check catches which planted bug

| Planted bug | Data matrix | Query check |
| --- | --- | --- |
| A policy whose `WITH CHECK` is `true` | Caught: a write for another company got in | Not its job |
| A query outside `forTenant` | Caught: no company was set, so Karachi saw none of its own orders | Not its job |
| A tool query with no `org_id` in its `WHERE` | Missed: row-level security still hid the other company's rows | Caught: it runs without the guard and saw them |

Each bug is planted inside its own test and undone afterwards, so the tests keep proving it. Both checks are needed: the matrix proves the guard works, and the query check proves the code doesn't lean on the guard alone.

## My decisions

- **No company filter.** Without `WHERE org_id`, the query shows our orders and the other shop's orders too.
- **The company comes from the token.** The company comes from the sign-in token, because it keeps the tenants separate, and we know which company the request is coming from. A company typed in the chat can be faked.
- **Not a role made in the Neon console.** If we create the role with the button in the Neon console, Neon adds it to `neon_superuser`, which includes `BYPASSRLS`. That is a security weakness: the guard would let it pass, so people from one company could see another company's data.
- **A write that fails halfway.** Nothing will be saved in the database, because the commit hasn't happened, so the transaction is rolled back.
- **A bug that writes another company's row.** Row-level security does the job, because it checks the company ID from the token and won't let the new entry in. To check that the guard works, the data matrix test proves it for every company and every table.

## Testing

Tested on 2026-12-31 against the live server. Before the new orders, the data had 114 orders and PKR 1,702,055, counted separately from the database.

| Prompt | Claude | ChatGPT |
| --- | --- | --- |
| Show me our latest orders | Correct: 20 of 114, PKR 1,702,055 | Correct: 10 of 115 (it chose a smaller page) |
| Show me the next page | Correct: SO-1094 to SO-1075, no order twice | Correct: SO-1105 to SO-1096 |
| How did our sales go each month this year? | Correct: the months add up to 114 and PKR 1,702,055 | Correct: 115 orders, average PKR 14,860 |
| Record a new order for Clifton Mart: 2 Basmati Rice 5kg and 1 Cooking Oil 5L | Correct: SO-1115, PKR 6,805 | Correct: SO-1116, PKR 6,805 |
| Show me that new order | Correct: read back the same | Not tested |

Screenshots: `claude.png`, `claude-order.png`, `chatgpt.png`, `chatgpt-order.png`.

One thing I noticed: I sent the same order sentence in both apps, and Clifton Mart got two orders. That is why `create_order` is not idempotent. Step 16 adds a confirmation before a write.

## Practice

Practice: 1 C, 2 D, 3 D, 4 A, 5 D, 6 C, 7 D, 8 C, 9 B, 10 B, 11 A, 12 D, 13 A, 14 B, 15 C

14 of 15, answered before seeing the key, with a short hint for each question. I missed 2 (right: C).

## Reflection

- What I learned: I learned about row-level security (RLS). It helps make sure the entries are correct and the database stays secure.
- What was hard, and how I got past it: Understanding how RLS works was hard for me. I got past it by asking Claude for examples, like the guard at the door and the taxi sign. When I got confused, I asked Claude to explain in Urdu, my native language.
- What I will learn next on my own: Next, I want to use RLS in a real-world example and build some small examples outside this MCP server. Then I can understand how the mechanism works, and how it keeps the database secure and the data correct (integrity).
