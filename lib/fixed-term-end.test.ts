import { describe, it, expect, vi } from "vitest";
import type Stripe from "stripe";

vi.mock("server-only", () => ({}));
const { rowOf, subscriptionRowFrom } = await import("@/lib/subscriptions");
const { subView, afterThat } = await import("@/lib/member-money");
const { memberSubscriptionLine } = await import("@/lib/account-subscription");
const { billingOf } = await import("@/lib/app-billing");

/**
 * A fixed term, on every screen that describes it after it is bought.
 *
 * Founders 2027: $1,500 on 20 Dec 2026, then eleven payments of $150, and
 * access ends on 20 Dec 2027. It is not a payment plan (nothing is theirs to
 * keep at the end) and its end is not a cancellation (nobody left). The same
 * Stripe fields describe all three, which is how a plan came to read
 * "cancelling" on the day it was sold (7 Dec 2026); a term must not read as a
 * cancellation, and must not read as "paid off, yours to keep" either.
 */

// The row as the database holds a Founders sale, a day after it.
const raw = (over: Record<string, unknown> = {}) => ({
  id: "row",
  stripe_subscription_id: "sub_f",
  stripe_customer_id: "cus_1",
  user_id: "u1",
  offer_id: "founders",
  product_id: "p1",
  status: "active",
  amount_cents: 15000,
  currency: "usd",
  interval: "month",
  interval_count: 1,
  installments: 12,
  access_ends_with_term: true,
  ended_reason: null,
  trial_start: null,
  trial_end: null,
  current_period_start: "2026-12-20T10:00:00+00:00",
  current_period_end: "2027-01-20T10:00:00+00:00",
  cancel_at_period_end: false,
  cancel_at: "2027-12-20T10:00:00+00:00",
  canceled_at: "2026-12-20T10:00:05+00:00",
  ended_at: null,
  paid_invoices: 1,
  paid_total_cents: 150000,
  first_paid_at: "2026-12-20T10:00:02+00:00",
  last_paid_at: "2026-12-20T10:00:02+00:00",
  livemode: true,
  started_at: "2026-12-20T10:00:00+00:00",
  next_charge_cents: 15000,
  next_charge_note: null,
  ...over,
});
const NOW = new Date("2026-12-21T09:00:00Z");
const LAST_MONTH = new Date("2027-11-21T09:00:00Z");
const LATER = new Date("2028-01-05T09:00:00Z");
const END = "2027-12-20T10:00:00+00:00";
const ENDED = { status: "canceled", paid_invoices: 12, paid_total_cents: 315000, ended_at: END };
const lastMonth = () =>
  raw({
    paid_invoices: 12,
    paid_total_cents: 315000,
    current_period_start: "2027-11-20T10:00:00+00:00",
    current_period_end: END,
    next_charge_cents: null,
  });

describe("the row every screen reads", () => {
  it("carries no cancellation for a running term, the date access ends, and that it is a term", () => {
    const r = rowOf(raw());
    expect(r.cancelAt).toBeNull();
    expect(r.canceledAt).toBeNull();
    expect(r.planEndsAt).toBe(END);
    expect(r.accessEndsWithTerm).toBe(true);
  });

  it("an ordinary plan is not a term", () => {
    expect(rowOf(raw({ access_ends_with_term: false })).accessEndsWithTerm).toBe(false);
    expect(rowOf(raw({ access_ends_with_term: undefined })).accessEndsWithTerm).toBe(false);
  });

  it("carries the reason a finished term ended, and still no cancellation", () => {
    const r = rowOf(raw({ ...ENDED, ended_reason: "term" }));
    expect(r.endedReason).toBe("term");
    expect(r.canceledAt).toBeNull();
    expect(r.planEndsAt).toBe(END);
  });
});

describe("what the owner reads on the member page", () => {
  it.each([150000, 165000])("a running term (first payment %i) is paying, with a next payment and the day access ends", (first) => {
    const v = subView(rowOf(raw({ paid_total_cents: first })), "Founders 2027");
    expect(v.state).toBe("paying");
    expect(v.cancelsAt).toBeNull();
    expect(v.canceledAt).toBeNull();
    expect(v.nextChargeAt).toBe("2027-01-20T10:00:00+00:00");
    expect(v.accessEndsAt).toBe(END);
    expect(v.paidTotalCents).toBe(first);
    expect(afterThat(v)).toBe("access ends 20 Dec 2027");
  });

  it("the last paid month is still paying, with nothing more to charge: never 'paid off'", () => {
    const v = subView(rowOf(lastMonth()), "Founders 2027");
    expect(v.state).toBe("paying");
    expect(v.nextChargeAt).toBeNull();
    expect(v.accessEndsAt).toBe(END);
  });

  it("a finished term says so", () => {
    const v = subView(rowOf(raw({ ...ENDED, ended_reason: "term" })), "Founders 2027");
    expect(v.state).toBe("term ended");
    expect(afterThat(v)).toBe("access ended 20 Dec 2027");
  });

  it("and says so before the webhook has written the reason", () => {
    expect(subView(rowOf(raw(ENDED)), "Founders 2027").state).toBe("term ended");
  });

  it("a term stopped short is a cancellation like any other", () => {
    const gone = raw({ status: "canceled", paid_invoices: 4, ended_at: "2027-04-20T10:00:00+00:00", cancel_at: "2027-04-20T10:00:00+00:00" });
    expect(subView(rowOf(gone), "x").state).toBe("cancelled");
    const leaving = raw({ cancel_at_period_end: true, cancel_at: "2027-01-20T10:00:00+00:00" });
    expect(subView(rowOf(leaving), "x").state).toBe("cancelling");
  });

  it("a term the member cancelled early says when access ends, never that anything is kept", () => {
    // Found in review: cancel-at-period-end clears the term's own end date,
    // and the line fell through to "keeps access; nothing to cancel" beside a
    // pill reading "cancelling".
    const leaving = subView(rowOf(raw({ cancel_at_period_end: true, cancel_at: "2027-01-20T10:00:00+00:00" })), "x");
    expect(leaving.state).toBe("cancelling");
    expect(afterThat(leaving)).toBe("access ends 20 Jan 2027");
    const gone = subView(
      rowOf(raw({ status: "canceled", paid_invoices: 4, ended_at: "2027-04-20T10:00:00+00:00", cancel_at: "2027-04-20T10:00:00+00:00" })),
      "x",
    );
    expect(gone.state).toBe("cancelled");
    expect(afterThat(gone)).toBe("access ended 20 Apr 2027");
    for (const v of [leaving, gone]) expect(afterThat(v)).not.toContain("keeps");
  });

  it("a keep-access plan somebody stopped early does not promise they keep it", () => {
    const plan = { access_ends_with_term: false, installments: 3, amount_cents: 90000, paid_total_cents: 90000 };
    const leaving = subView(rowOf(raw({ ...plan, cancel_at_period_end: true, cancel_at: "2027-01-20T10:00:00+00:00" })), "x");
    expect(leaving.state).toBe("cancelling");
    expect(afterThat(leaving)).toBeNull();
    const gone = subView(rowOf(raw({ ...plan, status: "canceled", ended_at: "2027-01-20T10:00:00+00:00" })), "x");
    expect(afterThat(gone)).toBeNull();
  });

  it("says what happens after for each kind, and nothing for an ordinary subscription", () => {
    const plan = raw({ access_ends_with_term: false, installments: 3, amount_cents: 90000, paid_total_cents: 90000 });
    expect(afterThat(subView(rowOf(plan), "x"))).toBe("keeps access; nothing to cancel");
    expect(afterThat(subView(rowOf({ ...plan, paid_invoices: 3 }), "x"))).toBe("paid in full, keeps access");
    const ordinary = raw({ access_ends_with_term: false, installments: null, cancel_at: null, canceled_at: null });
    expect(afterThat(subView(rowOf(ordinary), "x"))).toBeNull();
  });
});

describe("what the buyer reads on their own account page", () => {
  it("a running term says how far along it is, the next payment, and the day access ends", () => {
    expect(memberSubscriptionLine(rowOf(raw()), NOW)).toEqual({
      state: "12-month access",
      detail: "1 of 12 paid, next payment 20 Jan 2027 for $150. Access until 20 Dec 2027",
      tone: "ok",
    });
  });

  it("the last paid month has no next payment to name", () => {
    expect(memberSubscriptionLine(rowOf(lastMonth()), LAST_MONTH)).toEqual({
      state: "12-month access",
      detail: "12 of 12 paid. Access until 20 Dec",
      tone: "ok",
    });
  });

  it("a finished term says when it ended, and not that anything was cancelled or kept", () => {
    const line = memberSubscriptionLine(rowOf(raw({ ...ENDED, ended_reason: "term" })), LATER);
    expect(line).toEqual({ state: "Ended 20 Dec 2027", detail: null, tone: "ended" });
  });

  it("never tells a term buyer it is theirs to keep", () => {
    for (const r of [raw(), lastMonth(), raw({ ...ENDED, ended_reason: "term" })]) {
      const line = memberSubscriptionLine(rowOf(r), LATER);
      expect(`${line.state} ${line.detail ?? ""}`).not.toMatch(/yours|Paid in full|Cancelled|Payment plan/);
    }
  });
});

describe("what a connected app is told", () => {
  it("does not change: a running term carries no cancellation", () => {
    const b = billingOf(rowOf(raw()));
    expect(b.cancelsAt).toBeNull();
    expect(b.canceledAt).toBeNull();
  });
});

describe("the row written from Stripe", () => {
  const sub = (metadata: Record<string, string>) =>
    ({
      id: "sub_f",
      status: "active",
      customer: "cus_1",
      currency: "usd",
      metadata,
      items: { data: [{ quantity: 1, price: { unit_amount: 15000, currency: "usd", recurring: { interval: "month", interval_count: 1 } } }] },
      start_date: 1797760800,
      created: 1797760800,
    }) as unknown as Stripe.Subscription;
  const link = { storeId: "st", userId: "u1", offerId: "founders", productId: "p1" };
  const paid = [{ status: "paid", amount_paid: 150000, created: 1797760802 }] as Stripe.Invoice[];

  it("marks a term from the subscription's own metadata", () => {
    expect(subscriptionRowFrom(sub({ installments: "12", term: "ends" }), paid, link)).toMatchObject({
      access_ends_with_term: true,
      installments: 12,
      amount_cents: 15000,
      paid_invoices: 1,
      paid_total_cents: 150000,
    });
  });

  it("and leaves an ordinary plan unmarked", () => {
    expect(subscriptionRowFrom(sub({ installments: "12" }), paid, link).access_ends_with_term).toBe(false);
  });
});
