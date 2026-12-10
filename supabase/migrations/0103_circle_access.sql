-- Circle access from a purchase (docs/superpowers/specs/2026-12-09-circle-access-design.md).
--
-- A product (or an offer that gives no product) names the Circle access groups
-- its owner belongs in, and the space the "Open the community" link lands on. The store remembers which Circle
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

-- An offer that gives courses, an app, or nothing but the community can name
-- groups itself. An offer that gives a PRODUCT cannot: the product's row is
-- one per person and its offer_id is whichever offer wrote it last, so groups
-- read off the offer there would be dropped by a second offer or a staff
-- grant. For those the product says where its owner belongs.
alter table offers add column if not exists circle_access_group_ids integer[] not null default '{}';
alter table offers add column if not exists circle_landing_space text;

-- false: the member was already in the group when the store came to add it
-- (bought through Circle's own checkout, or put there by hand). Remembered so
-- the question is not asked again, and so the store never removes it.
alter table circle_grants add column if not exists ours boolean not null default true;

-- Who is out of step: the groups their live access names against the groups
-- recorded for them, either way round. Read by the five-minute sweep, which is
-- what catches a sync lost to a restart, a deleted product or offer, and the
-- holders of a product whose groups were just changed.
--
-- Someone whose sync is failing is left to the retry queue while it is still
-- trying, and for a day after it gives up. Then the sweep takes them up
-- again, so an outage at Circle longer than the queue's patience mends itself
-- the next day instead of waiting for somebody to press Try again.
create or replace function circle_sync_due(p_limit integer default 50)
returns table (user_id uuid)
language sql
stable
as $$
  with wanted as (
    select o.user_id, g.group_id
      from ownership o
      join products p on p.id = o.product_id
      cross join lateral unnest(p.circle_access_group_ids) as g(group_id)
     where o.status in ('active', 'trialing', 'past_due')
    union
    select o.user_id, g.group_id
      from ownership o
      join offers f on f.id = o.offer_id
      cross join lateral unnest(f.circle_access_group_ids) as g(group_id)
     where o.product_id is null
       and o.status in ('active', 'trialing', 'past_due')
  ),
  held as (
    select cg.user_id, cg.access_group_id as group_id from circle_grants cg
  ),
  out_of_step as (
    (select w.user_id, w.group_id from wanted w except select h.user_id, h.group_id from held h)
    union all
    (select h.user_id, h.group_id from held h except select w.user_id, w.group_id from wanted w)
  )
  select distinct d.user_id
    from out_of_step d
   where not exists (
     select 1 from error_events e
      where e.job_kind = 'circle_sync'
        and e.resolved_at is null
        and e.job_payload->>'userId' = d.user_id::text
        and (e.next_attempt_at is not null or e.created_at > now() - interval '24 hours')
   )
   order by d.user_id
   limit greatest(p_limit, 0);
$$;
revoke execute on function circle_sync_due(integer) from public, anon, authenticated;
grant execute on function circle_sync_due(integer) to service_role;

-- 0067 locked every table, but its default-privileges revoke only covers
-- tables created by the role that ran it. Lock these by hand.
revoke all on circle_members from anon, authenticated;
revoke all on circle_grants from anon, authenticated;
alter table circle_members enable row level security;
alter table circle_grants enable row level security;

notify pgrst, 'reload schema';
