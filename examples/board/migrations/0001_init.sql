-- Started from `npm run db:sql`, then edited: migrations are plain SQL. Deleting a board, lane or card removes what
-- hangs off it here, in the database, and the sync stream carries each removed row to the browsers.
create table "users" (
  "id" uuid primary key,
  "email" text not null unique,
  "name" text not null,
  "password_hash" text not null,
  "locale" text not null default 'en',
  "created_at" timestamptz not null default now()
);

create table "boards" (
  "id" uuid primary key,
  "name" text not null,
  "created_at" timestamptz not null default now()
);

create table "members" (
  "id" text primary key,
  "board_id" uuid not null references "boards" ("id") on delete cascade,
  "user_id" uuid not null references "users" ("id") on delete cascade,
  "role" text not null default 'member' check ("role" in ('owner', 'member')),
  "created_at" timestamptz not null default now()
);

create table "lanes" (
  "id" uuid primary key,
  "board_id" uuid not null references "boards" ("id") on delete cascade,
  "name" text not null,
  "position" double precision not null
);

create table "cards" (
  "id" uuid primary key,
  "board_id" uuid not null references "boards" ("id") on delete cascade,
  "lane_id" uuid not null references "lanes" ("id") on delete cascade,
  "title" text not null,
  "description" text not null default '',
  "position" double precision not null,
  "done" boolean not null default false,
  "assignee_id" uuid references "users" ("id") on delete set null,
  "due_date" date,
  "created_by" uuid not null,
  "created_at" timestamptz not null default now()
);

create table "comments" (
  "id" uuid primary key,
  "board_id" uuid not null references "boards" ("id") on delete cascade,
  "card_id" uuid not null references "cards" ("id") on delete cascade,
  "author_id" uuid not null,
  "text" text not null,
  "created_at" timestamptz not null default now()
);

create table "attachments" (
  "id" uuid primary key,
  "board_id" uuid not null references "boards" ("id") on delete cascade,
  "card_id" uuid not null references "cards" ("id") on delete cascade,
  "name" text not null,
  "type" text not null,
  "size" integer not null,
  "uploaded_by" uuid not null,
  "created_at" timestamptz not null default now()
);

create table "invites" (
  "id" uuid primary key,
  "board_id" uuid not null references "boards" ("id") on delete cascade,
  "email" text not null,
  "token_hash" text not null unique,
  "invited_by" uuid not null,
  "expires_at" timestamptz not null,
  "created_at" timestamptz not null default now()
);

-- Sessions for @bolide/auth (src/server/sessions.ts). Not synced.
create table "sessions" (
  "key" text primary key,
  "value" text not null,
  "expires_at" timestamptz
);

-- Failed sign-ins per email, for the login limit (src/server/accounts.ts). Not synced.
create table "login_failures" (
  "email" text primary key,
  "count" integer not null,
  "until" timestamptz not null
);

-- Who got the morning digest on which day, so a retried digest job skips them (src/server/jobs.ts). Not synced.
create table "digests" (
  "user_id" uuid not null references "users" ("id") on delete cascade,
  "day" date not null,
  primary key ("user_id", "day")
);

-- The read rules look memberships up by user and by board, and everything else by board.
create index members_user on "members" ("user_id", "board_id");
create index members_board on "members" ("board_id");
create index lanes_board on "lanes" ("board_id");
create index cards_board on "cards" ("board_id");
create index cards_lane on "cards" ("lane_id");
create index cards_due on "cards" ("due_date") where not "done" and "assignee_id" is not null;
create index comments_board on "comments" ("board_id");
create index comments_card on "comments" ("card_id");
create index attachments_board on "attachments" ("board_id");
create index attachments_card on "attachments" ("card_id");
create index invites_board on "invites" ("board_id");
create index invites_sender on "invites" ("invited_by", "created_at");
create index sessions_expires on "sessions" ("expires_at");
