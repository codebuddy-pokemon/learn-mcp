-- Company identity providers for single sign-on (the @better-auth/sso plugin).
-- Each row links one company (organizationId) to its Okta or Entra ID.
create table "ssoProvider" ("id" text not null primary key, "issuer" text not null, "oidcConfig" text, "samlConfig" text, "userId" text not null references "user" ("id") on delete cascade, "providerId" text not null unique, "organizationId" text, "domain" text not null);
