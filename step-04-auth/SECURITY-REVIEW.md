# Step 04 security review

Reviewed on 27 December 2026 against the step's instruction 8: token validation, redirect URIs, secret handling, CORS and the Client ID Metadata Document fetcher. Each line names the test that proves it.

## What was already safe

| Area | Finding | Proof |
| --- | --- | --- |
| Token validation | `/mcp` accepts only a token signed with our key, from our issuer, for our `/mcp` audience, not expired, with the `notes` scope. Anything else gets 401 with a `WWW-Authenticate` pointer to sign in. | `test/auth.test.ts`: fake token, changed signature, token for another server |
| Company and role | The company comes only from the token's `org_id` claim. The role is read from D1 on every request, so a demotion or removal counts on the next call. | `test/auth.test.ts` (promote, demote, remove on one token), `test/isolation.test.ts` |
| Short tokens | Access tokens last 10 minutes; refresh tokens rotate and a reused one is refused. | `src/auth.ts` settings |
| Redirect URIs | Better Auth sends the code back only to a redirect URI listed in the client's metadata, matched exactly. PKCE with S256 is required. The consent page shows the redirect host so the user can spot a stranger. | `test/auth.test.ts` (discovery: S256 only), `src/pages.ts` |
| CIMD fetcher | Only fetches `https` documents from claude.ai, claude.com and chatgpt.com, with a 5 second timeout. Redirects (301, 302, 303, 307, 308) are returned, never followed; 304 Not Modified passes through for revalidation. | `test/client-metadata.test.ts` (8 tests) |
| Secret handling | `BETTER_AUTH_SECRET` is a Cloudflare secret, set from a file outside the repo and deleted after. `.dev.vars` is git-ignored; only `.dev.vars.example` with a placeholder is committed. No secret appears in code or logs. | `.gitignore`, `cloudflare.config.ts` |
| Cross-site sign-in (CSRF) | Better Auth refuses a sign-in form sent from another website with `403 Invalid origin`. | Checked on the live server |
| Consent page | Strict Content Security Policy with a nonce; every value is HTML-escaped; the signed OAuth query is verified before the page is shown. | `src/pages.ts` |

## What I fixed

| Gap | Fix | Proof |
| --- | --- | --- |
| Unlimited password guessing on sign-in | Better Auth rate limit: 5 sign-in or sign-up tries a minute per address (Cloudflare's `cf-connecting-ip`), counted in D1 (`migrations/0002_rate_limit.sql`) because the Worker keeps nothing in memory. | `test/auth.test.ts` (401 x5 then 429); live check from my Mac: `401 401 401 401 401 429 429` |
| A browser client's preflight to `/mcp` got 401, and a browser couldn't read the 401's sign-in pointer | `OPTIONS /mcp` answers 204 before the token check; `/mcp` responses expose `WWW-Authenticate`. CORS allows any origin because `/mcp` trusts only the bearer token, never a cookie. | `test/auth.test.ts` (preflight test) |

## Single sign-on (added after the review)

| Area | Decision | Proof |
| --- | --- | --- |
| Who may link a provider | Only an admin of that company; an outsider gets 400 and a plain member 403. | `test/sso.test.ts` |
| What SSO decides | Only who the person is. They join the linked company as `member`, get no personal company, and our own token (our issuer, our `/mcp` audience) is what reaches `/mcp`. Okta's token is never passed on. | `test/sso.test.ts` |
| Account takeover by email | An SSO sign-in never joins an existing account with the same email (implicit linking off, provider's "email verified" not trusted). | `test/sso.test.ts` (`account not linked`) |
| Where the server fetches from | Discovery, keys and tokens only from Okta and Microsoft Entra ID hosts, and those hosts are trusted only on the SSO routes. | `src/auth.ts` (`SSO_PROVIDER_ORIGINS`) |
| The provider's client secret | Typed by the admin into our own `/company/sso` page, never a chat. | `src/pages.ts` |

## Known limits, accepted for now

- **DCR is open as a fallback.** Any app can register itself. The consent page shows the app's claimed name as "says it is this app" and its redirect host, so the user decides. Both Claude and ChatGPT used CIMD in my tests.
- **The resources-changed hint is not per company.** It carries no data, only "the list changed", so nothing leaks.
- **SSO client secrets are stored as plain text in D1.** D1 is encrypted at rest by Cloudflare, but a production server should encrypt them with its own key.
- **SSO email domains aren't verified.** A company admin can claim any domain for routing by email. Production would turn on the plugin's DNS domain verification.
- **No email verification yet.** Anyone can sign up with any email and gets only their own personal company; joining another company needs that company's admin.
