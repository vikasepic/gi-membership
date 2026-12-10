-- Circle access from a purchase (docs/superpowers/specs/2026-12-09-circle-access-design.md).
--
-- A product names the Circle access groups its owner belongs in, and the space
-- the "Open the community" link lands on. The store remembers which Circle
-- member each user is and which groups IT added, so it only ever removes what
-- it put there.
--
-- Applied to production by hand before the code that reads it, so every
-- statement can be run twice.

alter table products add column if not exists circle_access_group_ids integer[] not null default '{}';
alter table products add column if not exists circle_landing_space text;

create table if not exists circle_members (
  user_id uuid primary key references users(id) on delete cascade,
  community_member_id bigint not null,
  created_at timestamptz not null default now()
);

create table if not exists circle_grants (
  user_id uuid not null references users(id) on delete cascade,
  access_group_id integer not null,
  created_at timestamptz not null default now(),
  primary key (user_id, access_group_id)
);

-- 0067 locked every table, but its default-privileges revoke only covers
-- tables created by the role that ran it. Lock these by hand.
revoke all on circle_members from anon, authenticated;
revoke all on circle_grants from anon, authenticated;
alter table circle_members enable row level security;
alter table circle_grants enable row level security;

notify pgrst, 'reload schema';
