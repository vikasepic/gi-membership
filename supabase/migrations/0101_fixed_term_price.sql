-- A price with a first payment and a fixed term (9 Dec 2026).
--
-- Founders 2027 is sold as $1,500 up front, then $150 a month for 11 more
-- months, and access ends when the twelve months do. Until now a price was one
-- payment, an open-ended subscription, or a payment plan: N equal payments
-- after which the buyer keeps what they bought (0085). Two things were
-- missing: a first charge that differs from the rest, and a term that takes
-- access away when it runs out.
--
-- Offer prices only. A product can sell a recurring price too, but these two
-- settings are not offered there and its table is left alone.
--
-- Spec: docs/superpowers/specs/2026-12-09-fixed-term-price-design.md
alter table offer_prices
  add column if not exists first_payment_cents integer,
  add column if not exists access_ends_with_term boolean not null default false;

-- Dropped first so the file can be run again: it is applied to production by
-- hand, and a run that stopped half-way has to be repeatable.
alter table offer_prices drop constraint if exists offer_prices_first_payment;
alter table offer_prices add constraint offer_prices_first_payment
  check (first_payment_cents is null or (billing_type = 'recurring' and first_payment_cents > price_cents));
alter table offer_prices drop constraint if exists offer_prices_term_needs_count;
alter table offer_prices add constraint offer_prices_term_needs_count
  check (not access_ends_with_term or installments is not null);

alter table offers add column if not exists activecampaign_term_ended_tag_id text;

alter table subscriptions
  add column if not exists access_ends_with_term boolean not null default false,
  add column if not exists ended_reason text;

comment on column offer_prices.first_payment_cents is
  'What the first charge is, in place of price_cents. Null means the first charge is like the rest. The difference is billed as a one-off line on the first invoice.';
comment on column offer_prices.access_ends_with_term is
  'True: when the last period of the installments ends, access ends. False with installments set is a payment plan that keeps access.';
comment on column offers.activecampaign_term_ended_tag_id is
  'ActiveCampaign tag applied when a term runs its course with every payment in. The buyer tag comes off; the Cancelled tag is not applied.';
comment on column subscriptions.access_ends_with_term is
  'Copied from the Stripe subscription''s term metadata by subscriptionRowFrom, so a screen can tell a running term from a running plan.';
comment on column subscriptions.ended_reason is
  '''term'' when the subscription ended because its term ran out with every payment in (written by markTermEnded). Null otherwise.';

notify pgrst, 'reload schema';
