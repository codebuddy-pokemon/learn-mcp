# Step 05 notes: Relational Databases on Neon

Live server: https://learn-mcp-step-05.codebuddy-mcp.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 2.5 · at home 0 · total 2.5

## What I built and how to run it

The step 04 server now answers questions about a company's sales. A year of sales arrived as one flat spreadsheet. Four numbered migrations load it into Neon Postgres and split it into five tables in third normal form. Sign-in data stays in D1, and business data lives in Neon. The notes tools and their KV store are gone.

| Tool | What it does |
| --- | --- |
| `describe_schema` | Lists the tables, columns and keys, so the model can explain the design |
| `answer_business_question` | Answers one of ten named questions, each with a fixed query |
| `compare_designs` | Asks the flat sheet and the new tables the same question and shows where they differ |
| `list_company_members` | Admin only, kept from step 04 |

```bash
npm install
npm run typecheck
npm test                         # 49 tests, against a real Postgres the test run owns
npm run migrate:local            # D1 sign-in tables on my machine
npm run db:migrate:dev           # sales tables on the Neon dev branch (.dev.vars)
npm run db:explore               # shows the three anomalies, then undoes everything
npm run dev                      # local server
npm run migrate:remote           # D1 sign-in tables online
npm run db:migrate               # sales tables on the step-05 branch (.env.step-05)
npm run deploy                   # first deploy: npm run deploy -- --secrets-file .env.step-05
npm run db:seed -- <company id>  # copies the sample sales into my own company
```

Secrets go in `.dev.vars` (dev branch) and `.env.step-05` (live branch), both copied from `.dev.vars.example` and git-ignored. The company ID is the `id` in the `organization` table of the D1 sign-in database, created when I first signed in.

| File | What it does |
| --- | --- |
| `db/migrations/0001` to `0004` | The flat sheet, then 1NF, 2NF and 3NF, one file each |
| `scripts/` | The migration runner, the anomaly demo and the company seed |
| `src/db.ts` | The only file that connects to Neon, always in a read-only transaction |
| `src/questions.ts` | The ten questions and their queries |
| `src/compare.ts`, `src/schema.ts` | The design comparison and the schema description |
| `src/server.ts` | The four tools |
| `test/isolation.test.ts` | Proves one company can't read another's sales |

## The flat sheet and its three anomalies

`staging.flat_sales` has 246 rows, one per order line, with the customer and product facts repeated on every row. `npm run db:explore` shows what goes wrong:

- **Update:** Clifton Mart moved, and only the newer rows say Lahore, so one shop has two cities.
- **Insert:** a new product can't be added until somebody buys it.
- **Delete:** saffron was sold once, in SO-1035. Delete that order and the product disappears too.

## From the flat sheet to 3NF

| Form | Rule | What broke it | Fixed in |
| --- | --- | --- | --- |
| 1NF | One value in one cell | Six rows held several products, such as SO-1049: `Banaspati Ghee 1kg; Basmati Rice 5kg` | `0002`: one row per product |
| 2NF | Every column depends on the whole key (order and line) | The date and customer depend on the order only | `0003`: orders and order lines are separate |
| 3NF | No column depends on another non-key column | The city depends on the customer, and the category on the product | `0004`: `customers`, `products` and `categories` |

**1NF.** Putting two numbers in one box is messy. For example, if a customer has two phone numbers, we store each number on its own line in a separate phone table, with the customer it belongs to.

**2NF.** In the first design, I have to write the date on every line of the order. If I get tired, miss one or type a wrong date, the order can end up wrong. In the second design, I don't have to type the date again and again, because it's written only once for the whole order.

**3NF.** Category depends on the product, because the same product keeps the same category in every order.

```mermaid
erDiagram
    customers ||--o{ orders : places
    orders ||--|{ order_items : contains
    products ||--o{ order_items : "appears in"
    categories ||--o{ products : groups

    customers {
        text org_id PK
        bigint customer_id PK
        text name
        text email "unique in a company"
        text city
    }
    categories {
        text org_id PK
        bigint category_id PK
        text name "unique in a company"
    }
    products {
        text org_id PK
        bigint product_id PK
        bigint category_id FK
        text name "unique in a company"
        numeric current_price "today's price"
    }
    orders {
        text org_id PK
        bigint order_id PK
        text order_no "unique in a company"
        bigint customer_id FK
        date order_date
    }
    order_items {
        text org_id PK
        bigint order_id PK
        int line_no PK
        bigint product_id FK
        int quantity
        numeric unit_price "price paid, a copy on purpose"
    }
```

`org_id` is the company. It is in every primary key and every foreign key, so no row can point at another company's row.

## My decisions

- **Which city to keep.** I will check the order dates and keep the city from the most recent order because it is more likely to be the customer's current city. This way, we keep only one city in the customers table and avoid conflicting data. The trade-off: revenue by city counts a customer's older sales under the new city.
- **`unit_price` is a copy on purpose.** Without it, an old order would show today's price instead of the price they actually paid, and this would make our receipts and records wrong. Basmati Rice went from PKR 1,850 to 1,990 in July.
- **No SQL from the model.** If Claude could send any SQL, it could delete any order or mess up the orders or categories. "Clean up old orders" gives no date range, so it could delete any of them. So the model picks a named question, and the query is ours and read-only.
- **The company comes from sign-in.** Every person signs in with their own account, so the server knows which company's rows to show and doesn't look into other companies' data. If Claude could just type any company name, it could see that company's private data.
- **`dev` before `step-05`.** Dev is our sandbox, where we test the changes first. Once testing goes fine, we run them on `step-05`, our production branch. If a file had a mistake and we went straight to `step-05`, the live app could break or end up with wrong or inaccurate data.

## Testing

Tested on 2026-12-31 against the live server. The sample data has 114 orders, 253 order lines and PKR 1,702,055 of sales, counted separately from the database, and the answers were checked against that count.

| Prompt | Claude | ChatGPT |
| --- | --- | --- |
| Explain how our sales database is designed and how the tables connect | Correct | Correct |
| Who were our best customers last month? | Correct: Al-Madina Store, PKR 81,000 | Same numbers |
| Two more business questions | Correct | Not tested |
| Why did the old spreadsheet show Clifton Mart in two cities? | Correct, used `compare_designs` | Not tested |

Screenshots: `claude.png`, `claude-compare.png`, `chatgpt.png`.

One thing I noticed: the numbers were always exact, but Claude's own wording can be loose. It said sales "nearly doubled" when they grew 68%.

## Practice

Practice: 1 C, 2 C, 3 B, 4 D, 5 A, 6 C, 7 A, 8 A, 9 A, 10 D, 11 B, 12 A, 13 C, 14 B, 15 D

15 of 15, answered before seeing the key, with a short hint for each question.

## Reflection

- What I learned: The most useful things I learned were normalization, keeping each company's data separate, and testing in the sandbox before putting changes into production. Separating the data matters because each record stays with the company it belongs to, so nothing gets mixed up, even when two companies have a client with the same name.
- What was hard, and how I got past it: Normal forms were new to me, so I asked Claude to explain them with examples, like the phone notebook and the shop receipt. With those examples, I was able to understand 1NF, 2NF and 3NF.
- What I will learn next on my own: I want to practice writing SQL, try row-level security in a real scenario, and do exercises on normalizing tables. SQL is the language of databases, and any MCP app or other app I build will need one. Since we're building production-grade apps, normalization and row-level security will help me handle the many scenarios that come up in real life.
