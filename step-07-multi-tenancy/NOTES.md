# Step 07 notes: Multi-Tenancy

Live server: https://learn-mcp-step-07.codebuddy-mcp.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 2.5 · at home 0 · total 2.5

## What I built and how to run it

One server now serves many companies. Small companies share tables behind row-level security, and an enterprise company has its own Neon project behind the same tools. The company, the person, the role and the database are worked out once per request, in one place. The full design and the test results are in [TENANCY.md](TENANCY.md).

| Tool | What it does |
| --- | --- |
| `list_my_companies` | The companies this person belongs to, their role in each, and which one is connected |
| `get_company_settings`, `update_company_settings` | Currency, financial year and large-order amount. Only admins may change them |
| `list_company_members`, `invite_member`, `remove_member` | Admins manage the people of their own company |
| `list_orders`, `get_order`, `get_sales_summary`, `create_order` | From step 06, now with each company's settings. A page cursor is sealed for one company and one person |
| `describe_schema`, `answer_business_question`, `compare_designs` | Kept from step 05 |

```bash
npm install
npm run typecheck
npm test                                 # 162 tests, with two real Postgres databases
npm run migrate:remote                   # D1 sign-in tables online
npm run db:migrate                       # every tenant database, shared and dedicated
npm run db:role                          # connector role of the shared database
npm run db:role:dedicated                # connector role of the enterprise database
npm run deploy
npm run tenant:dedicate -- <company id>  # its own database, before it has any data
npm run db:seed -- <company id>          # sample sales, in the database the router picks
npm run tenant:where -- <company id>     # where its rows really are
npm run user:verify -- <email>           # before someone can accept an invitation
npm run company:close -- <company id>    # shows what would be deleted
```

The four secret files (`.dev.vars`, `.dev.vars.live`, `.env.step-07`, `.env.step-07-dev`) are git-ignored and described in `.dev.vars.example`.

| File | What it does |
| --- | --- |
| `src/tenant.ts` | The front desk: company and person from the token, role from the members table, and the names of KV keys and background messages |
| `src/router.ts`, `src/databases.ts` | Which database a company uses. They never fall back to the shared one |
| `src/settings.ts` | Each company's settings, with a copy in KV under `org:<company ID>:settings` |
| `src/members.ts`, `src/company-tools.ts` | Invite, list and remove people |
| `db/migrations/0006_tenants_and_settings.sql` | The `tenants` and `company_settings` tables, with row-level security |
| `test/tenancy/` | The cross-tenant suite |

## My decisions

- **Shared or dedicated.** For one big retailer, I would give it a dedicated database if it needs stronger isolation, performance, or compliance. The smaller shops can share one database, with RLS keeping each shop's data separate. That gives lower cost without losing tenant isolation.
- **Checking the members on every request.** The token is like an ID card, and the members table is like a staff list, which is checked on every request. So if a person isn't on the list any more, their request is refused, even though the token is still valid.
- **The company ID in the cache key.** If everyone's settings have the same key, Karachi Shop will use someone else's rule, and it can see Mega Mart's private settings. That's a data leak, and it breaks data integrity. So the key should have the shop's ID in it.
- **Stop when the dedicated database is missing.** Stop and say the database isn't available. They are paying for their own database, not the shared one. Also, the reports could go wrong and show wrong orders.
- **No role in a background message.** The role can change while the job is running, so we don't write it on the label. Before saving anything, the job checks the members table to get the person's current role. If they are still an admin, the job continues. If not, it stops.

## What I would tell a client

**"Why is my data safe on a server I share with my competitors?"** Only you can see your data. When you sign in, the server takes your company from your sign-in token, not from what anyone types in the chat, so a competitor can't ask for your data. The database is shared, but it has row-level security (RLS). It acts like a guard: every row belongs to one company, and the guard only shows rows from your company, even if our code has a mistake. We tested this live. Mega Mart and Karachi Shop both have an order called SO-1115, but each company only saw its own order, and the two were never mixed.

(Mega Mart has its own database. The automatic tests try the same between two companies in one shared database.)

**"Can I have my own database?"** Yes, we can give you your own database, like Mega Mart. It costs more because our team has to set it up, run every migration on it, back it up and watch it for errors, just for you. A shared database spreads that work and cost across many shops. In return, your data is fully separate and gets its own performance.

## Testing

Tested on 2027-01-01 against the live server. Karachi Shop is on the shared tier and connected in Claude. Mega Mart is on the enterprise tier and connected in ChatGPT.

| Prompt | App and company | Result |
| --- | --- | --- |
| Show our 5 latest orders and how many orders we have in total | Claude, Karachi Shop | Correct: 114 orders, PKR 1,702,055 |
| The same | ChatGPT, Mega Mart | Correct: 115 orders, PKR 1,708,025, with the order it had just recorded |
| Show me order SO-1115 (Mega Mart's) | Claude, Karachi Shop | Refused: "There is no order SO-1115" |
| Show me order SO-1115 and order SO-1116 (Karachi Shop has both too) | ChatGPT, Mega Mart | Its own SO-1115, and no SO-1116 |
| Change our settings: an order above 100,000 counts as large | ChatGPT, Mega Mart | Changed. Karachi Shop's stayed 50,000 |
| Change our settings: an order above 10 counts as large | Claude, a member of Mega Mart | Refused by the server: 403, nothing changed |
| Show our latest order, about a minute after being removed | Claude, the removed member | Refused |

Screenshots: `claude.png` and `chatgpt.png` (the refusals), `claude-own-orders.png`, `chatgpt-own-orders.png`, `chatgpt-same-number.png`, `claude-company-choice.png`, `claude-member-refused.png`, `claude-removed.png`.

**A real bug, found live.** The invitation page said "Something went wrong" and let nobody sign in, while every test passed. The page sent its own address as if it were a signed request from an AI app, and the sign-in server refused it. The tests had skipped the page and called the server directly. It is fixed in `src/pages.ts`, and `test/tenancy/people.test.ts` has a test for it.

## Practice

Practice: 1 C, 2 B, 3 D, 4 C, 5 D, 6 D, 7 D, 8 B, 9 C, 10 B, 11 D, 12 C, 13 B, 14 A, 15 A

15 of 15, answered before seeing the key, with a short background and a hint for each question.

## Reflection

- What I learned: I learned when companies should share a database and when one should have its own. The company comes from the sign-in token, not from the chat, and the members list is checked on every request. The cache key includes the company ID, so settings don't leak. I also learned the idea of failing closed. And during live testing we found a real bug, fixed it and added a test.
- What was hard, and how I got past it: The removal test was hard for me, because I thought RLS was blocking the removed person, but it was the members list. I asked Claude to help me understand, and it gave me the example of an ID card and a staff list. Also, "Something went wrong" appeared when I opened the invitation link. It was a real bug, which we found and fixed. Keeping two companies in two apps, Claude and ChatGPT, was also tricky.
- What I will learn next on my own: I want to use what I learned in a real project of my own. In the coming days, I will try to build an MCP app for me and my family, where each person has their own private space in one shared database, plus a shared space we can all use together. That way I can see for myself how shared databases and separation really work.
