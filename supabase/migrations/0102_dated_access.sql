-- One payment, access for a set number of months (9 Dec 2026).
--
-- Founders 2027 can be paid in full: $3,000 once, for 12 months of access.
-- Until now a one-payment price was the buyer's to keep, and nothing recorded
-- when access should end. The price says how long; the access row carries the
-- day it ends, written at purchase. A daily job ends what is due.
--
-- Offer prices only, like the first payment and the term in 0101.
--
-- Spec: docs/superpowers/specs/2026-12-09-dated-access-design.md
alter table offer_prices add column if not exists access_months integer;

-- Dropped first so the file can be run again: it is applied to production by
-- hand, and a run that stopped half-way has to be repeatable.
alter table offer_prices drop constraint if exists offer_prices_access_months;
alter table offer_prices add constraint offer_prices_access_months
  check (access_months is null or (billing_type = 'one_time' and access_months between 1 and 60));

alter table ownership add column if not exists access_ends_at timestamptz;

-- The daily job asks one question: what is due and still open?
create index if not exists ownership_access_ends_idx on ownership (access_ends_at)
  where access_ends_at is not null and status <> 'canceled';

comment on column offer_prices.access_months is
  'A one-payment price: access lasts this many calendar months from purchase. Null means the buyer keeps it.';
comment on column ownership.access_ends_at is
  'When this access ends by itself, written at purchase from the price''s access_months. Null for everything else. Ended by endDatedAccess (lib/dated-access.ts).';

notify pgrst, 'reload schema';
