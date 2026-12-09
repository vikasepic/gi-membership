# One payment, access for a set number of months

Approved 9 Dec 2026 (owner: "Pay in full is access for 12 months, till we
refund"; "go"). Small change. Sibling of
`2026-12-09-fixed-term-price-design.md`, which is live.

## Why

Founders 2027 has two ways to pay. The plan ($1,500, then 11 x $150) is a
subscription whose term ends access, and is live. The other is one payment of
$3,000 for 12 months of access. A one-payment price today is "yours to keep":
nothing records when access should end, and the storefront says so in those
words.

## What it does

- A one-payment offer price can say **access lasts N months**.
- Buying it records the day access ends on the member's access row: the
  purchase moment plus N calendar months.
- Every line that describes it says so: "$3,000. 12 months of access." before
  purchase, "Access until 20 Dec 2027" after. Never "yours to keep".
- On that day access ends by itself: the row is cancelled, the connected apps
  are told, the offer's term-ended tag is applied and its buyer tag removed.
  The Cancelled tag is not applied.
- A refund ends access sooner. That path exists and is not changed.

## Not in this change

- Product prices (the product checkout). Offer prices only, like the plan.
- Turning the payment into a subscription. It stays the one-time card payment
  the buyer confirms while present, so a bank that wants an approval step can
  have it.
- Renewal, reminders before the end, or extending a term from admin.
- The Circle call at the end (the Circle build adds it, as for a plan's end).

## Approaches

1. **A date on the access row, and a daily job that ends what is due
   (chosen).** The charge is untouched; one column says when access ends.
2. A one-payment subscription on a one-year schedule. Reuses the plan's term
   end, but a count of one is "not a plan" in `isPlan` and every reader of it,
   and it would move a $3,000 charge from a payment the buyer confirms to one
   the server makes after saving the card, which refuses any card that needs
   a 3-D Secure step.

## Design

**Columns (migration 0102).** `offer_prices.access_months integer`, CHECK
`offer_prices_access_months`: null, or the price is one-time and the value is
1 to 60. `ownership.access_ends_at timestamptz`, null for everything that
exists today. Applied to production by hand before the push that reads it;
`OFFER_COLUMNS` selects `access_months` on every offer read.

**Model.** `OfferPrice.accessMonths?`, mirrored onto the offer by
`hydrateOffer` and projected by `offerAtPrice`, exactly as `installments`
is. `priceRow` writes it for an offer's one-time price and never for a
product. `pricesField` accepts 1 to 60 and refuses it on a recurring price.
`savePrices` counts a change to it as a change of terms.

**The date.** `addMonths(from, n)` in `lib/dates.ts`: calendar months in UTC,
clamped to the last day of a shorter month (31 Jan + 1 month is 28 or 29
Feb). The store computes this one itself: there is no Stripe object to end.

**The grant.** `grantOfferOwnership` writes `access_ends_at` on insert and on
revive, in all three branches (app, product, courses), when the offer as sold
is one-time with `accessMonths`. Otherwise it writes null, which also clears
a stale date when somebody buys again on a price without a term.

**The end.** `endDatedAccess(now)` in `lib/dated-access.ts`: every ownership
row with `access_ends_at <= now` and a status other than `canceled` is set
`canceled`, the apps are pushed, and `tagLifecycle(..., "term_ended")` runs
for its offer. Safe to run twice. It is called from the retry sweep's route
(`/api/cron/retry`), which already runs every five minutes behind
`CRON_SECRET`, so ending access does not depend on anyone remembering to
schedule a new job before December 2027. No route of its own (decided while
building: a second route would be a second thing to schedule and forget).

**Words.** `priceTerms` returns "12 months of access." for such a price
(it returned null for every one-time price); `priceSummary` reads "$3,000,
one payment. 12 months of access."; `membershipTerms` reads "One payment. 12
months of access." in place of "One-time payment. Yours to keep.". The offer
editor's one-time row gains "Access lasts (months)", blank for ever. The
admin member page's Access list shows "until 20 Dec 2027" beside the row; the
member's account page lists "Founders 2027: access until 20 Dec 2027".

## Tests

`addMonths` including month ends and leap years; the CHECK, each combination,
against the database; the save and the loader; the grant writing and clearing
the date, on insert and revive; `endDatedAccess` ending what is due, leaving
what is not, tagging term-ended and never Cancelled, and doing nothing the
second time; the cron route's secret and dry run; each sentence, and that an
ordinary one-time price still reads as it does today.

## Order of work

1. Migration, model, save, loader. 2. Editor. 3. Grant and `addMonths`.
4. The end job and its route. 5. Words and the two pages. 6. Full suite both
ways, review, then the same staged release: migration to production first,
then the push, with checks between.
