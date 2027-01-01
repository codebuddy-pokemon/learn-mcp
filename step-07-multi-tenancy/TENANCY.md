# Tenancy: how this server keeps companies apart

A **tenant** is one customer company. This server serves many of them from one deployment.

## The decision

| Kind of customer | Data | Why |
| --- | --- | --- |
| Most companies (small shops) | **Shared tables** with row-level security (RLS) | Lowest cost, one database to look after, and the database itself refuses another company's rows |
| An enterprise company | **Its own Neon project**, behind the same server and the same tools | Its contract asks for its own database: stronger isolation, its own speed, backups and region |

In my words: for one big retailer, I would give it a dedicated database if it needs stronger isolation, performance, or compliance. The smaller shops can share one database, with RLS keeping each shop's data separate. That gives lower cost without losing tenant isolation.

A company moves to its own database only for a reason we can write down, such as a contract, a legal rule about where data is kept, or so much traffic that it slows the others.

## The three models compared

| | Shared tables + RLS (pool) | A schema per company (bridge) | A database per company (silo) |
| --- | --- | --- | --- |
| **Isolation** | One policy on every table. Firm if RLS is forced and the login role can't skip it | Depends on pointing each connection at the right schema | Strongest: nothing is shared |
| **Cost of one more company** | A few rows | A set of tables | A database with its own compute (Neon scales it to zero when idle) |
| **Migrations** | Run once | Run once per company | Run once per company. A forgotten one breaks that customer |
| **Noisy neighbours** | One company's heavy report can slow the others | The same: one shared compute | None: each has its own compute |
| **Backups and restore** | Restoring one company means picking its rows out of a copy | Restore one schema from a copy | Restore one company alone, to any moment |
| **Compliance** | One region for everyone, and careful answers to auditors | The same | Own region, own contract, easy to export or delete |

**Schema per company was rejected.** It costs nearly as much work as a database per company (every migration runs many times), and still shares the compute. Neon's own guide doesn't recommend it for most SaaS products.

**Neon recommends a project per customer where possible.** We don't do that for every shop. This server needs one Hyperdrive config, one binding and one more migration target for each database, which is a lot of care for a shop with a few hundred orders. If Stockroom grows to many enterprise customers, adding those by hand is the first thing to automate.

Sources: [Neon: multitenancy](https://neon.com/docs/guides/multitenancy), book lessons [18.9](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/what-a-tenant-is/) and [19.7](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/three-ways-to-keep-data-apart/).

## One request, start to finish

```text
token  ->  resolveTenant (src/tenant.ts)       once per request
             company + person   from the verified token only
             role               from the member table, now
             tier + database    from the tenants table, now (src/router.ts)
       ->  tools get "your sales database"     never a tier, never a connection
             shared tier      HYPERDRIVE               -> Neon branch step-07
             enterprise tier  HYPERDRIVE_DEDICATED_1   -> Neon project stockroom-enterprise
       ->  one transaction, with the company set for that transaction, RLS on in both
```

- **Membership** decides which company's data a call may touch. **Role** decides what it may do there.
- Both are read again on every request, so a removal or a demotion counts on the very next call. The token alone would keep working for up to 10 minutes.
- A company with no line in `tenants` is on the shared tier. A line that names a database we don't have **stops** the call. It never falls back to the shared database.
- To work in another company, the person connects the app again and picks it. No tool switches companies.

## Every place that touches company data

| Place | How the company gets there |
| --- | --- |
| The 13 tools | From the tenant context. No tool takes a company ID or user ID, and unknown inputs are dropped |
| Resources and prompts | There are none (the notes of step 3 left in step 5). A test fails if one is added without joining the suite |
| Neon rows | `org_id` in every key, RLS forced, the company set per transaction |
| Workers KV | `tenantKey(ctx, "settings")` gives `org:<company>:settings` |
| Page handles (`list_orders`) | Sealed with the company **and** the person. A copied handle is refused |
| Sign-in database (D1) | Every query on members and invitations names the company from the context |
| Logs | One line per request: company, person, app, tool, database, outcome, time. Never the token, the input or the result |
| Background work (steps 11 to 15) | `tenantObjectName` and `TenantEnvelope`. The envelope has no role on purpose: it is looked up again before each write |

## A company's life

| Step | How | Who |
| --- | --- | --- |
| Create | Signing up creates a company, with that person as its admin | Anyone |
| Own database | `npm run tenant:dedicate -- <company id>`, before it has any data | The operator (Stockroom) |
| Invite | `invite_member` gives a 48-hour link for one email address | The company's admin |
| Remove | `remove_member` ends access at once, and deletes the person's refresh tokens and consent for this company | The company's admin |
| Switch | Connect the app again and pick the other company | Each person |
| Close | `npm run company:close -- <company id>` shows what would go. With `--delete`, it ends sign-in, deletes the rows in every database and counts what is left (0) | The operator |

## Company sign-in (SSO)

Step 4 already links one company's identity provider (Okta, Auth0 or Microsoft) to its organization on the `/company/sso` page, so its staff arrive in that company as **member**. This step keeps it. What is new is what happens around it:

- **Someone in two companies.** The identity provider only proves who they are. After sign-in, they pick one of the companies they are a member of, and the token is for that one. Being staff at one company gives them nothing in the other.
- **Removing someone.** Company sign-in adds staff back the next time they sign in. So `remove_member` tells the admin to close the account at their identity provider too. A test shows this really happens.

## Test results

`npm test` runs everything. The cross-tenant suite is `test/tenancy/`. It uses real Postgres with two databases, and three companies: two on the shared tier, one dedicated. Every attempt below is made in all six directions, or by real accounts through the real sign-in.

| Attempt to cross the line | Result |
| --- | --- |
| Every tool, asked for the other company's names and with its company ID added to the input | Nothing of theirs |
| `get_order` with the other company's real order number | "There is no order", the same words as for a number that exists nowhere |
| A query with no `WHERE` clause at all | Only our own rows |
| The router sends a company to the wrong database | No rows: RLS is on there too |
| Creating an order with their customer or product, or writing a row with their company ID | Refused, and nothing saved |
| Reading a guessed resource URI, or their settings copy in KV | Refused, only our own settings |
| A page handle from another company, or from a colleague | Refused |
| Picking a company you don't belong to, or naming it in a header | Refused, no token |
| A removed person's token, on the next call | 403 at the door |
| A demoted admin calling admin tools with the same token | 403 for each |
| An invitation opened by the wrong person, by an unverified email, twice, or after its sender lost the admin role | Refused |
| **Planted bug:** RLS switched off on purpose | The suite **sees** the other company, so it can really fail |

**Result: 162 tests in 14 files pass**, for the shared tier and the dedicated tier.

### On the live server, 1 January 2027

Two companies, two people: **Karachi Shop** (shared tier, in Claude) and **Mega Mart** (dedicated tier, in ChatGPT).

| What we did | What happened | Screenshot |
| --- | --- | --- |
| Asked each app for the company's own orders | Karachi Shop: 114 orders. Mega Mart: 115, because it had just recorded one | `claude-own-orders.png`, `chatgpt-own-orders.png` |
| Karachi Shop asked for Mega Mart's SO-1115 | "There is no order SO-1115" | `claude.png` |
| Karachi Shop then recorded its own SO-1115 and SO-1116, and Mega Mart asked for both | Its own SO-1115 (another customer, another total), and "There is no order SO-1116". ChatGPT first called this answer "an internal error". Asked again, it quoted our message, and the server log had no error | `chatgpt-same-number.png`, `chatgpt.png` |
| Mega Mart changed its large-order amount to 100,000 | Karachi Shop's stayed 50,000 | |
| One person joined both companies and connected again | They chose the company on the consent page | `claude-company-choice.png` |
| The same person, a member in Mega Mart, tried to change its settings | 403 from the server, nothing changed | `claude-member-refused.png` |
| Mega Mart's admin removed them, and Claude asked again a minute later | Refused, and Claude had to sign in again | `claude-removed.png` |

Where the rows really are (`npm run tenant:where` for Mega Mart, right after loading its sales):

| Database | Rows of Mega Mart |
| --- | --- |
| Shared (`HYPERDRIVE`) | 1: its line in `tenants`, which the router reads. No sales |
| Its own (`HYPERDRIVE_DEDICATED_1`) | 114 orders, 253 order lines, 14 products, 12 customers, 5 categories, 246 rows of the original sheet |

**A bug the tests missed.** The invitation page refused to sign anyone in. It sent its own address (`?id=...`) as if it were an app's signed request, and the sign-in server rightly refused that. The tests called the sign-in server directly, so they never used the page's own code. Opening the page live showed it. It is fixed, checked in a real browser, and has a test now.

## Known limits

- **Invitations need a verified email, and this server sends no email.** Anyone can type any address when they create an account. So the operator checks that the person really owns the address, for example by phone, and runs `npm run user:verify -- <email>`. A product would send a confirmation email here.
- **A company's SSO email domain isn't proven.** An admin can type any domain. It gives no access to another company's data, but a product should ask for a DNS record first.
- **Settings are copied in KV.** An admin's change can take up to a minute to reach other places in the world, and 5 minutes at worst. They are used for labels, reports and the "large order" mark, never to allow or refuse a write.
- **The `tenants` table is in the shared database.** If that database is down, enterprise companies wait too.
- **Limits per company come in step 11.** Until then, one busy shop can still slow the other shops on the shared tier. An enterprise company is not affected.
