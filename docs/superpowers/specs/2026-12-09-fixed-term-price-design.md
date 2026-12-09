# A price with a first payment and a fixed term

Draft, 9 Dec 2026. Not approved yet. Launch is 20 Dec 2026 ("Founders 2027").
Sibling specs: `2026-12-09-circle-access-design.md` (written) and store credit
(January, not written).

## Why

Founders 2027 is sold as $1,500 up front and $150 a month, for 12 months, and
then access ends (owner, 9 Dec 2026). In January the same program becomes
$4,500 for a year. The store can sell neither shape today. A price is one
payment, an open-ended subscription, or a payment plan: N equal payments
after which the buyer keeps what they bought (15 Sep 2026, and c541254).

Two things are missing: a first payment that differs from the rest, and a
term that takes access away when it runs out.

## Goals

- One price row can say: this much today, then this much each period, for N
  payments in all, and access ends when the term does.
- The buyer is charged once at checkout for the first payment, the amount on
  the button, and Stripe takes the rest on schedule.
- When the term runs out with every payment in, access is removed, the
  connected apps and Circle are told, and ActiveCampaign gets a "term ended"
  tag. The Cancelled tag is not applied: nobody cancelled.
- Every screen says what is true from day one: payments so far, the next one,
  and the date access ends. Never "cancelling", never "then it's yours".
- The answers still owed by Ajit (does the $150 start on day one, is it 11 or
  12 payments) are numbers typed into the price, not code.

## Not in this change

- Store credit.
- January's $4,500 for a year. It is one payment, and a count of one is "not
  a plan" in every reader today (`isPlan`, `endedPlanIsPaidOff`,
  `subscriptionRowFrom`, `chargesAgain`). Splitting "has a count" from "is a
  plan" across those readers is where keep-access plans could break, so it is
  done in January's change with its own tests, not eleven days before launch.
- Prices on a product. A product can sell a recurring price too, through its
  own checkout and the second `subscriptions.create`; these settings are for
  offer prices only. Founders 2027 is sold as an offer that grants a product.
- Coupon codes on such a price (see "Charging").
- Indian-issued cards. They cannot pay any subscription on this store today
  (no e-mandate), and that does not change here.
- Stopping a member from cancelling mid-term. Cancelling works as it does for
  a payment plan today (see "Leaving early").
- Renewing into a second term automatically.
- Refund rules. Refunds stay a manual admin action.

## Must never happen

- The buyer is charged anything at checkout other than the amount on the
  button.
- A term that ended with every payment in is tagged Cancelled, or shown as
  cancelled to the member or to staff.
- A payment plan that keeps access (every existing plan) loses access because
  of this change.
- A term's last day is decided by arithmetic on dates in this codebase. The
  Stripe schedule ends the subscription; this store reacts to that.

## The model

Two additions to a recurring offer price (`offer_prices` only; the product
price editor does not show them and the second `subscriptions.create`, the
product's, is not touched):

| Column | Meaning | Rule (CHECK) |
|---|---|---|
| `first_payment_cents integer` | What the first charge is, in place of the regular amount | null, or recurring and greater than `price_cents` |
| `access_ends_with_term boolean not null default false` | When the last period ends, access ends | false, or `installments` is set |
| `installments` (exists) | Payments in all, the first one included | unchanged, 2..24 |

Founders 2027 at launch (owner, 9 Dec 2026): $1,500 up front, then $150 a
month from the next month for 11 more months, $3,150 in all. As a row:
`price_cents` 15000, monthly, `installments` 12, `first_payment_cents`
150000, ends with term. Charged $1,500 today, then 11 payments of $150,
access for 12 months.

`subscriptions` gains `access_ends_with_term boolean not null default false`,
copied from the subscription's `term` metadata when the row is synced, so a
screen can tell a running term from a running plan; and `ended_reason text`
(see "When the term ends"). Added while planning: nothing on the row said so.

`offers` has no price columns of its own for these; `hydrateOffer` already
mirrors the headline price's `installments` onto the offer, and mirrors these
two the same way.

CHECK constraints are invisible to tsc, vitest and the build. The migration
carries them and one integration test writes each allowed and each refused
combination.

## Charging

The offer path's `stripe().subscriptions.create` (`fulfilOffer` in
`lib/checkout.ts`, used by the offer checkout, bumps and one-click upsells)
does three things for such a price:

1. Add the difference, `first_payment_cents - price_cents`, to the first
   invoice with `add_invoice_items`, named for the offer ("Founders 2027,
   first payment"). Stripe bills it with the first period in one charge.
2. Stamp the subscription's metadata with `installments` (already done for
   plans) and `term: "ends"`.
3. Wrap it in the schedule (`scheduleInstalments`, unchanged): N periods,
   then Stripe ends the subscription.

`immediateChargeCents` and `chargeNowCents` return the first payment for such
a price, so the button, the order row, the receipt, the tax calculation and
the Meta and GA4 purchase value all show what is charged today.

### A declined first charge (found in review; true of every subscription today)

The checkout saves the card with a SetupIntent and then creates the
subscription from the server. Nothing reads the subscription's status
afterwards. When the bank declines the first invoice, Stripe still returns a
subscription, in status `incomplete`; the store writes the order as paid,
grants access, reports the Purchase to Meta, and the buyer keeps access until
Stripe expires the subscription about a day later. At $37 that went
unnoticed. At $1,500 it is a sale that never happened and a day inside the
program.

So `fulfilOffer` reads `sub.status` right after creating it, for every
recurring offer, not only this kind. `active` or `trialing` carries on as
today. Anything else: cancel that subscription at once, mark the order
failed, grant nothing, report nothing, and tell the buyer their bank declined
the charge and they can try another card. The same check goes on the
product's creation site, since the fault is the same there.

This keeps the charge server-made. Taking the first payment with the buyer's
own confirmation (so a bank that wants a 3-D Secure step can have it) is the
better design and a larger change to the checkout; it is the follow-up if
declines show up at launch, not part of this change.

### Codes and trials

No coupon code can be used on a price with a first payment (writer's call,
after review): the checkout hides the code field for it and the server
refuses one. Two reasons. A code that carries free days replaces the price's
trial, so the button would say $0 while the first payment still billed; and
it is not established that a code's discount survives the schedule rewriting
the subscription's phases. A trial on the price itself is refused by the
editor for the first reason.

## When the term ends

Stripe ends the subscription when the schedule's last period closes and sends
`customer.subscription.deleted`, the same event as somebody leaving. The
webhook already asks `endedPlanIsPaidOff` (it counts paid invoices). The
branch gains one question, answered by the subscription's `term` metadata:

| Every payment in? | `term` | What happens |
|---|---|---|
| yes | absent | `markPlanPaidOff`: keeps access (today's behaviour, unchanged) |
| yes | `ends` | **new** `markTermEnded`: ownership `canceled`, apps pushed, Circle synced, term-ended tag |
| no | either | the ordinary cancellation path, Cancelled tag (today's behaviour) |

`markTermEnded(subscriptionId)` sets the ownership rows to `canceled`, pushes
the apps (`pushOwnershipStateToApps`), and tags. It records the reason so
screens can tell it from a cancellation: `subscriptions.ended_reason text`
(`'term'`), written here and read by `rowOf`.

The repair job (`lib/subscription-reconcile.ts`, `repairFor`) gets the same
third outcome, or it would "repair" a finished term into a cancellation and
tag it.

Found while planning: an offer that grants a product writes no subscription
id on the ownership row, so nothing that follows a subscription could find
Founders access to end it. The product grant records the id when, and only
when, the price ends access with its term. Every other product-granting
subscription or plan keeps today's behaviour, including the gap that a
keep-access plan which stops paying part-way keeps the product; that is the
owner's to rule on separately.

The library is not changed: a product shows a course card, which has no
billing line. Members read the end date on their account page.

Tags: `offers.activecampaign_term_ended_tag_id text`, beside the three
lifecycle tags from 0031, with its field in the offer editor. At term end the
term-ended tag is added and the access and buyer tags are removed, exactly as
a cancellation removes them. The Cancelled tag is untouched.

Circle: `markTermEnded` calls the sibling spec's `syncCircleAccess(userId)`
when that exists. Whichever of the two ships second adds the call.

## Leaving early

Unchanged from payment plans: the member's Cancel releases the schedule and
sets cancel-at-period-end (`lib/members.ts`), access runs to the end of the
period already paid for, then the ordinary cancellation path runs with the
Cancelled tag. Nothing is refunded automatically. A failed payment is
`past_due` with access while Stripe retries, then cancelled, as today.

This is the default until Ajit rules on cancellation and refunds. If he wants
members held to the term, that is a later change to the Cancel button, not to
this model.

## What each screen says

`lib/payment-plans.ts` gains `endsWithTerm(p)` beside `isPlan`, and the
sentence helpers branch on it. The words, for $1,500 then 11 x $150:

| Where | Says |
|---|---|
| Sales page, price card, checkout terms (`planSentence`, `membershipTerms`, `priceSummary`, `planMoney`) | "$1,500 today, then 11 monthly payments of $150. 12 months of access." |
| Checkout button | the first payment |
| Member's account page, running (`memberSubscriptionLine`) | "12-month access. 1 of 12 paid, next payment 20 Jan 2027 for $150. Access until 20 Dec 2027." |
| Member's account page, after | "Ended 20 Dec 2027" |
| Admin member page, running | pill "paying"; "After that: access ends 20 Dec 2027" |
| Admin member page and Subscriptions list, after | "term ended", quiet tone, with the date |

`rowOf` (c541254) hides a plan's own end date because it is not a
cancellation. For a term that ends access the date is real and wanted: it is
carried as `planEndsAt` with a new `accessEndsWithTerm` flag, still not as
`cancelAt`, so nothing reads it as a person leaving. What the connected apps
are sent does not change: `cancelsAt` stays null for a running term, as it
has for plans since c541254, because apps document it as somebody leaving.

The first charge is one invoice of $1,500, counted as payment 1 of 12. The
Subscriptions page forecast uses the regular amount for the payments still to
come.

## January

$4,500 for a year will reuse `access_ends_with_term` and the term-end branch
built here, with a count of one payment. That needs the readers listed under
"Not in this change" taught that one payment with a term is still a term, and
ships with store credit.

## The shapes this can and cannot say

Access lasts as long as the payments do: N payments are N periods. The first
payment may be larger than the rest. So:

- $1,500 today, then 11 x $150: 12 payments, 12 months. Yes, and this is
  the one chosen (owner, 9 Dec 2026).
- $1,650 today, then 11 x $150: 12 payments, 12 months. Yes.
- $1,500 today, then 12 x $150 starting a month later: 13 payments, so access
  would run 13 months, not 12. If Ajit wants exactly this with 12 months of
  access, the model needs a separate term length and that must be known
  before the build starts.

## Order of work for 20 Dec

Migration applied to production by hand before the push that reads it
(AGENTS.md). Then: model and editor, charging, term end, screens. The price
can be sold as soon as charging and the sales wording are right; the term-end
half cannot fire before 20 Dec 2027 for a 12-month term, but ships in the
same change so the first sale is already stamped `term: "ends"`.

## Tests

- The CHECKs, each combination, against the database.
- The offer creation site sends the invoice item, the metadata and the
  schedule for such a price, and sends none of it for an ordinary plan.
- A subscription that comes back `incomplete` at either creation site: it is
  cancelled, the order is failed, nothing is granted or reported. One that
  comes back `active` or `trialing` behaves exactly as before.
- A code on such a price is refused by the server, and the product price
  editor does not offer the two new settings.
- `immediateChargeCents` and `chargeNowCents` for every price shape.
- The webhook's three-way branch, and `repairFor`'s, with paid counts on each
  side of N.
- `markTermEnded`: ownership cancelled, apps pushed, term-ended tag added,
  Cancelled tag not sent.
- Each sentence in the table above, for the $1,500 and the $1,650 rows, and
  that an existing keep-access plan still reads "then it's
  yours".
- A full test-mode purchase in Stripe with the schedule shortened to days,
  watched through to the end.

## Left to the builder

File layout, the editor's field labels, the migration number (check `ls
supabase/migrations | tail -1` and the sibling spec), and how the first
payment appears on the receipt.

## Open, with the owner

- Cancellation and refund rules (this spec assumes today's plan behaviour).
- The ActiveCampaign id of the "term ended" tag.
