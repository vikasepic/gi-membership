import { describe, it, expect, vi } from "vitest";
import type Stripe from "stripe";

vi.mock("server-only", () => ({}));
const { rowOf, chargesAgain } = await import("@/lib/subscriptions");
const { planRunsItsCourse, planPaidOff } = await import("@/lib/payment-plans");
const { subView } = await import("@/lib/member-money");
const { memberSubscriptionLine } = await import("@/lib/account-subscription");
const { billingOf } = await import("@/lib/app-billing");
const { dueForReminder } = await import("@/lib/trial-reminders");
const { firstChargeIsTheCheckouts } = await import("@/lib/renewals");

/**
 * A payment plan ending is not a cancellation.
 *
 * Seen 7 Dec 2026, on the first plan sold: $900 a month for three months. The
 * member page said "cancelling", "cancels in 89 days" and listed a Cancelled
 * event on the day she bought; her own account page said "Cancelled, access
 * until 6 Mar". Nobody had cancelled anything. Stripe has no "after three
 * payments": the schedule ends the subscription on a date, and that arrives as
 * a dated `cancel_at` with `canceled_at` stamped the moment it was set. Every
 * screen read those two fields as a person's decision.
 *
 * The same page said "Total paid $1,800, 2 payments" for one $900 charge. That
 * is the second half of this file: the first invoice booked as a renewal.
 */

// The row as the database holds it for that sale, a day after it.
const raw = (over: Record<string, unknown> = {}) => ({
  id: "row",
  stripe_subscription_id: "sub_plan",
  stripe_customer_id: "cus_1",
  user_id: "u1",
  offer_id: "btb",
  product_id: null,
  status: "active",
  amount_cents: 90000,
  currency: "usd",
  interval: "month",
  interval_count: 1,
  installments: 3,
  trial_start: null,
  trial_end: null,
  current_period_start: "2026-12-06T16:12:04+00:00",
  current_period_end: "2027-01-06T16:12:04+00:00",
  cancel_at_period_end: false,
  cancel_at: "2027-03-06T16:12:04+00:00",
  canceled_at: "2026-12-06T16:12:10+00:00",
  ended_at: null,
  paid_invoices: 1,
  paid_total_cents: 90000,
  first_paid_at: "2026-12-06T16:12:05+00:00",
  last_paid_at: "2026-12-06T16:12:05+00:00",
  livemode: true,
  started_at: "2026-12-06T16:12:04+00:00",
  next_charge_cents: 90000,
  next_charge_note: null,
  ...over,
});
const NOW = new Date("2026-12-07T09:00:00Z");

describe("which end dates are the plan's own", () => {
  it("a running plan's dated end is, because the schedule set it", () => {
    expect(planRunsItsCourse({ installments: 3, status: "active", cancelAt: "2027-03-06", cancelAtPeriodEnd: false })).toBe(true);
  });

  it("a person stopping a plan is not: that goes through cancel-at-period-end", () => {
    // lib/members.ts releases the schedule first, then sets the flag.
    expect(planRunsItsCourse({ installments: 3, status: "active", cancelAt: "2027-01-06", cancelAtPeriodEnd: true })).toBe(false);
  });

  it("an ordinary subscription with an end date is somebody leaving", () => {
    expect(planRunsItsCourse({ installments: null, status: "active", cancelAt: "2027-03-06", cancelAtPeriodEnd: false })).toBe(false);
  });

  it("a plan that has already ended is judged by its payments, not its dates", () => {
    expect(planRunsItsCourse({ installments: 3, status: "canceled", cancelAt: "2027-03-06", cancelAtPeriodEnd: false })).toBe(false);
    expect(planPaidOff({ installments: 3, paidInvoices: 3 })).toBe(true);
    expect(planPaidOff({ installments: 3, paidInvoices: 2 })).toBe(false);
    expect(planPaidOff({ installments: null, paidInvoices: 40 })).toBe(false);
  });
});

describe("the row every screen reads", () => {
  it("carries no cancellation for a plan running its course, and says when the plan ends", () => {
    const r = rowOf(raw());
    expect(r.cancelAt).toBeNull();
    expect(r.canceledAt).toBeNull();
    expect(r.planEndsAt).toBe("2027-03-06T16:12:04+00:00");
  });

  it("carries none for a plan that ended with every payment in", () => {
    const r = rowOf(raw({ status: "canceled", paid_invoices: 3, ended_at: "2027-03-06T16:12:04+00:00" }));
    expect(r.canceledAt).toBeNull();
    expect(r.cancelAt).toBeNull();
  });

  it("keeps the cancellation when a person stopped the plan early", () => {
    const stopping = rowOf(raw({ cancel_at_period_end: true, cancel_at: "2027-01-06T16:12:04+00:00" }));
    expect(stopping.cancelAt).toBe("2027-01-06T16:12:04+00:00");
    expect(stopping.canceledAt).toBe("2026-12-06T16:12:10+00:00");
    const gone = rowOf(raw({ status: "canceled", paid_invoices: 1, ended_at: "2026-12-20T00:00:00+00:00", canceled_at: "2026-12-20T00:00:00+00:00" }));
    expect(gone.canceledAt).toBe("2026-12-20T00:00:00+00:00");
  });

  it("leaves an ordinary subscription's dates alone", () => {
    const r = rowOf(raw({ installments: null }));
    expect(r.cancelAt).toBe("2027-03-06T16:12:04+00:00");
    expect(r.canceledAt).toBe("2026-12-06T16:12:10+00:00");
    expect(r.planEndsAt).toBeNull();
  });
});

describe("what the owner reads on the member page", () => {
  it("a running plan is paying, with a next payment and nothing about cancelling", () => {
    const v = subView(rowOf(raw()), "Book to Bestseller");
    expect(v.state).toBe("paying");
    expect(v.cancelsAt).toBeNull();
    expect(v.canceledAt).toBeNull();
    expect(v.nextChargeAt).toBe("2027-01-06T16:12:04+00:00");
  });

  it("the last payment in means paid off, while Stripe still has it open and after it has closed it", () => {
    const lastMonth = subView(rowOf(raw({ paid_invoices: 3, paid_total_cents: 270000 })), "Book to Bestseller");
    expect(lastMonth.state).toBe("paid off");
    expect(lastMonth.nextChargeAt).toBeNull();
    const closed = subView(rowOf(raw({ status: "canceled", paid_invoices: 3, ended_at: "2027-03-06T16:12:04+00:00" })), "Book to Bestseller");
    expect(closed.state).toBe("paid off");
  });

  it("a plan somebody stopped short is still a cancellation", () => {
    expect(subView(rowOf(raw({ cancel_at_period_end: true, cancel_at: "2027-01-06T16:12:04+00:00" })), "x").state).toBe("cancelling");
    expect(subView(rowOf(raw({ status: "canceled", ended_at: "2026-12-20T00:00:00+00:00" })), "x").state).toBe("cancelled");
  });
});

describe("what the buyer reads on their own account page", () => {
  it("a running plan says how far along it is and when the next payment is, never 'Cancelled'", () => {
    const line = memberSubscriptionLine(rowOf(raw()), NOW);
    expect(line.state).toBe("Payment plan");
    expect(line.detail).toBe("1 of 3 paid, next payment 6 Jan 2027 for $900");
    expect(line.tone).toBe("ok");
  });

  it("a finished plan says paid in full, and nothing about access ending", () => {
    const line = memberSubscriptionLine(rowOf(raw({ status: "canceled", paid_invoices: 3, ended_at: "2027-03-06T16:12:04+00:00" })), NOW);
    expect(line).toEqual({ state: "Paid in full", detail: "3 payments, yours to keep", tone: "ok" });
  });
});

describe("what a connected app is told", () => {
  it("a running plan has a next payment and no end of access", () => {
    const b = billingOf(rowOf(raw()));
    expect(b.cancelsAt).toBeNull();
    expect(b.canceledAt).toBeNull();
    expect(b.cancelAtPeriodEnd).toBe(false);
    expect(b.nextPaymentAt).toBe("2027-01-06T16:12:04.000Z");
  });
});

describe("the trial reminder", () => {
  it("still goes to someone on a plan's free trial: their card will be charged", () => {
    const at = (h: number) => new Date(NOW.getTime() + h * 3600_000).toISOString();
    const plan = { stripeSubscriptionId: "s", trialEnd: at(24), status: "trialing", cancelAt: at(24 * 97), cancelAtPeriodEnd: false, paidInvoices: 0, reminderSentAt: null, installments: 3 };
    expect(dueForReminder([plan], NOW)).toHaveLength(1);
    expect(dueForReminder([{ ...plan, installments: null }], NOW)).toHaveLength(0);
  });
});

describe("whether Stripe will charge again", () => {
  const sub = (over: Record<string, unknown>) =>
    ({ status: "active", cancel_at_period_end: false, cancel_at: null, metadata: {}, ...over }) as unknown as Stripe.Subscription;

  it("a plan with payments left does, though it carries an end date", () => {
    expect(chargesAgain(sub({ cancel_at: 1804349524, metadata: { installments: "3" } }), 1)).toBe(true);
  });

  it("a plan in its last month does not", () => {
    expect(chargesAgain(sub({ cancel_at: 1804349524, metadata: { installments: "3" } }), 3)).toBe(false);
  });

  it("a subscription set to end does not, and one that is not does", () => {
    expect(chargesAgain(sub({ cancel_at: 1804349524 }), 1)).toBe(false);
    expect(chargesAgain(sub({ cancel_at_period_end: true }), 1)).toBe(false);
    expect(chargesAgain(sub({}), 1)).toBe(true);
    expect(chargesAgain(sub({ status: "canceled" }), 1)).toBe(false);
  });
});

describe("the checkout's own invoice", () => {
  // Stripe copies the subscription's metadata onto each invoice. The checkout
  // writes store_created there when it makes the subscription.
  const invoice = (meta: Record<string, string> | null, shape: "parent" | "root" = "parent") =>
    (shape === "parent"
      ? { billing_reason: "subscription_create", parent: { subscription_details: { metadata: meta } } }
      : { billing_reason: "subscription_create", subscription_details: { metadata: meta } }) as unknown as Stripe.Invoice;

  it("is known by the mark the checkout left, not by whether the order has been written yet", () => {
    // The race on 6 Dec 2026: Stripe's "invoice paid" arrived two seconds
    // before the checkout wrote the order line. Nothing tied the subscription
    // to an order yet, so the sale's own $900 was booked again as a renewal.
    expect(firstChargeIsTheCheckouts(invoice({ store_created: "true", orderId: "o1", installments: "3" }))).toBe(true);
    expect(firstChargeIsTheCheckouts(invoice({ store_created: "true" }, "root"))).toBe(true);
  });

  it("is not claimed for a subscription an app started, which has no order of ours", () => {
    expect(firstChargeIsTheCheckouts(invoice({ app: "gi-funnel" }))).toBe(false);
    expect(firstChargeIsTheCheckouts(invoice(null))).toBe(false);
  });
});
