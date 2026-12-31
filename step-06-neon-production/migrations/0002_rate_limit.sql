-- Better Auth's rate-limit counters (sign-in and sign-up tries per address),
-- kept in D1 so every copy of the Worker sees the same counts.
create table "rateLimit" ("id" text not null primary key, "key" text not null unique, "count" integer not null, "lastRequest" bigint not null);
