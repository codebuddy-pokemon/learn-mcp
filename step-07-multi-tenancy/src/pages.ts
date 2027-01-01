import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { authDatabase, type Auth } from "./auth";

// The web pages a person sees:
//   /sign-in      : sign in, create an account, or sign in with your company
//   /consent      : choose a company, then allow or deny the app
//   /invitation   : accept an invitation to a company
//   /company/sso  : a company admin links the company's identity provider
//   /sso-problem  : where a failed company sign-in ends up
//   /sign-out     : sign out in this browser
//
// Better Auth sends the browser here with a signed copy of the app's request
// in the address (?client_id=...&sig=...). The pages send that copy back as
// oauth_query, so Better Auth can check that nobody changed it on the way.
// Nothing in these pages decides who may do what: Better Auth and the
// /mcp checks do that. The pages only collect the person's answers.

// Escape text before putting it into HTML, so a name such as
// "<script>" shows as text instead of running.
const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// One page layout for both pages. The script runs only with this request's
// random nonce, and forms may only be sent to this site (CSP).
function page(title: string, body: string, script: string): Response {
  const nonce = crypto.randomUUID();
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} · Stockroom sales</title>
<style>
  body { font-family: system-ui, sans-serif; max-width: 26rem; margin: 3rem auto; padding: 0 1rem; color: #1f2933; }
  h1 { font-size: 1.4rem; } label { display: block; margin: .8rem 0 .2rem; font-weight: 600; }
  input[type=email], input[type=password], input[type=text] { width: 100%; padding: .55rem; box-sizing: border-box; }
  button { margin-top: 1rem; padding: .6rem 1.1rem; font-size: 1rem; cursor: pointer; }
  .muted { color: #52606d; font-size: .9rem; } .error { color: #b42318; min-height: 1.2rem; }
  .company { display: flex; gap: .5rem; align-items: center; font-weight: 400; }
  code { background: #f0f4f8; padding: 0 .25rem; }
</style></head>
<body>${body}
<p class="error" id="error" role="alert"></p>
<script nonce="${nonce}">
  // The signed request from the address, sent back unchanged. Only when there
  // is one: on /invitation the address holds the invitation's id instead, and
  // Better Auth refuses any oauth_query it didn't sign.
  const oauthQuery = new URLSearchParams(location.search).has("sig") ? location.search.slice(1) : undefined;
  const show = (message) => { document.getElementById("error").textContent = message; };
  async function post(path, body) {
    const response = await fetch("/api/auth" + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...body, oauth_query: oauthQuery }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.message || data.error_description || "Something went wrong. Try again.");
    return data;
  }
  // Better Auth answers with the next address in the sign-in flow.
  const go = (data) => { if (data.url) location.assign(data.url); };
  ${script}
</script></body></html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
      "referrer-policy": "no-referrer",
    },
  });
}

export function signInPage(): Response {
  return page(
    "Sign in",
    `<h1>Sign in to Stockroom sales</h1>
<p class="muted">An AI app wants to read your company's sales. Sign in first.</p>
<form id="form">
  <label for="name" id="name-label" hidden>Your name</label>
  <input id="name" type="text" autocomplete="name" maxlength="100" hidden>
  <label for="email">Email</label>
  <input id="email" type="email" autocomplete="email" required>
  <label for="password">Password (10 characters or more)</label>
  <input id="password" type="password" autocomplete="current-password" minlength="10" required>
  <button type="submit" id="submit">Sign in</button>
</form>
<p class="muted"><a href="#" id="switch">New here? Create an account</a></p>
<hr>
<form id="sso">
  <label for="work-email">Does your company use Okta, Auth0 or Microsoft sign-in?</label>
  <input id="work-email" type="email" autocomplete="email" placeholder="you@yourcompany.com" required>
  <button type="submit">Sign in with your company</button>
</form>`,
    `
  let creating = false;
  document.getElementById("switch").addEventListener("click", (event) => {
    event.preventDefault();
    creating = !creating;
    document.getElementById("name").hidden = !creating;
    document.getElementById("name-label").hidden = !creating;
    document.getElementById("submit").textContent = creating ? "Create account" : "Sign in";
    event.target.textContent = creating ? "Have an account? Sign in" : "New here? Create an account";
  });
  document.getElementById("form").addEventListener("submit", async (event) => {
    event.preventDefault();
    show("");
    const email = document.getElementById("email").value;
    const password = document.getElementById("password").value;
    try {
      const data = creating
        ? await post("/sign-up/email", { name: document.getElementById("name").value || email, email, password })
        : await post("/sign-in/email", { email, password });
      go(data);
    } catch (error) { show(error.message); }
  });
  // Company sign-in: Better Auth finds the company's identity provider from
  // the email's domain and answers with its sign-in address. When the person
  // comes back signed in, they return to the app's original request (the
  // signed copy minus its signature), which now finds them signed in and
  // moves on to the consent page.
  document.getElementById("sso").addEventListener("submit", async (event) => {
    event.preventDefault();
    show("");
    const resume = new URLSearchParams(oauthQuery);
    ["sig", "exp", "ba_iat", "ba_pl"].forEach((name) => resume.delete(name));
    try {
      go(await post("/sign-in/sso", {
        email: document.getElementById("work-email").value,
        callbackURL: "/api/auth/oauth2/authorize?" + resume.toString(),
        errorCallbackURL: "/sso-problem",
      }));
    } catch (error) {
      show(error.message.includes("not found") ? "Your company hasn't set up company sign-in here yet. Use your email and password instead." : error.message);
    }
  });`,
  );
}

// Sign out of this server in this browser, for example to connect the AI
// app again as someone else.
export function signOutPage(): Response {
  return page(
    "Sign out",
    `<h1>Sign out of Stockroom sales</h1>
<p class="muted">This signs you out in this browser. Apps you already connected keep working until you disconnect them there.</p>
<button id="out">Sign out</button>`,
    `
  document.getElementById("out").addEventListener("click", async () => {
    try {
      await post("/sign-out", {});
      document.querySelector("h1").textContent = "Signed out";
      document.getElementById("out").hidden = true;
    } catch (error) { show(error.message); }
  });`,
  );
}

// Where a company sign-in that failed lands, with the reason in the address.
export function ssoProblemPage(request: Request): Response {
  const reason = new URL(request.url).searchParams.get("error_description") ?? new URL(request.url).searchParams.get("error") ?? "unknown";
  return page(
    "Company sign-in failed",
    `<h1>Company sign-in didn't work</h1>
<p>The reason given was: <code>${escapeHtml(reason.slice(0, 200))}</code></p>
<p class="muted">Go back to the AI app and connect again. If it keeps failing, ask your company's admin to check the company sign-in settings.</p>`,
    "",
  );
}

// Where an invited person lands. The admin sent them this link, but the link
// alone opens nothing: Better Auth's accept-invitation route checks that the
// signed-in person's email is verified and is the one that was invited.
export async function invitationPage(request: Request, auth: Auth): Promise<Response> {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    return page(
      "Invitation",
      `<h1>You were invited to a company</h1>
<p class="muted">Sign in with the email address that was invited, or create an account with it.</p>
<form id="form">
  <label for="email">Email</label>
  <input id="email" type="email" autocomplete="email" required>
  <label for="password">Password (10 characters or more)</label>
  <input id="password" type="password" autocomplete="current-password" minlength="10" required>
  <button type="submit" value="in">Sign in</button>
  <button type="submit" value="up">Create account</button>
</form>`,
      `
  document.getElementById("form").addEventListener("submit", async (event) => {
    event.preventDefault();
    show("");
    const email = document.getElementById("email").value;
    const password = document.getElementById("password").value;
    try {
      if (event.submitter && event.submitter.value === "up") await post("/sign-up/email", { name: email, email, password });
      else await post("/sign-in/email", { email, password });
      location.reload();
    } catch (error) { show(error.message); }
  });`,
    );
  }

  const db = await authDatabase(auth);
  const id = new URL(request.url).searchParams.get("id") ?? "";
  const invitation = await db.findOne<{ email: string; organizationId: string; role: string; status: string; expiresAt: Date | string }>({
    model: "invitation",
    where: [{ field: "id", value: id }],
  });
  const mine = invitation?.status === "pending" && new Date(invitation.expiresAt) > new Date() && invitation.email === session.user.email.toLowerCase();
  // One answer for every reason, and no company name: someone holding a link
  // that isn't theirs learns nothing from it.
  if (!mine) {
    return page(
      "Invitation",
      `<h1>This invitation can't be used</h1>
<p>It isn't for <strong>${escapeHtml(session.user.email)}</strong>, or it has expired or was already used.</p>
<p class="muted">Invited with another address? <a href="/sign-out">Sign out</a>, then open the link again. Otherwise ask the company for a new invitation.</p>`,
      "",
    );
  }
  if (!session.user.emailVerified) {
    return page(
      "Invitation",
      `<h1>Your email isn't verified yet</h1>
<p>Stockroom has to confirm that <strong>${escapeHtml(session.user.email)}</strong> is really yours before you can join a company. Ask Stockroom's support to verify it, then open this link again.</p>`,
      "",
    );
  }
  const company = await db.findOne<{ name: string }>({ model: "organization", where: [{ field: "id", value: invitation.organizationId }] });
  return page(
    "Invitation",
    `<h1>Join ${escapeHtml(company?.name ?? "this company")}?</h1>
<p>You are signed in as <strong>${escapeHtml(session.user.email)}</strong>, and will join as <strong>${escapeHtml(invitation.role)}</strong>.</p>
<button id="accept">Join</button>
<p class="muted" id="done"></p>`,
    `
  document.getElementById("accept").addEventListener("click", async () => {
    show("");
    try {
      await post("/organization/accept-invitation", { invitationId: new URLSearchParams(location.search).get("id") });
      document.getElementById("accept").hidden = true;
      document.getElementById("done").textContent = "You're in. Connect the AI app again and choose this company.";
    } catch (error) { show(error.message); }
  });`,
  );
}

// The company SSO settings page. A company admin links their company's
// identity provider here. The provider's client secret is typed into this
// page on our own server, so it never passes through a chat.
export async function companySsoPage(request: Request, auth: Auth, baseURL: string): Promise<Response> {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    return page(
      "Company sign-in settings",
      `<h1>Company sign-in settings</h1>
<p class="muted">Sign in with your Stockroom sales email and password first.</p>
<form id="form">
  <label for="email">Email</label>
  <input id="email" type="email" autocomplete="email" required>
  <label for="password">Password</label>
  <input id="password" type="password" autocomplete="current-password" required>
  <button type="submit">Sign in</button>
</form>`,
      `
  document.getElementById("form").addEventListener("submit", async (event) => {
    event.preventDefault();
    show("");
    try {
      await post("/sign-in/email", { email: document.getElementById("email").value, password: document.getElementById("password").value });
      location.reload();
    } catch (error) { show(error.message); }
  });`,
    );
  }

  // Only the companies this person administers. The SSO plugin checks the
  // role again when the form is sent, so this list is only for convenience.
  const companies = await auth.api.listOrganizations({ headers: request.headers });
  const { adapter } = (await auth.$context) as unknown as { adapter: SsoAdapter };
  const rows: string[] = [];
  for (const company of companies) {
    const member = await adapter.findOne<{ role: string }>({
      model: "member",
      where: [
        { field: "userId", value: session.user.id },
        { field: "organizationId", value: company.id },
      ],
    });
    if (!member?.role.split(",").some((r) => r === "admin" || r === "owner")) continue;
    const linked = await adapter.findOne<{ issuer: string; domain: string }>({
      model: "ssoProvider",
      where: [{ field: "organizationId", value: company.id }],
    });
    const providerId = ssoProviderId(company.id);
    rows.push(`<label class="company"><input type="radio" name="company" value="${escapeHtml(company.id)}"
      data-callback="${escapeHtml(`${baseURL}/api/auth/sso/callback/${providerId}`)}" data-provider="${escapeHtml(providerId)}"
      ${linked ? "disabled" : ""}> ${escapeHtml(company.name)}${linked ? ` <span class="muted">(linked to <code>${escapeHtml(linked.issuer)}</code> for <code>@${escapeHtml(linked.domain)}</code>)</span>` : ""}</label>`);
  }

  return page(
    "Company sign-in settings",
    `<h1>Company sign-in settings</h1>
<p class="muted">Signed in as <strong>${escapeHtml(session.user.email)}</strong>. Link a company you administer to its identity provider (OpenID Connect), so its staff sign in with their company accounts. They join the company as <strong>member</strong>.</p>
<form id="form">
  <label>Company</label>
  ${rows.join("\n") || "<p>You aren't an admin of any company.</p>"}
  <p class="muted">In your identity provider, create a web app with this sign-in redirect address:<br><code id="callback">choose a company first</code></p>
  <label for="issuer">Issuer address <span class="muted">(exactly as your provider shows it, with or without a final /)</span></label>
  <input id="issuer" type="text" placeholder="https://your-tenant.us.auth0.com/" required>
  <label for="domain">Staff email domain</label>
  <input id="domain" type="text" placeholder="karachifoods.com" required>
  <label for="client-id">Client ID</label>
  <input id="client-id" type="text" required>
  <label for="client-secret">Client secret</label>
  <input id="client-secret" type="password" autocomplete="off" required>
  <button type="submit">Link company sign-in</button>
</form>
<p class="muted" id="done"></p>`,
    `
  const picked = () => document.querySelector("input[name=company]:checked");
  document.querySelectorAll("input[name=company]").forEach((radio) =>
    radio.addEventListener("change", () => { document.getElementById("callback").textContent = radio.dataset.callback; }));
  document.getElementById("form").addEventListener("submit", async (event) => {
    event.preventDefault();
    show("");
    const company = picked();
    if (!company) return show("Choose a company first.");
    try {
      await post("/sso/register", {
        providerId: company.dataset.provider,
        organizationId: company.value,
        // Exactly as the provider writes it: Auth0 ends it with "/", Okta does not.
        issuer: document.getElementById("issuer").value.trim(),
        domain: document.getElementById("domain").value.trim().toLowerCase().replace(/^@/, ""),
        oidcConfig: {
          clientId: document.getElementById("client-id").value.trim(),
          clientSecret: document.getElementById("client-secret").value,
          pkce: true,
          scopes: ["openid", "email", "profile"],
        },
      });
      document.getElementById("client-secret").value = "";
      document.getElementById("done").textContent = 'Linked. Staff can now choose Sign in with your company when they connect an AI app.';
    } catch (error) { show(error.message); }
  });`,
  );
}

// One identity provider per company, named after the company. The name is
// part of the sign-in redirect address the admin copies into the provider.
export const ssoProviderId = (orgId: string) => `company-${orgId}`;

type SsoAdapter = {
  findOne<T>(query: { model: string; where: { field: string; value: string }[] }): Promise<T | null>;
};

// The consent page. It runs on the server first, to check the signed request
// and to read the app's name and the user's companies, then shows them.
export async function consentPage(request: Request, auth: Auth): Promise<Response> {
  const signed = new URL(request.url).search.slice(1);
  const query = new URLSearchParams(signed);
  const { secret } = await auth.$context;
  if (!(await verifyOAuthQueryParams(signed, secret))) {
    return new Response("This sign-in link has expired or was changed. Start connecting again from the app.", {
      status: 400,
    });
  }

  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    return new Response("Please sign in first. Start connecting again from the app.", { status: 401 });
  }

  const clientId = query.get("client_id") ?? "";
  const client = await auth.api.getOAuthClientPublic({ query: { client_id: clientId }, headers: request.headers });
  const companies = await auth.api.listOrganizations({ headers: request.headers });
  // Pre-select the session's company, or the first one if it has none yet
  // (a brand-new account's company is created just after its first session).
  const active = session.session.activeOrganizationId ?? companies[0]?.id;

  // Where the app sends the answer, and for a CIMD app where its document
  // lives. A name and logo are only claims the app makes about itself, so we
  // show these addresses too, which it can't fake.
  const redirectUri = query.get("redirect_uri") ?? "";
  const host = (address: string) => {
    try {
      return new URL(address).host || address;
    } catch {
      return address;
    }
  };
  const scopes = (query.get("scope") ?? "").split(" ").filter(Boolean);

  const companyList = companies
    .map(
      (c) =>
        `<label class="company"><input type="radio" name="company" value="${escapeHtml(c.id)}"${c.id === active ? " checked" : ""}> ${escapeHtml(c.name)}</label>`,
    )
    .join("\n");

  return page(
    "Allow access",
    `<h1>Allow access to your sales data?</h1>
<p><strong>${escapeHtml(client.client_name ?? "An app")}</strong> <span class="muted">(says it is this app)</span> wants to use Stockroom sales as <strong>${escapeHtml(session.user.email)}</strong>.</p>
<p class="muted">Answers go to <code>${escapeHtml(host(redirectUri))}</code>${clientId.startsWith("https://") ? `. App described at <code>${escapeHtml(host(clientId))}</code>` : ""}.</p>
<p class="muted">It asks for: ${scopes.map((s) => `<code>${escapeHtml(s)}</code>`).join(" ")}</p>
<form id="form">
  <label>Which company?</label>
  ${companyList || "<p>You don't belong to any company yet.</p>"}
  <button type="submit" id="allow">Allow</button>
  <button type="button" id="deny">Deny</button>
</form>
<p class="muted">The app can then read this company's sales and record new orders in it. If you are one of its admins, it can also change its settings and invite or remove people. It never reaches your other companies.</p>
<p class="muted">Not you? <a href="/sign-out">Sign out</a>, then connect again from the app.</p>`,
    `
  document.getElementById("form").addEventListener("submit", async (event) => {
    event.preventDefault();
    show("");
    const picked = document.querySelector("input[name=company]:checked");
    if (!picked) return show("Choose a company first.");
    try {
      // Save the company on the session first: Better Auth reads it from there
      // when it stores the consent and writes the company into the token.
      await post("/organization/set-active", { organizationId: picked.value });
      go(await post("/oauth2/consent", { accept: true }));
    } catch (error) { show(error.message); }
  });
  document.getElementById("deny").addEventListener("click", async () => {
    try { go(await post("/oauth2/consent", { accept: false })); } catch (error) { show(error.message); }
  });`,
  );
}
