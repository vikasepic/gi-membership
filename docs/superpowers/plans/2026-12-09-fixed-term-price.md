# A price with a first payment and a fixed term: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One offer price row can charge a larger first payment, run N payments and then end access, so Founders 2027 can be sold on 20 Dec 2026; and a subscription whose first charge the bank declines no longer sells anything.

**Architecture:** Two columns on `offer_prices` ride the existing payment-plan machinery. The offer path's `subscriptions.create` adds the difference as a first-invoice item and stamps `term: "ends"`; the unchanged schedule ends the subscription after N periods; the deletion webhook and the nightly repair gain a third outcome, `markTermEnded`, beside `markPlanPaidOff`. Screens branch on `endsWithTerm` and on two new `subscriptions` columns. Task 1 comes first and ships alone: both `subscriptions.create` sites read the new subscription's status, and anything but `active` or `trialing` is a declined sale.

**Tech Stack:** Next.js 16 (route handlers, server components), self-hosted Supabase Postgres through the service client, Stripe (subscriptions, schedules), vitest with jsdom.

**Spec:** `docs/superpowers/specs/2026-12-09-fixed-term-price-design.md`

## Global Constraints

- Branch `fixed-term-price`. Never commit to `main`, push, deploy, or write to production. Task 1 is its own commit so the owner can ship it before the rest.
- Migration `0101_fixed_term_price.sql`. Before writing it, `ls supabase/migrations | tail -1` must print `0100_viewer_role.sql`, and neither worktree (`gi-membership-templates`, `gi-membership-visits`) may hold a 0101; the Circle spec takes 0102. Production gets it by hand before the push that reads it, then `notify pgrst, 'reload schema';` (Task 9 hands this to the owner).
- Stripe is LIVE in production. Every Stripe call made while building is test mode; a test that reaches Stripe gates on `STRIPE_SECRET_KEY?.startsWith("sk_test_")`.
- Founders 2027 as a row (owner, 9 Dec 2026): `price_cents` 15000, `interval` month, `interval_count` 1, `installments` 12, `first_payment_cents` 150000, `access_ends_with_term` true. $1,500 today, then 11 payments of $150; $3,150 in all; 12 months of access.
- The words, from the spec's table, exactly: `$1,500 today, then 11 monthly payments of $150. 12 months of access.`; account page running `12-month access` · `1 of 12 paid, next payment 20 Jan 2027 for $150. Access until 20 Dec 2027`; account page after `Ended 20 Dec 2027`; admin running pill `paying` with `access ends 20 Dec 2027`; admin and Subscriptions list after `term ended`, quiet tone. A keep-access plan still ends `then it's yours`. A term never reads "cancelling" or "then it's yours".
- Offer prices only. `product_prices` gets no columns, the product editor shows neither setting, and the product's `subscriptions.create` changes only by Task 1's status check.
- No date arithmetic decides when a term ends. "Access until" is Stripe's `cancel_at`, carried as `planEndsAt`. "12 months" is count times interval, a length.
- What the apps are sent does not change: `cancelsAt` stays null for a running term (`billingOf`).
- At term end the Cancelled tag is never sent.
- No coupon code on a price with a first payment (server and checkout). No trial on one (editor).
- New fields on `OfferPrice`, `Offer`, `SubscriptionRow`, `SubView` and `LifecycleTags` are optional, so existing fixtures keep type-checking.
- Integration tests: inside `describe.skipIf(!canRun)`, fixtures prefixed `zz-` with a timestamp, every one-row pick ordered, cleanup in FK order in `afterAll`. A unit test of a module that opens a service client mocks it.
- Full suite: `set -o pipefail; npx vitest run --exclude 'tmp-*/**' --exclude '.claude/**'`, gated on its exit status; again with `.env.local` moved to the scratchpad; `npx tsc --noEmit` clean.
- Copy and comments: plain words, no em dashes. Commit messages end with the session's attribution line.

## Review Focus

- **A second visit after a decline.** The buyer reloads the return page with the same SetupIntent. The new visit's order id changes the create's metadata under the same idempotency key, so Stripe refuses the replay; on the product path the row is already `failed`. Expect a refusal on both paths, nothing granted, no second subscription. Tests in Task 1.
- **The schedule rewrite and the first-payment line.** `scheduleInstalments` rebuilds the phases after the first invoice exists. Expect one first invoice of the full first payment and the next invoice at the regular amount, never the difference again. Test in Task 8.
- **A term that stops short.** The member cancels mid-term, or Stripe gives up after failed retries: `term: "ends"` with fewer paid than N. Expect the ordinary cancellation with the Cancelled tag, not a term end. Tests in Task 6.
- **The last paid month.** 12 of 12 in, subscription still open until 20 Dec 2027. Expect "paying", no next payment, "Access until"; never "paid off" or "yours to keep". Test in Task 7.
- **The term-end webhook missed, or ahead of the sync.** The row says `canceled`, 12 paid, `ended_reason` still null. Expect screens to say "term ended" and the nightly repair to run `markTermEnded`, never a cancellation. Tests in Tasks 6 and 7.

---

### Task 1: A declined first charge sells nothing (ships alone)

The spec's claim holds. `fulfilOffer` (`lib/checkout.ts:841-897`) and `finalizeOrder` (`lib/checkout.ts:1184-1228`) both call `stripe().subscriptions.create` with Stripe's default `payment_behavior` (`allow_incomplete`) and never read `sub.status`. A declined first invoice comes back as a subscription in `incomplete`, and both paths go on to grant, book and report.

What "fail the order" means at each site:

| Site | Order row before the create | Status read | On anything but `active`/`trialing` | Buyer is told |
|---|---|---|---|---|
| Offer checkout, `completeOfferCheckout` → `fulfilOffer` (`lib/offer-checkout.ts:763`) | Inserted `status: "paid"` at `:642-691`, `stripe_payment_intent_id` null on this SetupIntent path, so each visit mints its own row | In `fulfilOffer`, right after the create returns (`lib/checkout.ts:887`), before `scheduleInstalments` (`:890`) and `noteTrial` (`:895`) | Cancel the subscription (no schedule exists yet, so `subscriptions.cancel` directly), throw `FirstChargeDeclined`. The existing catch (`lib/offer-checkout.ts:839-869`) already sets the row `failed`, records the error on /admin/errors (useful: it counts declines at launch) and skips `grantOfferOwnership` (`:802`), the order line (`:806`), `trackOfferSale` (`:829`) and the bump (`:888-926`). It returns `card_declined`. The funnel's `recordVisitStep("purchase")` (`:756-760`) moves to after a successful fulfil, or a declined sale counts as a purchase on /admin/traffic | `/library?offer=card_declined`, through the existing return route |
| Product checkout, `finalizeOrder` (`lib/checkout.ts:1184`) | Claimed `pending` → `paid` at `:1118-1124`, keyed on its `stripe_setup_intent_id` | Right after the create returns (`:1225`), before `scheduleInstalments` (`:1227`) | Cancel, set the row `failed` (the pattern at `:1148-1154`), return `"declined"` before ownership (`:1233`), the bump (`:1267`), tax (`:1321`), emails (`:1329`), CRM, Meta and GA4 (`:1384` on). Returned, not thrown: the route has to tell the buyer, and nothing retries this path | `/checkout/complete` skips the upsell and sends `/checkout/thank-you?declined=1` |
| Bump (`fulfilBump`, `:1009`) and upsell (`acceptOto`, `:2165`) | The host's order, already paid | Same check, inside `fulfilOffer` | The error reaches the existing catches: a bump is logged and queued (`:1287-1316`, `lib/offer-checkout.ts:907-926`), an upsell returns `charge_failed` and releases its token (`:2170-2172`). The host order is not failed: it was paid | As today |

Races and keys. The offer path's key is `offerco_${intentId}_${offer.id}` (`lib/offer-checkout.ts:777`), but each visit mints its own order and `fulfilOffer` puts that order's id in the subscription's metadata, so a second visit with the same SetupIntent sends different parameters under the same key and Stripe refuses it with an idempotency error. That is caught like any fulfilment failure (`failed`, `charge_failed`): nothing granted and no second subscription, which is what matters. `cancelUnstarted` still tolerates a subscription that is already cancelled (Stripe expires an `incomplete` one itself after about a day). The product path's key is `basesub_${intentId}` (`:1224`); a second visit finds the row `failed` and returns early (`:1079`), so `finalizeOrder` returns `"declined"` for a `failed` row too (ponytail: the rare "chosen price was archived" failure also reads as declined; today it reads "You're in"). The webhook never reaches either SetupIntent path (`app/api/webhooks/stripe/route.ts:53` routes only PaymentIntents carrying `offerId`). After the cancel, `invoice.payment_failed` and `customer.subscription.deleted` find no ownership row, so no dunning email (`subscriberFor`, `lib/subscription-emails.ts:28-34`) and no tag. The thank-you page is reached without `payment_intent`, so it neither re-finalizes nor fires the browser Purchase.

**Files:**
- Modify: `lib/checkout.ts` (new exports beside `orderIdForIntent` at `:761`; `fulfilOffer` `:841-897`; `finalizeOrder` `:1059`, `:1079`, `:1184-1228`), `lib/offer-checkout.ts:753-761`, `:839-869`, `app/(store)/checkout/complete/route.ts`, `app/(store)/checkout/thank-you/page.tsx`, `app/(store)/library/page.tsx` (`OFFER_STATUS`)
- Create: `lib/fulfil-offer.test.ts`, `lib/first-charge-declined.integration.test.ts`, `app/(store)/checkout/complete/route.test.ts`, `app/(store)/checkout/thank-you/page.test.tsx`
- Modify test: `app/(store)/library/page.test.tsx`

**Interfaces:**
- Produces, in `lib/checkout.ts`: `export class FirstChargeDeclined extends Error { readonly subscriptionId: string; readonly status: string }`; `export function subscriptionStarted(status: string): boolean` (true for `active`, `trialing`); a private `cancelUnstarted(subscriptionId: string): Promise<void>`; `finalizeOrder(intentId: string): Promise<"declined" | undefined>`.
- `completeOfferCheckout` gains the error key `"card_declined"`.

- [ ] **Step 1: Write `lib/fulfil-offer.test.ts`.** Unit, runs on CI. Mock `server-only`; `@/lib/stripe` → `{ stripe: () => ({ subscriptions: { create, cancel, retrieve } }) }`; `@/lib/supabase/server` → a client whose `from().select().eq().maybeSingle()` resolves `{ data: null }`; `@/lib/store` `getStoreName` → `"Greater Inside"`; `@/lib/stripe-catalog` `ensureStripeProduct` → `"prod_1"`; `@/lib/payment-plans-stripe` `scheduleInstalments` spy; `@/lib/trial-history` `recordTrialStart` spy (the rest from `orig`); `@/lib/attribution-names` `stripeAttributionWithNames` → `{}`. `beforeEach(vi.clearAllMocks)`.

```ts
const PLAN = { id: "o1", key: "founders", name: "Founders 2027", currency: "usd", billingType: "recurring",
  interval: "month", intervalCount: 1, trialDays: null, installments: 12, priceCents: 15000 } as Offer;
const sub = (status: string) => ({ id: "sub_1", status, trial_end: null,
  items: { data: [{ price: { id: "price_1", recurring: { interval: "month", interval_count: 1 } } }] } });
const buy = (offer: Offer = PLAN) =>
  fulfilOffer({ order: { id: "ord_1", stripeCustomerId: "cus_1" }, offer, paymentMethodId: "pm_1" });

describe("a first charge the bank declines", () => {
  it.each(["incomplete", "incomplete_expired"])("comes back %s: cancelled, and nothing after it runs", async (status) => {
    create.mockResolvedValueOnce(sub(status));
    await expect(buy()).rejects.toBeInstanceOf(FirstChargeDeclined);
    expect(cancel).toHaveBeenCalledWith("sub_1");
    expect(scheduleInstalments).not.toHaveBeenCalled();
  });
  it("still declines when Stripe has already cancelled it", async () => {
    create.mockResolvedValueOnce(sub("incomplete"));
    cancel.mockRejectedValueOnce(new Error("already canceled"));
    retrieve.mockResolvedValueOnce({ id: "sub_1", status: "canceled" });
    await expect(buy()).rejects.toBeInstanceOf(FirstChargeDeclined);
  });
  it("does not swallow a cancel that failed for another reason", async () => {
    create.mockResolvedValueOnce(sub("incomplete"));
    cancel.mockRejectedValueOnce(new Error("network"));
    retrieve.mockResolvedValueOnce({ id: "sub_1", status: "incomplete" });
    await expect(buy()).rejects.toThrow("network");
  });
  it.each(["active", "trialing"])("comes back %s: carries on exactly as before", async (status) => {
    create.mockResolvedValueOnce(sub(status));
    await expect(buy()).resolves.toEqual({ subscriptionId: "sub_1" });
    expect(cancel).not.toHaveBeenCalled();
    expect(scheduleInstalments).toHaveBeenCalledWith(expect.objectContaining({ id: "sub_1" }), 12);
  });
});
```

- [ ] **Step 2: Run it.** `npx vitest run lib/fulfil-offer.test.ts`. Expected: FAIL, `FirstChargeDeclined` is undefined.
- [ ] **Step 3: Implement the class, `subscriptionStarted`, `cancelUnstarted` and the check in `fulfilOffer`.** `cancelUnstarted` calls `subscriptions.cancel`; when that throws it retrieves the subscription and returns quietly if the status is `canceled` or `incomplete_expired`, else rethrows. The error's message names the subscription and its status (it is what /admin/errors shows).
- [ ] **Step 4: Run it.** Expected: PASS.
- [ ] **Step 5: Write `lib/first-charge-declined.integration.test.ts`.** In the style of `lib/offer-checkout-complete.integration.test.ts`: real database, `@/lib/stripe` mocked (`setupIntents.retrieve` → a succeeded SetupIntent with our metadata and `payment_method: { id: "pm_zz" }`, `customers.update`, `subscriptions.create` → `incomplete`, `subscriptions.cancel` and `.retrieve` spies). Mock `@/lib/visits` (`recordVisitStep` spy), `@/lib/tracking` (`trackPurchase`, `trackServerEvent` spies), `@/lib/email` (`sendEmail` spy), `@/lib/crm` (`sendCrmEvent` spy), and `trackOfferSale` inside `@/lib/checkout` as that file does. Fixture offer and product carry `stripe_product_id_test` so nothing creates a Stripe product. `canRun` as that file. Two describes:
  - Offer path, a recurring offer granting a `zz-` product:
    ```ts
    expect(await completeOfferCheckout(SETI)).toEqual({ ok: false, error: "card_declined" });
    // the row this visit minted
    expect(order.status).toBe("failed");
    expect(ownershipOf(userId)).toHaveLength(0);
    expect(itemsOf(order.id)).toHaveLength(0);
    expect(offerSalesReported).toHaveLength(0);
    expect(recordVisitStep).not.toHaveBeenCalledWith("purchase", expect.anything());
    expect(cancel).toHaveBeenCalledWith("sub_zz_declined");
    // a second visit, same SetupIntent: the second create rejects as Stripe does when one key
    // arrives with new parameters (an Error with type "StripeIdempotencyError")
    expect(await completeOfferCheckout(SETI)).toEqual({ ok: false, error: "charge_failed" });
    expect(create.mock.calls[1][1]).toEqual(create.mock.calls[0][1]);
    expect(ownershipOf(userId)).toHaveLength(0);
    ```
  - Product path, a `pending` order with `stripe_setup_intent_id` on a `zz-` product whose recurring `product_prices` row the metadata names, and `bumpOfferId` set in the metadata:
    ```ts
    expect(await finalizeOrder(SETI_P)).toBe("declined");
    expect(order.status).toBe("failed");
    expect(ownershipOf(userId)).toHaveLength(0);
    expect(create).toHaveBeenCalledTimes(1); // the base only: the bump never ran
    for (const spy of [trackPurchase, trackServerEvent, sendEmail, sendCrmEvent]) expect(spy).not.toHaveBeenCalled();
    expect(await finalizeOrder(SETI_P)).toBe("declined"); // a second visit says the same
    ```
- [ ] **Step 6: Run it.** `npx vitest run lib/first-charge-declined.integration.test.ts`. Expected: FAIL, the offer path returns `charge_failed` and the product path returns `undefined` with an ownership row.
- [ ] **Step 7: Implement both sites.** `completeOfferCheckout`: set a `freshInsert` flag in the insert branch (`:753-761`) and move the `recordVisitStep` call to just after `fulfilOffer` returns, guarded by it; in the catch, after the existing `failed` update and `recordError`, add `if (e instanceof FirstChargeDeclined) return { ok: false, error: "card_declined" };` above the existing return, leaving `error: paid ? "grant_failed" : "charge_failed"` as written (`lib/bump-charge-failure.test.ts:203` pins it). `finalizeOrder`: the check after the create, and `if (order.status === "failed") return "declined";` just above the early return at `:1079`.
- [ ] **Step 8: Run it.** Expected: PASS.
- [ ] **Step 9: Write the buyer-facing tests.**
  - `app/(store)/checkout/complete/route.test.ts`: mock `@/lib/checkout` (`finalizeOrder`, `resolveOtoForOrder` spies), `@/lib/post-purchase`, `@/lib/supabase/server` (`auth.getUser` returns a user). `finalizeOrder` → `"declined"`: `GET(new Request("http://localhost/checkout/complete?setup_intent=seti_1&redirect_status=succeeded"))` has `Location` `/checkout/thank-you?declined=1` and `resolveOtoForOrder` is not called. Control, `finalizeOrder` → `undefined`: `Location` `/checkout/thank-you?payment_intent=seti_1&redirect_status=succeeded`.
  - `app/(store)/checkout/thank-you/page.test.tsx`, in the style of `app/(store)/library/page.test.tsx`: mock `@/app/(store)/checkout/actions`, `@/lib/view-as` (`viewer` → null), `@/lib/purchase-summary`, `@/lib/tracking-receipt`, `@/lib/env`. Rendered with `searchParams: Promise.resolve({ declined: "1" })`, the HTML contains `Your bank declined the charge` and `Nothing was taken and nothing was added. You can try again with another card.`, does not contain `You’re in`, and `confirmCheckout` is not called.
  - `app/(store)/library/page.test.tsx`, under "messages after a purchase": `render("card_declined")` contains `Your bank declined the charge, so nothing was taken and nothing was added. You can try again with another card.`
- [ ] **Step 10: Run them.** `npx vitest run 'app/(store)/checkout' 'app/(store)/library'`. Expected: FAIL on the three new cases.
- [ ] **Step 11: Implement.** The route keeps `finalizeOrder`'s result inside its try; after the sign-in block, a `"declined"` result returns `go("/checkout/thank-you?declined=1")` before the upsell lookup. The thank-you page takes `declined?: string` and renders, before every other branch, a heading `Your bank declined the charge`, the sentence above, and a link `Back to the store` to `/`. `OFFER_STATUS.card_declined` holds the library sentence.
- [ ] **Step 12: Run the neighbours.** `npx vitest run lib/fulfil-offer.test.ts lib/first-charge-declined.integration.test.ts lib/offer-checkout-complete.integration.test.ts lib/payment-plan.integration.test.ts lib/product-recurring.integration.test.ts lib/bump-charge-failure.test.ts lib/thank-you-messaging.test.ts app/api/webhooks/stripe/route.test.ts`. Expected: PASS. Then the full suite and `npx tsc --noEmit` per Global Constraints.
- [ ] **Step 13: Commit.** `git commit -m "A declined first charge cancels the subscription and sells nothing"`

### Task 2: The model: two columns, their rules, and the row that carries them

**Files:**
- Create: `supabase/migrations/0101_fixed_term_price.sql`, `lib/fixed-term-price-migration.test.ts`, `lib/fixed-term-price.integration.test.ts`
- Modify: `lib/offer-prices.ts` (`OfferPrice`, `newOfferPrice`, new `priceRow`), `lib/payment-plans.ts` (new `endsWithTerm`), `lib/types.ts` (`Offer`), `lib/offers.ts` (`offerAtPrice`, `PriceFields`), `lib/store.ts` (`OFFER_COLUMNS` `:63-69`, `hydrateOffer` `:78-91`), `lib/admin.ts` (`listOfferOptions` select `:117-118`, `savePrices` `:461-529`), `lib/prices-field.ts`, `docs/DATABASE.md`
- Test: `lib/prices-field.test.ts`, `lib/offer-prices.test.ts`, `lib/offers.test.ts`, `lib/payment-plans.test.ts`

**Interfaces:**
- Produces:
  - `OfferPrice.firstPaymentCents?: number | null` and `OfferPrice.accessEndsWithTerm?: boolean`; `newOfferPrice` sets `null` and `false`.
  - `Offer.firstPaymentCents?: number | null`, `Offer.accessEndsWithTerm?: boolean` (mirrored from the headline price by `hydrateOffer`, projected by `offerAtPrice`), `Offer.activecampaignTermEndedTagId?: string | null`.
  - `endsWithTerm(p: { billingType: string; installments?: number | null; accessEndsWithTerm?: boolean | null }): boolean` in `lib/payment-plans.ts`: `isPlan(p) && p.accessEndsWithTerm === true`.
  - `priceRow(p: OfferPrice, sortOrder: number, owner: "offer" | "product"): Record<string, unknown>` in `lib/offer-prices.ts`: the columns `savePrices` writes, minus the owner id.
  - Columns: `offer_prices.first_payment_cents integer`, `offer_prices.access_ends_with_term boolean not null default false`, `offers.activecampaign_term_ended_tag_id text`, `subscriptions.access_ends_with_term boolean not null default false`, `subscriptions.ended_reason text`.

- [ ] **Step 1: Write `lib/fixed-term-price-migration.test.ts`** in the style of `lib/payment-plans-migration.test.ts`: `0101` appears once in `supabase/migrations`; the SQL contains `constraint offer_prices_first_payment`, `first_payment_cents is null or (billing_type = 'recurring' and first_payment_cents > price_cents)`, `constraint offer_prices_term_needs_count`, `not access_ends_with_term or installments is not null`, `activecampaign_term_ended_tag_id text`, `ended_reason text`; it does not contain `product_prices`; it ends with `notify pgrst, 'reload schema';`.
- [ ] **Step 2: Run it.** Expected: FAIL, file not found.
- [ ] **Step 3: Write the migration.** A header saying what and why with the spec path, as `0100_viewer_role.sql` does, then:

```sql
alter table offer_prices
  add column if not exists first_payment_cents integer,
  add column if not exists access_ends_with_term boolean not null default false;
alter table offer_prices add constraint offer_prices_first_payment
  check (first_payment_cents is null or (billing_type = 'recurring' and first_payment_cents > price_cents));
alter table offer_prices add constraint offer_prices_term_needs_count
  check (not access_ends_with_term or installments is not null);
alter table offers add column if not exists activecampaign_term_ended_tag_id text;
alter table subscriptions
  add column if not exists access_ends_with_term boolean not null default false,
  add column if not exists ended_reason text;
```
  A `comment on column` for each of the five, then `notify pgrst, 'reload schema';`.
- [ ] **Step 4: Run the source test, then apply locally.** `psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/migrations/0101_fixed_term_price.sql`. Expected: PASS; then `ALTER TABLE` lines, `COMMENT` lines, `NOTIFY`.
- [ ] **Step 5: Write the failing unit tests.** With `const FOUNDERS: OfferPrice = { ...newOfferPrice("f"), billingType: "recurring", interval: "month", installments: 12, priceCents: 15000, firstPaymentCents: 150000, accessEndsWithTerm: true }`:
  - `lib/prices-field.test.ts`, a describe "a first payment and a term through the save": the Founders fields survive the parse; both default to `null` and `false`; refused: a first payment equal to the price (15000 on 15000), a first payment on a one-off, a first payment with no `installments`, a first payment with `trialDays: 7`, `accessEndsWithTerm: true` with no `installments`.
  - `lib/offer-prices.test.ts`: `priceRow(FOUNDERS, 0, "offer")` matches `{ installments: 12, price_cents: 15000, first_payment_cents: 150000, access_ends_with_term: true, sort_order: 0 }`; `priceRow(FOUNDERS, 0, "product")` has neither `first_payment_cents` nor `access_ends_with_term` as a property; a one-time price's offer row has `first_payment_cents: null, access_ends_with_term: false`.
  - `lib/offers.test.ts`: `offerAtPrice(offer, FOUNDERS)` has `firstPaymentCents: 150000, accessEndsWithTerm: true, installments: 12, priceCents: 15000`.
  - `lib/payment-plans.test.ts`: `endsWithTerm` is true for `{ billingType: "recurring", installments: 12, accessEndsWithTerm: true }`, false with `accessEndsWithTerm: false`, false with `installments: null`, false for `one_time`.
- [ ] **Step 6: Run them.** `npx vitest run lib/prices-field.test.ts lib/offer-prices.test.ts lib/offers.test.ts lib/payment-plans.test.ts`. Expected: FAIL, the new fields are dropped and `priceRow`/`endsWithTerm` are not exported.
- [ ] **Step 7: Implement.** `pricesField` gains `firstPaymentCents: z.coerce.number().int().min(0).nullable().default(null)` and `accessEndsWithTerm: z.boolean().default(false)`, and one `.refine` per refusal, each message plain. The trial and the missing-count refusals are the editor's alone, as the spec puts the trial one: say so in a comment on each, since the file's header claims every rule is also a CHECK. `priceRow` is the row now built inline at `lib/admin.ts:493-505`; the two columns only for `"offer"`, and only on a recurring row. `savePrices` uses it, reads the two columns back for offers only (the select at `:474` is per owner), and counts a change to either as a reprice in the guard at `:508-514`. `hydrateOffer` mirrors both the way it mirrors `installments`. `offerAtPrice` and `PriceFields` copy both. `OFFER_COLUMNS` and the `listOfferOptions` embed list both columns in `offer_prices(...)`; `OFFER_COLUMNS` also lists `activecampaign_term_ended_tag_id`.
- [ ] **Step 8: Run them.** Expected: PASS.
- [ ] **Step 9: Write `lib/fixed-term-price.integration.test.ts`.** `canRun = !!process.env.SUPABASE_SERVICE_ROLE_KEY`. A `zz-` offer (grant type product, a `zz-` product) and direct inserts into `offer_prices`:
  - allowed: the Founders row; a first payment with `access_ends_with_term` false and `installments` 12; a plain monthly row with neither column given (reads back `null` and `false`).
  - refused with `error.code === "23514"`: `first_payment_cents` 150000 on `one_time`; 15000 on a 15000 price; 10000 on a 15000 price; `access_ends_with_term` true with `installments` null.
  - `getOffer(id)` for the Founders offer: `prices[0]` has `firstPaymentCents: 150000, accessEndsWithTerm: true`, and the offer itself has `firstPaymentCents: 150000, accessEndsWithTerm: true, installments: 12`.
  - `savePrices(zzProductId, [FOUNDERS], "product")` resolves (the product table has no such columns, so nothing may be sent).
- [ ] **Step 10: Run it.** Expected: PASS against the local store (migration applied in Step 4). Comment out the Step 7 `OFFER_COLUMNS` change once to see the read-back case fail, then restore it.
- [ ] **Step 11: Add the 0101 entry to `docs/DATABASE.md`** after "Read-only access", in its style: the two price columns and their CHECKs, the tag, the two `subscriptions` columns and who writes each (`subscriptionRowFrom`, `markTermEnded`), and "apply before the image that reads them".
- [ ] **Step 12: Commit.** `git commit -m "A price can carry a first payment and end access with its term: the model"`

### Task 3: The editor: two settings on an offer's plan, and the term-ended tag

**Files:**
- Modify: `components/admin/offer-price-fields.tsx`, `components/admin/offer-form.tsx` (`<OfferPriceFields>` at `:376`, tag section `:630-680`), `app/admin/offers/actions.ts` (schema `:101-120`, input `:266-268`), `lib/admin.ts` (`OfferInput` `:274-275`, `toOfferRow` `:367-369`)
- Test: `components/admin/offer-price-fields.test.tsx`, `components/admin/offer-tag-fields.test.tsx`, `app/admin/offers/offer-prices-save.test.ts`, `lib/fixed-term-price.integration.test.ts`

**Interfaces:**
- Consumes: `OfferPrice.firstPaymentCents`, `OfferPrice.accessEndsWithTerm`, `endsWithTerm` (Task 2).
- Produces: `OfferPriceFields` prop `termSettings?: boolean` (default false; only the offer form passes it); form field and `OfferInput` key `activecampaignTermEndedTagId`.

- [ ] **Step 1: Write the failing tests.**
  - `offer-price-fields.test.tsx`: rendered with `termSettings` and a 12-instalment monthly price at 15000, typing `1500` into `input[aria-label="First payment"]` and ticking `input[aria-label="Access ends with the term"]` posts `{ installments: 12, firstPaymentCents: 150000, accessEndsWithTerm: true }`; switching Bills to `month` then posts `{ installments: null, firstPaymentCents: null, accessEndsWithTerm: false }`; the free-days input is disabled while a first payment is set. Rendered without `termSettings`, as `components/admin/product-form.tsx:472` renders it, a plan shows neither input.
  - `offer-tag-fields.test.tsx`: `input[name="activecampaignTermEndedTagId"]` is present when a price has `installments: 12, accessEndsWithTerm: true`, absent for an ordinary monthly price.
  - `offer-prices-save.test.ts`: posting `activecampaignTermEndedTagId: "303"` reaches `updateOffer` with `activecampaignTermEndedTagId: "303"`; posting `"term ended"` returns an error containing `Term-ended tag ID must be the numeric id from ActiveCampaign`.
  - `lib/fixed-term-price.integration.test.ts`: `createOffer` with a minimal `OfferInput` (grant type product, the `zz-` product, `prices: [FOUNDERS]`, `activecampaignTermEndedTagId: "303"`) stores `activecampaign_term_ended_tag_id = '303'` and one `offer_prices` row with `first_payment_cents` 150000.
- [ ] **Step 2: Run them.** `npx vitest run components/admin app/admin/offers lib/fixed-term-price.integration.test.ts`. Expected: FAIL on the new cases.
- [ ] **Step 3: Implement.** In `OfferPriceFields`, when `termSettings` and the row is a plan, a "First payment" number input in dollars (blank means none, placeholder `same as the rest`) and a checkbox labelled `Access ends after the last payment`, with the aria-labels above. The `one_time` and plain-interval branches of the Bills `onChange` (`:183-199`) also set `firstPaymentCents: null, accessEndsWithTerm: false`. `offer-form.tsx` passes `termSettings`, computes `hasTerm = prices.some(endsWithTerm)` beside `hasTrial` (`:61`), and shows a "Term ended tag ID" field when `hasTerm`, hint: `Applied when the last payment's period ends with every payment in. The buyer tag comes off; the Cancelled tag is left alone.` The action validates it with the same digits rule as the other three; `toOfferRow` writes it.
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "The offer editor sets a first payment, a term and the term-ended tag"`

### Task 4: Charging: the first payment on the button and on the first invoice

**Files:**
- Modify: `lib/offers.ts` (`immediateChargeCents` `:110-118`), `lib/offer-prices.ts` (`chargeNowCents` `:148-152`), `lib/checkout.ts` (`fulfilOffer` `:841-887`), `lib/offer-checkout.ts` (`previewOfferCoupon` `:110`, `startOfferCheckout` `:205`), `components/checkout/offer-checkout-form.tsx` (`choosePrice` around `:219-230`, classic code block `:671-735`, slot value `:518`)
- Create: `lib/first-payment-codes.test.ts`, `components/checkout/offer-first-payment.test.tsx`
- Test: `lib/offers.test.ts`, `lib/offer-prices.test.ts`, `lib/fulfil-offer.test.ts`

**Interfaces:**
- Consumes: `Offer.firstPaymentCents`, `endsWithTerm` (Task 2); `fulfilOffer` test scaffolding (Task 1).
- Produces: `immediateChargeCents(offer: { billingType; priceCents; trialDays; firstPaymentCents?: number | null }): number` and `chargeNowCents(price: OfferPrice): number`, both returning the first payment when there is one and no trial; subscription metadata `term: "ends"`; the refusal text `Codes can’t be used with this price.`

- [ ] **Step 1: Write the failing tests.**
  - `lib/offers.test.ts` and `lib/offer-prices.test.ts`, the same shapes through both functions: one-time 4700 → 4700; monthly 2900 → 2900; monthly 2900 with 7 free days → 0; plan 3 × 90000 → 90000; Founders → 150000; the $1,650 row → 165000; a first payment with 7 free days (the editor refuses it) → 0.
  - `lib/fulfil-offer.test.ts`, with `FOUNDERS = { ...PLAN, firstPaymentCents: 150000, accessEndsWithTerm: true }`:
    ```ts
    it.each([[150000, 135000], [165000, 150000]])("a first payment of %i bills %i more on the first invoice", async (first, extra) => {
      create.mockResolvedValueOnce(sub("active"));
      await buy({ ...FOUNDERS, firstPaymentCents: first } as Offer);
      const [body] = create.mock.calls[0];
      expect(body.add_invoice_items).toEqual([{ price_data: { currency: "usd", product: "prod_1", unit_amount: extra }, quantity: 1 }]);
      expect(body.metadata).toMatchObject({ installments: "12", term: "ends" });
      expect(scheduleInstalments).toHaveBeenCalledWith(expect.objectContaining({ id: "sub_1" }), 12);
    });
    it("sends none of it for an ordinary plan", async () => {
      create.mockResolvedValueOnce(sub("active"));
      await buy(PLAN);
      const [body] = create.mock.calls[0];
      expect(body).not.toHaveProperty("add_invoice_items");
      expect(body.metadata.term).toBeUndefined();
      expect(body.metadata.installments).toBe("12");
    });
    it("a keep-access plan with a first payment gets the line and no term", async () => { /* accessEndsWithTerm: false: add_invoice_items present, metadata.term undefined */ });
    ```
  - `lib/first-payment-codes.test.ts`: mock `server-only`, `@/lib/store` (`getOffer` → a hydrated offer whose only price is Founders; `getStoreId`; `getStoreName`), `@/lib/trial-history` (`hasHadTrial` → false, `withoutTrial` and `offerAsSoldTo` → identity), `@/lib/coupons` (`resolveCoupon` spy), `@/lib/stripe` (`setupIntents.create` spy), `@/lib/checkout`, `@/lib/supabase/server`. `previewOfferCoupon({ offerId: "o1", code: "SAVE", priceChoice: 0 })` and `startOfferCheckout({ userId: "u1", email: "a@example.test", offerId: "o1", priceChoice: 0, couponCode: "SAVE" })` both equal `{ ok: false, error: "Codes can’t be used with this price." }`, with `resolveCoupon` and `setupIntents.create` never called. Control: the same preview on an ordinary 3-payment plan calls `resolveCoupon`.
  - `components/checkout/offer-first-payment.test.tsx`, in the style of `offer-price-switch.test.tsx`, prices `[FOUNDERS]`, `chosen={0}`, `offer.chargeNowCents` 150000: the "Due today" figure reads `$1,500`; there is no `Have a discount code?` button and no `input[aria-label="Discount code"]`. Control: an ordinary monthly price shows the button.
- [ ] **Step 2: Run them.** `npx vitest run lib/offers.test.ts lib/offer-prices.test.ts lib/fulfil-offer.test.ts lib/first-payment-codes.test.ts components/checkout/offer-first-payment.test.tsx`. Expected: FAIL on every new case.
- [ ] **Step 3: Implement.**
  - Both charge-now functions: `offer.firstPaymentCents ?? offer.priceCents` where they return `priceCents` for a recurring price; the trial branch stays first.
  - `fulfilOffer`: `const extra = immediateChargeCents(offer) - offer.priceCents;` and, when `extra > 0`, `add_invoice_items: [{ price_data: { currency: offer.currency, product: productId, unit_amount: extra }, quantity: 1 }]`. Deriving it from the button's own function means the first invoice always equals the button, with or without a trial. Metadata gains `...(endsWithTerm(offer) ? { term: "ends" } : {})` beside `installments`.
  - `previewOfferCoupon` refuses right after `offer` is resolved (`:110`); `startOfferCheckout` right after `priced` (`:205`), before any Stripe call.
  - The form: `const codesAllowed = !picked?.firstPaymentCents;`. The classic code block renders only when `codesAllowed`; the v2 slot value passes `showDiscountCode: false` in `design` when it is not; `choosePrice` drops an applied code (`setCoupon(null)`, `setCouponInput("")`, `setCouponError(null)`) instead of re-pricing it when the new price has a first payment.
- [ ] **Step 4: Run them.** Expected: PASS. Then `npx vitest run lib/offer-coupons.test.ts lib/bump.test.ts components/checkout` (their source assertions read `immediateChargeCents`). Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "A first payment is what the button says and what the first invoice takes"`

### Task 5: What a term price says before it is bought

**Files:**
- Modify: `lib/payment-plans.ts` (`planSentence` `:31-42`, new `termLength`), `lib/offer-prices.ts` (`priceLabel` `:107-113`, `priceTerms` `:130-145`, `priceSummary` `:161-173`), `lib/offer-terms.ts`, `lib/plan-money.ts`, `app/(store)/checkout/offer/page.tsx:202`
- Create: `lib/plan-money.test.ts`
- Test: `lib/payment-plans.test.ts`, `lib/offer-prices.test.ts`, `lib/offer-terms.test.ts`

**Interfaces:**
- Consumes: `endsWithTerm`, `OfferPrice.firstPaymentCents`, `OfferPrice.accessEndsWithTerm` (Task 2).
- Produces: `termLength(p: { installments: number; interval: string | null; intervalCount?: number | null }): { count: number; unit: string }` (12 monthly payments → `{ count: 12, unit: "month" }`; 6 every 2 months → `{ count: 12, unit: "month" }`); `planSentence(p: { installments; interval; intervalCount; trialDays; accessEndsWithTerm?: boolean }, amount: string, couponTrialDays: number | null = null, first: string | null = null): string`; `membershipTerms`'s offer argument gains optional `currency`, `firstPaymentCents`, `accessEndsWithTerm`.

- [ ] **Step 1: Write the failing tests.** `TERM = { installments: 12, interval: "month", intervalCount: 1, trialDays: null, accessEndsWithTerm: true }`.
  - `lib/payment-plans.test.ts`:
    ```ts
    it.each(["$1,500", "$1,650"])("a term whose first payment is %s", (first) => {
      expect(planSentence(TERM, "$150", null, first)).toBe(`${first} today, then 11 monthly payments of $150. 12 months of access.`);
    });
    it("a term with no first payment counts all twelve", () =>
      expect(planSentence(TERM, "$150")).toBe("12 monthly payments of $150. 12 months of access."));
    it("a keep-access plan with a first payment is still theirs at the end", () =>
      expect(planSentence({ ...TERM, accessEndsWithTerm: false }, "$150", null, "$1,500"))
        .toBe("$1,500 today, then 11 monthly payments of $150, then it's yours"));
    it("one payment after the first is one payment", () =>
      expect(planSentence({ ...TERM, installments: 2, accessEndsWithTerm: false }, "$150", null, "$300"))
        .toBe("$300 today, then 1 monthly payment of $150, then it's yours"));
    it("a term billed every 2 months says its length in months", () =>
      expect(planSentence({ ...TERM, installments: 6, intervalCount: 2 }, "$300", null, "$1,500"))
        .toBe("$1,500 today, then 5 payments of $300 every 2 months. 12 months of access."));
    ```
    The existing "what a plan says" cases stay as they are.
  - `lib/offer-prices.test.ts`: for first payments 150000 and 165000, `priceTerms(p, "usd")` and `priceSummary(p, "usd")` both equal `` `${first} today, then 11 monthly payments of $150. 12 months of access.` `` and `priceLabel(p, "usd")` equals `` `${first} + 11 × $150` ``. A 3 × $199 keep-access plan still reads `3 × $199 monthly ($597 total)` and `3 monthly payments of $199, then it's yours`.
  - `lib/offer-terms.test.ts`: `membershipTerms({ billingType: "recurring", interval: "month", intervalCount: 1, trialDays: null, installments: 12, firstPaymentCents: 150000, accessEndsWithTerm: true, currency: "usd" }, "$150")` equals `{ suffix: null, terms: "$1,500 today, then 11 monthly payments of $150. 12 months of access." }`.
  - `lib/plan-money.test.ts`: `planMoney({ currency: "usd", prices: [FOUNDERS] }).planLabel` is the same sentence; for a 3 × $900 plan it is still `3 monthly payments of $900`.
- [ ] **Step 2: Run them.** `npx vitest run lib/payment-plans.test.ts lib/offer-prices.test.ts lib/offer-terms.test.ts lib/plan-money.test.ts`. Expected: FAIL on the new cases.
- [ ] **Step 3: Implement.** `planSentence`: with `first`, the count is `installments - 1` and the body opens `${first} today, then`; "payment" is singular for one; a term closes with `. ${count} ${unit}s of access.` from `termLength`, anything else with `, then it's yours` as now; a trial still goes in front. `priceTerms` and `priceSummary` hand it `money(firstPaymentCents)` when set; `priceSummary` returns the head plus the sentence for a plan with a first payment or a term, as the spec's table says, and keeps its `3 × $199 monthly ($597 total)` form for any other plan. `priceLabel`: with a first payment, `${first} + ${installments - 1} × ${amount}`. `membershipTerms`: a first-payment plan gets `suffix: null` and the sentence. `planMoney`: a plan with a first payment or a term reads the sentence; a plain plan is unchanged. The checkout stage's headline figure (`app/(store)/checkout/offer/page.tsx:202`) quotes `ways[0].firstPaymentCents ?? ways[0].priceCents` (checked in the browser in Task 9).
- [ ] **Step 4: Run them.** Expected: PASS. Then `npx vitest run lib/payment-plan-end.test.ts components/checkout components/page` for the keep-access wording. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "A term price says what it charges today, what follows, and how long access lasts"`

### Task 6: When the term ends

**Files:**
- Modify: `lib/payment-plans.ts` (new `endedAs`), `lib/ac-tags.ts` (`LifecycleTags` `:172-179`, `lifecycleTagOps` `:214-231`, `lifecycleTagsFor` `:234-253`, `tagLifecycle` `:262-287`), `lib/subscription-sync.ts` (new `markTermEnded` beside `markPlanPaidOff` `:61-72`), `lib/checkout.ts` (`grantOfferOwnership` product branch `:1707-1728`), `app/api/webhooks/stripe/route.ts:95-98`, `lib/subscription-reconcile.ts` (`SubscriptionDrift`, `repairFor` `:53-56`, `stripeStatusOf` `:79-91`, `findSubscriptionDrift` `:150-177`, `repairSubscriptionDrift` `:197-220`)
- Create: `lib/term-ended.integration.test.ts`, `lib/term-drift.test.ts`
- Test: `lib/payment-plans.test.ts`, `lib/lifecycle-tags.test.ts`, `app/api/webhooks/stripe/route.test.ts`, `lib/subscription-reconcile.test.ts`

**Interfaces:**
- Consumes: `subscriptions.ended_reason`, `offers.activecampaign_term_ended_tag_id` (Task 2); the `term: "ends"` metadata (Task 4).
- Produces: `endedAs(paidOff: boolean, metadata: Record<string, string> | null | undefined): "paid_off" | "term_ended" | "canceled"`; `markTermEnded(stripeSubscriptionId: string): Promise<{ ended: number }>`; `LifecycleTags.termEnded?: string | null`; `lifecycleTagOps(tags, status: OwnershipStatus | "term_ended")` and `tagLifecycle` taking the same; `SubscriptionDrift.termEnded?: boolean`; `repairFor` returning `"leave" | "paid-off" | "term-ended" | "match-stripe"`; the product grant's ownership row carries `stripe_subscription_id` when the price ends access with its term (`endsWithTerm(offer)`), and only then.

Why the grant change: Founders 2027 grants a product, and `grantOfferOwnership`'s product branch writes no subscription id, so every reader keyed on it (this task's `markTermEnded`, `syncSubscriptionOwnership`, `markPlanPaidOff`, the repair) finds nothing. See "Spec conflicts found while planning", item 1, and its ruling: the id is recorded for a term price only, so no product-granting subscription or plan sold today changes behaviour.

- [ ] **Step 1: Write the failing unit tests.**
  - `lib/payment-plans.test.ts`: `endedAs(true, { installments: "12", term: "ends" })` is `"term_ended"`; `endedAs(true, { installments: "3" })` is `"paid_off"`; `endedAs(false, { installments: "12", term: "ends" })` is `"canceled"`; `endedAs(false, null)` is `"canceled"`.
  - `lib/lifecycle-tags.test.ts`, with `{ ...ALL, termEnded: "5" }`: `ops("term_ended")` equals `{ add: ["5"], remove: ["3"] }` and contains neither `"4"` (cancelled) nor `"2"` (trial); with `termEnded: null` it is `{ add: [], remove: ["3"] }`.
  - `app/api/webhooks/stripe/route.test.ts`: add `markTermEnded` to the `@/lib/subscription-sync` mock. `customer.subscription.deleted` with `metadata: { installments: "12", term: "ends" }` and twelve paid invoices (150000 then eleven 15000) calls `markTermEnded("sub_p")`, and neither `markPlanPaidOff` nor `syncSubscriptionOwnership`. The same with eleven paid calls `syncSubscriptionOwnership("sub_p", "canceled")` and not `markTermEnded`. The four existing plan cases stay green.
  - `lib/subscription-reconcile.test.ts`: `repairFor(drift({ ours: "active", theirs: "canceled", losingAccess: false, termEnded: true }))` is `"term-ended"`; the `paidOff` case still `"paid-off"`.
  - `lib/term-drift.test.ts`, mocking as `lib/drift-batch.test.ts` does, one ownership row `{ id: "own-1", user_id: "u1", offer_id: "o1", product_id: "p1", status: "active", stripe_subscription_id: "sub_t" }`, `subscriptions.retrieve` → `{ id: "sub_t", status: "canceled", metadata: { installments: "12", term: "ends" } }`, `invoices.list` → twelve paid, and `@/lib/subscription-sync` partly mocked (`markTermEnded`, `markPlanPaidOff` spies, the rest from `orig`), `@/lib/app-sync` and `@/lib/ac-tags` spies, the table's `update` a spy:
    ```ts
    expect((await findSubscriptionDrift()).drift).toEqual([
      expect.objectContaining({ subscriptionId: "sub_t", theirs: "canceled", termEnded: true, losingAccess: false }),
    ]);
    await repairSubscriptionDrift();
    expect(markTermEnded).toHaveBeenCalledWith("sub_t");
    expect(update).not.toHaveBeenCalled();
    expect(tagLifecycle).not.toHaveBeenCalled();
    ```
- [ ] **Step 2: Run them.** `npx vitest run lib/payment-plans.test.ts lib/lifecycle-tags.test.ts app/api/webhooks/stripe/route.test.ts lib/subscription-reconcile.test.ts lib/term-drift.test.ts`. Expected: FAIL on the new cases.
- [ ] **Step 3: Implement.** `endedAs` as tested. `lifecycleTagOps`: a `"term_ended"` case, `{ add: some(tags.termEnded ?? null), remove: some(tags.buyer) }`. `lifecycleTagsFor` reads `activecampaign_term_ended_tag_id`. The webhook: `const outcome = endedAs(await endedPlanIsPaidOff(sub), sub.metadata)` on a deletion; `paid_off` keeps `markPlanPaidOff`, `term_ended` calls `markTermEnded`, both `break`. `stripeStatusOf` returns `"term_ended"` the same way it returns `"paid_off"`; `findSubscriptionDrift` carries it as `theirs: "canceled"` plus `termEnded: true`, and still skips a row already `canceled`; `repairSubscriptionDrift` calls `markTermEnded` for `"term-ended"` and does nothing else for it.
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Write `lib/term-ended.integration.test.ts`.** `canRun = !!process.env.SUPABASE_SERVICE_ROLE_KEY`. Mock `@/lib/app-sync` (`pushOwnershipStateToApps` spy, the rest from `orig`) and `@/lib/activecampaign` (`tagContact` spy resolving `{ ok: true }`, `activeCampaignEnabled: () => true`). Fixtures: a `zz-` user with an email; a `zz-` offer granting the `zz-` product with `activecampaign_tag_id` "301", `activecampaign_cancelled_tag_id` "302", `activecampaign_term_ended_tag_id` "303"; a `subscriptions` row for `SUB = "sub_zz_term_<ts>"`.
  ```ts
  // a term price: the grant records the subscription it is paid by
  // (termOffer = productOffer at the Founders price: installments 12, accessEndsWithTerm true)
  await grantOfferOwnership(storeId, userId, termOffer, "grant", SUB);
  expect(row.stripe_subscription_id).toBe(SUB);
  // a keep-access plan on the same product is left as it is today
  await grantOfferOwnership(storeId, planUserId, { ...termOffer, accessEndsWithTerm: false }, "grant", SUB_PLAN);
  expect(planRow.stripe_subscription_id).toBeNull();
  await grantOfferOwnership(storeId, otherUserId, termOffer, "grant", null); // no subscription behind it
  expect(otherRow.stripe_subscription_id).toBeNull();
  // a re-purchase revives the cancelled row with the new subscription (insert one canceled first)
  expect(revivedRow).toMatchObject({ status: "active", stripe_subscription_id: SUB2 });

  tagContact.mockClear();
  expect(await markTermEnded(SUB)).toEqual({ ended: 1 });
  expect(row).toMatchObject({ status: "canceled", stripe_subscription_id: SUB });
  expect(pushOwnershipStateToApps).toHaveBeenCalledWith([row.id]);
  expect(tagContact).toHaveBeenCalledWith(expect.objectContaining({ tagIds: ["303"], removeTagIds: ["301"] }));
  expect(JSON.stringify(tagContact.mock.calls)).not.toContain('"302"');
  expect(subscriptionsRow.ended_reason).toBe("term");
  expect(await markTermEnded(SUB)).toEqual({ ended: 0 });
  expect(tagContact).toHaveBeenCalledTimes(1);
  ```
- [ ] **Step 6: Run it.** Expected: FAIL, `markTermEnded` is not exported and the product row has no subscription id.
- [ ] **Step 7: Implement.** The product branch of `grantOfferOwnership` writes `stripe_subscription_id: endsWithTerm(offer) ? subscriptionId : null` on insert and on revive. `markTermEnded`, modelled on `syncSubscriptionOwnership`: read the rows on the subscription, set them `canceled` (the id stays, unlike `markPlanPaidOff`), push the apps for all of them, tag each user whose row was not already `canceled` with `tagLifecycle({ userId, offerIds, status: "term_ended" })` inside a try/catch that logs, write `ended_reason = 'term'` on the `subscriptions` row, return the count that changed. No CRM event and no Cancelled tag. Circle: `syncCircleAccess` does not exist yet; the work that lands second adds the call here (Task 9 reminds the owner).
- [ ] **Step 8: Run it, and the neighbours.** `npx vitest run lib/term-ended.integration.test.ts lib/plan-paid-off.integration.test.ts lib/subscription-sync.integration.test.ts lib/offer-checkout-complete.integration.test.ts lib/drift-batch.test.ts`. Expected: PASS.
- [ ] **Step 9: Commit.** `git commit -m "A term that runs its course ends access, tells the apps and tags the end, not a cancellation"`

### Task 7: What a running and a finished term says after it is bought

**Files:**
- Modify: `lib/subscriptions.ts` (`SubscriptionRow` `:20-55`, `SubscriptionInsert` `:58-88`, `subscriptionRowFrom` `:108-156`, `rowOf` `:354-398`), `lib/member-money.ts` (`SubView` `:19-42`, `subView` `:120-173`, new `afterThat`), `lib/account-subscription.ts`, `app/admin/members/[id]/page.tsx:144`
- Create: `lib/fixed-term-end.test.ts`
- Test: `lib/subscriptions-view.test.ts`

**Interfaces:**
- Consumes: `subscriptions.access_ends_with_term`, `subscriptions.ended_reason` (Task 2), written by `subscriptionRowFrom` (here) and `markTermEnded` (Task 6); `termLength` (Task 5).
- Produces: `SubscriptionRow.accessEndsWithTerm?: boolean`, `SubscriptionRow.endedReason?: "term" | null`; `SubView.state` gains `"term ended"`; `SubView.accessEndsAt?: string | null`; `afterThat(s: SubView): string | null`.

- [ ] **Step 1: Write `lib/fixed-term-end.test.ts`** in the style of `lib/payment-plan-end.test.ts`. The row as the database holds a Founders sale (bought 20 Dec 2026):

```ts
const raw = (over: Record<string, unknown> = {}) => ({
  id: "row", stripe_subscription_id: "sub_f", stripe_customer_id: "cus_1", user_id: "u1", offer_id: "founders", product_id: "p1",
  status: "active", amount_cents: 15000, currency: "usd", interval: "month", interval_count: 1, installments: 12,
  access_ends_with_term: true, ended_reason: null, trial_start: null, trial_end: null,
  current_period_start: "2026-12-20T10:00:00+00:00", current_period_end: "2027-01-20T10:00:00+00:00",
  cancel_at_period_end: false, cancel_at: "2027-12-20T10:00:00+00:00", canceled_at: "2026-12-20T10:00:05+00:00", ended_at: null,
  paid_invoices: 1, paid_total_cents: 150000, first_paid_at: "2026-12-20T10:00:02+00:00", last_paid_at: "2026-12-20T10:00:02+00:00",
  livemode: true, started_at: "2026-12-20T10:00:00+00:00", next_charge_cents: 15000, next_charge_note: null, ...over,
});
const NOW = new Date("2026-12-21T09:00:00Z");
const LATER = new Date("2028-01-05T09:00:00Z");
const ENDED = { status: "canceled", paid_invoices: 12, paid_total_cents: 315000, ended_at: "2027-12-20T10:00:00+00:00" };
```
  Cases, each `it.each` over the $1,500 and $1,650 rows where the first payment shows (`paid_total_cents` 150000 or 165000):
  - `rowOf(raw())`: `cancelAt` null, `canceledAt` null, `planEndsAt` `"2027-12-20T10:00:00+00:00"`, `accessEndsWithTerm` true.
  - `subView(rowOf(raw()), "Founders 2027")`: `state` `"paying"`, `cancelsAt` null, `nextChargeAt` `"2027-01-20T10:00:00+00:00"`, `accessEndsAt` `"2027-12-20T10:00:00+00:00"`.
  - `memberSubscriptionLine(rowOf(raw()), NOW)` equals `{ state: "12-month access", detail: "1 of 12 paid, next payment 20 Jan 2027 for $150. Access until 20 Dec 2027", tone: "ok" }`.
  - The last month, `raw({ paid_invoices: 12, current_period_start: "2027-11-20T10:00:00+00:00", current_period_end: "2027-12-20T10:00:00+00:00", next_charge_cents: null })` at `new Date("2027-11-21T09:00:00Z")`: `subView` state `"paying"` with `nextChargeAt` null; the line is `{ state: "12-month access", detail: "12 of 12 paid. Access until 20 Dec", tone: "ok" }`.
  - Finished, `raw({ ...ENDED, ended_reason: "term" })`: state `"term ended"`; the line at `LATER` is `{ state: "Ended 20 Dec 2027", detail: null, tone: "ended" }`; `afterThat` is `"access ended 20 Dec 2027"`.
  - Finished before the webhook wrote the reason, `raw(ENDED)`: still `"term ended"`.
  - Stopped short: `raw({ status: "canceled", paid_invoices: 4, ended_at: "2027-04-20T10:00:00+00:00", cancel_at: "2027-04-20T10:00:00+00:00" })` is `"cancelled"`; `raw({ cancel_at_period_end: true, cancel_at: "2027-01-20T10:00:00+00:00" })` is `"cancelling"`.
  - `afterThat`: running term `"access ends 20 Dec 2027"`; a keep-access 3 × $900 plan `"keeps access; nothing to cancel"`, paid off `"paid in full, keeps access"`; an ordinary subscription `null`.
  - `billingOf(rowOf(raw())).cancelsAt` is null.
  - `subscriptionRowFrom` for a subscription with `metadata: { installments: "12", term: "ends" }`, one item at `unit_amount` 15000 monthly and one paid invoice of 150000, matches `{ access_ends_with_term: true, installments: 12, amount_cents: 15000, paid_invoices: 1, paid_total_cents: 150000 }`; without `term`, `access_ends_with_term` is false.
- [ ] **Step 2: Write the other failing cases.**
  - `lib/subscriptions-view.test.ts`: a finished term (`installments: 12, accessEndsWithTerm: true, status: "canceled", paidInvoices: 12, endedReason: "term", endedAt: at(-3)`) derives `state: "term ended"`, `chip: "ended"`, `endedAt: at(-3)`. A running term at payment 1 (`installments: 12, accessEndsWithTerm: true, paidInvoices: 1, amountCents: 15000, nextChargeCents: 15000`) gives `expectedCharges` of eleven charges, every one 15000, over a range that runs past its end.
- [ ] **Step 3: Run them.** `npx vitest run lib/fixed-term-end.test.ts lib/subscriptions-view.test.ts`. Expected: FAIL on the new cases.
- [ ] **Step 4: Implement.**
  - `subscriptionRowFrom` writes `access_ends_with_term: sub.metadata?.term === "ends"`. `rowOf` maps both columns, and counts `ended_reason === "term"` as the plan's own end, so a term's dates are never read as somebody leaving.
  - `subView`: a term is never `"paid off"`. It is `"term ended"` when `endedReason === "term"`, or when every payment is in and the subscription is no longer live; before that it falls through as now, so it is `"paying"`. `nextChargeAt` is null once every payment is in. `accessEndsAt` is `planEndsAt` for a term, else null.
  - `afterThat` holds the wording now inline at `app/admin/members/[id]/page.tsx:144`, plus the two term lines with `dateWithYear`; the page renders `After that` whenever it returns text. The pill needs no change: `"term ended"` is not in its bad-tone list, so it is quiet.
  - `memberSubscriptionLine`: a running term reads `${count}-${unit} access` from `termLength`, then the paid count, the next payment when there is one, and `Access until` with the line's own date rule; `"term ended"` reads `Ended ${date}` with no detail.
- [ ] **Step 5: Run them, and the plan screens that must not move.** `npx vitest run lib/fixed-term-end.test.ts lib/payment-plan-end.test.ts lib/account-subscription.test.ts lib/member-money.test.ts lib/subscriptions-view.test.ts lib/library-apps.test.ts lib/trials-view.test.ts`. Expected: PASS (the library's app cards are not touched and must not move).
- [ ] **Step 6: Commit.** `git commit -m "Every screen says when a term's access ends, and that it ended, never that it was cancelled"`

### Task 8: The whole thing against Stripe, in test mode

**Files:**
- Create: `lib/term-price-stripe.integration.test.ts`

**Interfaces:**
- Consumes: everything above. Helpers in the style of `lib/payment-plan.integration.test.ts` (`member`, `buy`, `afterAll` cleanup).

- [ ] **Step 1: Write it.** `canRun` as `lib/payment-plan.integration.test.ts`. A `zz-` offer granting a `zz-` product, one price: recurring, `interval` day, `interval_count` 1, `installments` 3, `price_cents` 100, `first_payment_cents` 300, `access_ends_with_term` true.
  - Bought with `pm_card_visa`: Stripe holds exactly one paid invoice, `amount_paid` 300; `sub.metadata` matches `{ installments: "3", term: "ends" }`; the schedule's `end_behavior` is `"cancel"` with one phase between 2.9 and 3.1 days long; `invoices.createPreview({ subscription })` has `amount_due` 100 (the next payment is the regular amount and the difference is not billed again); the order's `total_cents` is 300 and its one line's `amount_cents` 300; the ownership row has `stripe_subscription_id` equal to the subscription's id.
  - Bought with `pm_card_chargeCustomerFail` (attaches, then declines every charge): `completeOfferCheckout` returns `{ ok: false, error: "card_declined" }`; Stripe says the subscription is `canceled`; there is no ownership row.
- [ ] **Step 2: Run it.** `npx vitest run lib/term-price-stripe.integration.test.ts`. Expected: PASS (it exercises code already written; if a case fails, that is a defect in the task that owns it, fixed there with a failing unit test first).
- [ ] **Step 3: Commit.** `git commit -m "A term price, bought and declined, end to end in Stripe test mode"`

### Task 9: Ready for the owner's review

**Files:** none new, unless a review costs a round (then a `docs/lessons.md` entry in the same commit).

- [ ] **Step 1: Full suite.** `set -o pipefail; npx vitest run --exclude 'tmp-*/**' --exclude '.claude/**'; echo "exit $?"`. Expected: `exit 0`.
- [ ] **Step 2: As CI sees it.** Move `.env.local` to the scratchpad, run the same command, move it back. Expected: `exit 0`, with the integration suites skipped.
- [ ] **Step 3: Types.** `npx tsc --noEmit`. Expected: no errors outside `tmp-*`.
- [ ] **Step 4: Browser check, local, test mode.** A Founders-shaped price on a local offer: the sales page price card (`$1,500 + 11 × $150` and the sentence), the checkout stage figure `$1,500`, "Due today $1,500", no code link; after a test purchase, the account page line and the admin member page (`paying`, `access ends`).
- [ ] **Step 5: The spec's watched run, test mode.** With `stripe listen --forward-to localhost:3000/api/webhooks/stripe`, buy a 2-payment, daily term price with card 4242 and leave it. After the second day: the ownership row is `canceled`, the account page says `Ended <date>`, the admin page says `term ended`, `subscriptions.ended_reason` is `term`. The executor may start it; the owner reads the result if the session has ended.
- [ ] **Step 6: Hand the owner this list, and do none of it.**
  1. Task 1 needs no migration and can ship first. Deploy notice (`POST /api/deploy-notice`, bearer `CRON_SECRET`), wait the full 60 seconds, push, then `gh run list --branch main --limit 1`.
  2. For the rest: `ls supabase/migrations | tail -2` against what Circle has taken; apply `0101_fixed_term_price.sql` to production by hand (KVM-8 Supabase, credentials under "gi-membership" in `~/Documents/Projects/KVM8-CREDENTIALS.md`), then `notify pgrst, 'reload schema';`, and confirm the five columns with `\d offer_prices`, `\d offers`, `\d subscriptions`. Only then the deploy notice, the wait and the push.
  3. Set the Founders 2027 price: In instalments, 12, every 1 month, $150, first payment $1,500, access ends ticked. The editor's summary should read the spec's sentence.
  4. The term-ended tag's ActiveCampaign id (open with the owner) goes in the new field.
  5. Confirm the live Stripe endpoint still subscribes `customer.subscription.deleted` and `invoice.payment_failed`.
  6. Open the first Founders buyer's member page and account page the day it sells (lessons, 7 Dec 2026).
  7. Whichever of this and the Circle work merges second adds `syncCircleAccess(userId)` to `markTermEnded`.
  8. Still open: cancellation and refund rules; whether a keep-access plan on a product should also lose the product when it stops paying ("Spec conflicts" item 1).
- [ ] **Step 7: Run `/wrap`** for the card's work log and the vault.

---

## Decisions the spec did not settle

- A first payment needs a number of payments: the editor refuses one without `installments`, because no screen can describe "$1,500 today, then $150 a month" open-ended. The database CHECK stays as the spec wrote it.
- Short labels: `priceLabel` reads `$1,500 + 11 × $150`; the storefront tile keeps its regular figure with no suffix and carries the sentence as its terms; the checkout stage's figure is the first payment.
- A term in its last paid month is `paying` with no next payment, not `paid off`.
- The product checkout tells the buyer through `?declined=1`; the offer checkout through `card_declined`. Both say the bank declined. A decline still lands on /admin/errors through the existing catch, which counts declines at launch.
- For a bump or an upsell, a declined first charge fails the add-on, never the host order.
- `term_ended` is a fourth status in `lifecycleTagOps` rather than a second tagging function.
- "Term ended" is read from `ended_reason`, with the paid count as the fallback for the moment before the webhook writes it.

## Found in passing, not in this plan

- `lib/offer-checkout.ts:792-796` says a retry of the recurring path "hands back the SAME subscription". It cannot: each visit mints a new order and its id is in the create's metadata, so Stripe refuses the replayed key with an idempotency error. If the subscription was charged and the grant then failed, every retry answers `charge_failed`, whose copy says nothing was charged. Worth its own fix (key the metadata on the SetupIntent, or look the subscription up before creating one); Task 1 does not depend on it.

## Spec conflicts found while planning

1. **A product grant has no subscription to end.** Founders 2027 is "an offer that grants a product", but `grantOfferOwnership`'s product branch writes no `stripe_subscription_id` (`lib/checkout.ts:1707-1715` insert, `:1719-1724` revive), and every reader the spec relies on finds access by that column: `markPlanPaidOff` (`lib/subscription-sync.ts:63-67`), `syncSubscriptionOwnership` (`:97-107`), the repair (`lib/subscription-reconcile.ts:98-101`), the dunning email (`lib/subscription-emails.ts:28-32`), and the spec's own `markTermEnded`. As written, the term would end and nobody would lose access; "Leaving early ... the ordinary cancellation path" would not revoke the product either. The plan (Task 6) records the subscription id on the product grant. **Ruling (writer, 9 Dec 2026):** record the id only when the price ends access with its term. Founders 2027 then loses access at term end and on an early cancellation, as the spec says, and every other product-granting subscription or plan behaves exactly as it does today. What that leaves, for the owner to decide separately: a keep-access plan on a product that stops paying part-way still keeps the product, as it does today. Cost if this ruling is wrong: none for launch; the wider change is one line later.
2. **The library line cannot reach Founders members.** The spec cites `lib/library.ts` `endOf`, which serves app cards only (`listOwnedApps`, `lib/library.ts:92-199`, `endOf` at `:175-179`). A product grant shows a course card (`components/library/course-card.tsx`, fed by `coursesForUser`), which has no billing line. **Ruling (writer, 9 Dec 2026):** the library is left alone in this change. The app card's line would serve no offer that exists, and a course card has nowhere to put it; Founders members read the date on their account page. Cost if wrong: a member looks for the end date in the library and does not find it there.
3. **The first-payment line cannot be named "Founders 2027, first payment".** `add_invoice_items` takes no description in the pinned SDK (`node_modules/stripe/cjs/resources/Subscriptions.d.ts:1010-1043`, stripe 22.3.2); a line is named for its Stripe product. The plan bills the difference against the offer's own Stripe product, so Stripe's invoice shows "Founders 2027" at $150 and again at $1,350 in one $1,500 charge; the store's own receipt shows one $1,500 line. A separately named line needs a second Stripe product per offer.
4. **`rowOf` cannot know a running subscription is a term.** The spec carries `accessEndsWithTerm` on the row, but `subscriptions` (`supabase/migrations/0086_subscriptions.sql`, `lib/subscriptions.ts:108-156`) holds nothing that says so, and `ended_reason` exists only after the end. The plan adds `subscriptions.access_ends_with_term`, copied from the `term` metadata by `subscriptionRowFrom`. It is not in the spec's model table.
5. **The offer path has no tax calculation.** The spec lists "the tax calculation" among what follows `immediateChargeCents`; the offer subscription is created without `automatic_tax` (`lib/checkout.ts:843-887`, against the product's at `:1210`) and `startOfferCheckout` makes no Stripe tax call. Nothing to change.
