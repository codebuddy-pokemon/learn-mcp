# Step 04 notes: Sign-in with Better Auth and D1

Live server: https://learn-mcp-step-04.codebuddy-mcp.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 5 · at home 0 · total 5
Defence video: https://drive.google.com/file/d/17jYHl6vLCOt_Yx-S2SonTPqHBPMTHESR/view?usp=sharing

## What I built and how to run it

The step 03 notes server, now locked behind sign-in. Claude and ChatGPT get a 401 that points them to my own sign-in server (Better Auth, inside the same Worker, with its data in D1). People sign in with an email and password, or with their company account (SSO), pick a company and allow the app. The app then gets a 10-minute access token made only for my `/mcp` address. Every person gets a personal company where they are admin, and their notes are stored under their company and their user, so nobody can see anyone else's notes.

```bash
npm install
npm run migrate:local    # D1 tables on my machine
npm run typecheck
npm test                 # 41 tests in the Workers runtime
npm run dev              # local server at http://localhost:5173/mcp
npm run migrate:remote   # D1 tables online
npm run deploy           # first deploy: npm run deploy -- --secrets-file <file outside the repo>
```

| File | What it does |
| --- | --- |
| `cloudflare.config.ts` | Worker name, KV for notes, D1 for sign-in data, the sign-in address and the secret |
| `src/auth.ts` | The sign-in server: email and password, companies and roles, OAuth for MCP, CIMD, SSO, rate limit |
| `src/client-metadata.ts` | Fetches an app's CIMD document, only from claude.ai, claude.com and chatgpt.com, never following redirects |
| `src/identity.ts` | The verified user, company and role, and the notes key built from them |
| `src/index.ts` | Routes requests; `/mcp` only with a valid token, and the role looked up on every request |
| `src/pages.ts` | Sign-in, consent (pick a company), company SSO settings, sign-out pages |
| `src/server.ts` | The notes tools, plus the admin-only `list_company_members` |
| `migrations/` | The D1 tables: Better Auth, rate-limit counts, SSO providers |
| `SECURITY-REVIEW.md` | The security review: what was safe, what I fixed, known limits |

## My decisions

- **Email and password, and CIMD first.** CIMD is the way the 2026-07-28 spec prefers, so it comes first, with DCR kept as a fallback for older apps. Both Claude and ChatGPT used CIMD: the consent page showed "App described at claude.ai" and "App described at chatgpt.com".
- **The company comes from the token, never from a tool input.** If we allowed the model to pass the orgId, a user from Karachi Foods might reach the notes of Lahore Traders. So the server takes the company and user from the verified token and builds the KV key from them (`org:<orgId>:user:<userId>:note:<id>`). No matter what the user asks the model, they only reach their own notes. `test/isolation.test.ts` proves it.
- **The role is read on every request.** If we stored the role in the token at sign-in, a user demoted at 10:00 could keep admin access until the token expires at 10:10. So the server reads the current role from the database on every request, and a permission change takes effect immediately. `test/auth.test.ts` promotes, demotes and removes a user on the same token.
- **SSO with Auth0 instead of Okta.** I switched to Auth0 because I wanted to implement and test SSO without getting blocked by Okta's work email requirement. People who sign in through a company's identity provider join that company as member, never admin, and get our own token, not the provider's.
- **Rate limit on sign-in.** Five sign-in tries a minute per address, counted in D1, because Worker memory is temporary and each copy of the Worker would keep its own count. Live check: `401 401 401 401 401 429 429`.

## Testing

Tested on 2026-12-27 against the live server.

| Client | Sign-in | Result |
| --- | --- | --- |
| Claude | CIMD, email and password | Saved and listed notes; as admin, saw the company's members (`claude.png`, `claude-sign-in.png`) |
| ChatGPT | CIMD, email and password | Saw the same note saved from Claude and saved a new one (`chatgpt.png`, `chatgpt-sign-in.png`) |
| Claude | SSO through Auth0, as a test employee | Joined the company as member: the member list was refused and he had no notes (`claude-sso.png`) |

## SSO and Enterprise-Managed Authorization

In SSO, the employee signs in using their company account, but still has to approve access to the MCP app himself. In EMA, the company decides which employees can access the app, so the employee doesn't need to approve it individually.

To accept an ID-JAG, our sign-in server would check it against the identity provider's published keys, issuer, audience and expiry, link the person by issuer and subject, and then issue our own short token. An email address can change or be assigned to another employee later. That's why we use the issuer and subject together to identify the actual user, so a new employee doesn't accidentally get access to the previous employee's account.

Better Auth 1.7.32 has no built-in ID-JAG support (only a hook for custom grants), so I didn't build it.

## Reflection

- What I learned: I learned how sign-in works in MCP using OAuth and access tokens. I also understood why we take the user and company IDs from the verified token and check the user's current role from the database on every request.
- What was hard, and how I got past it: I got stuck when Okta asked for a work email, so I switched to Auth0 to continue testing SSO.
- What I will learn next on my own: I want to understand more about EMA, token renewal and how companies can immediately revoke an employee's access.
