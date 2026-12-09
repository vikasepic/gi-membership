import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Offer } from "@/lib/types";

/**
 * A subscription whose first charge the bank declines.
 *
 * Stripe does not throw for it. `subscriptions.create` returns a subscription
 * in `incomplete`, and until 9 Dec 2026 nothing read that: the order was
 * written as paid, access was granted, the sale was reported, and the buyer
 * kept all of it until Stripe expired the subscription about a day later. At
 * $37 nobody noticed. The next thing sold this way takes $1,500 first.
 */

vi.mock("server-only", () => ({}));
const create = vi.fn();
const cancel = vi.fn();
const retrieve = vi.fn();
vi.mock("@/lib/stripe", () => ({
  stripe: () => ({ subscriptions: { create, cancel, retrieve } }),
  stripeMode: () => "test",
}));
// What was done, in the order it was done: the order of "fail the order" and
// "ask Stripe to cancel" is the thing one of the cases below is about.
const ops = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/supabase/server", () => ({
  createServiceClient: () => ({
    from: (table: string) => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }),
      update: (row: Record<string, unknown>) => ({
        eq: async () => {
          ops.push(`${table}.update:${JSON.stringify(row)}`);
          return { error: null };
        },
      }),
      insert: async () => {
        ops.push(`${table}.insert`);
        return { error: null };
      },
    }),
  }),
}));
vi.mock("@/lib/store", async (orig) => ({
  ...(await orig<typeof import("@/lib/store")>()),
  getStoreName: async () => "Greater Inside",
}));
vi.mock("@/lib/stripe-catalog", () => ({
  ensureStripeProduct: async () => "prod_1",
  ensureStripeProductForProduct: async () => "prod_p",
}));
const scheduleInstalments = vi.fn(async () => "sub_sched_1");
vi.mock("@/lib/payment-plans-stripe", () => ({ scheduleInstalments }));
vi.mock("@/lib/trial-history", async (orig) => ({
  ...(await orig<typeof import("@/lib/trial-history")>()),
  recordTrialStart: vi.fn(),
}));
vi.mock("@/lib/attribution-names", () => ({ stripeAttributionWithNames: async () => ({}) }));

const { fulfilOffer, FirstChargeDeclined, subscriptionStarted, failUnstartedOrder } = await import("@/lib/checkout");

beforeEach(() => {
  vi.clearAllMocks();
  ops.length = 0;
});

const PLAN = {
  id: "o1",
  key: "founders",
  name: "Founders 2027",
  currency: "usd",
  billingType: "recurring",
  interval: "month",
  intervalCount: 1,
  trialDays: null,
  installments: 12,
  priceCents: 15000,
} as Offer;
const sub = (status: string) => ({
  id: "sub_1",
  status,
  trial_end: null,
  items: { data: [{ price: { id: "price_1", recurring: { interval: "month", interval_count: 1 } } }] },
});
const buy = (offer: Offer = PLAN) =>
  fulfilOffer({ order: { id: "ord_1", stripeCustomerId: "cus_1" }, offer, paymentMethodId: "pm_1" });

describe("which statuses are a sale", () => {
  it("only a subscription Stripe has started", () => {
    expect(subscriptionStarted("active")).toBe(true);
    expect(subscriptionStarted("trialing")).toBe(true);
    for (const s of ["incomplete", "incomplete_expired", "past_due", "unpaid", "canceled", "paused", ""]) {
      expect(subscriptionStarted(s)).toBe(false);
    }
  });
});

describe("a first charge the bank declines", () => {
  it.each(["incomplete", "incomplete_expired"])("comes back %s: cancelled, and nothing after it runs", async (status) => {
    create.mockResolvedValueOnce(sub(status));
    await expect(buy()).rejects.toBeInstanceOf(FirstChargeDeclined);
    expect(cancel).toHaveBeenCalledWith("sub_1");
    expect(scheduleInstalments).not.toHaveBeenCalled();
  });

  it("says which subscription and what Stripe called it, for the Errors page", async () => {
    create.mockResolvedValueOnce(sub("incomplete"));
    const err = await buy().catch((e) => e);
    expect(err.subscriptionId).toBe("sub_1");
    expect(err.status).toBe("incomplete");
    expect(err.message).toContain("sub_1");
    expect(err.message).toContain("incomplete");
  });

  it("still declines when Stripe has already cancelled it", async () => {
    create.mockResolvedValueOnce(sub("incomplete"));
    cancel.mockRejectedValueOnce(new Error("already canceled"));
    retrieve.mockResolvedValueOnce({ id: "sub_1", status: "canceled" });
    await expect(buy()).rejects.toBeInstanceOf(FirstChargeDeclined);
  });

  it("does not swallow a cancel that failed for another reason", async () => {
    // A subscription left open would keep trying the card for a sale the
    // buyer was told did not happen.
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

describe("a price with a first payment", () => {
  const FOUNDERS = { ...PLAN, firstPaymentCents: 150000, accessEndsWithTerm: true } as Offer;

  it.each([
    [150000, 135000],
    [165000, 150000],
  ])("a first payment of %i bills %i more on the first invoice, in one charge", async (first, extra) => {
    create.mockResolvedValueOnce(sub("active"));
    await buy({ ...FOUNDERS, firstPaymentCents: first } as Offer);
    const [body] = create.mock.calls[0];
    // The regular $150 is the subscription's own item; the rest of the first
    // payment rides beside it on the first invoice only.
    expect(body.items[0].price_data.unit_amount).toBe(15000);
    expect(body.add_invoice_items).toEqual([
      { price_data: { currency: "usd", product: "prod_1", unit_amount: extra }, quantity: 1 },
    ]);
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

  it("a keep-access plan with a first payment gets the line and no term", async () => {
    create.mockResolvedValueOnce(sub("active"));
    await buy({ ...FOUNDERS, accessEndsWithTerm: false } as Offer);
    const [body] = create.mock.calls[0];
    expect(body.add_invoice_items).toHaveLength(1);
    expect(body.metadata.term).toBeUndefined();
  });

  it("a term with no first payment is stamped, with nothing extra billed", async () => {
    create.mockResolvedValueOnce(sub("active"));
    await buy({ ...PLAN, accessEndsWithTerm: true } as Offer);
    const [body] = create.mock.calls[0];
    expect(body).not.toHaveProperty("add_invoice_items");
    expect(body.metadata).toMatchObject({ installments: "12", term: "ends" });
  });
});

describe("failing a product order whose subscription never started", () => {
  // The product checkout marks the order paid before it creates the
  // subscription. Found in review: when the cancel itself failed, the throw
  // skipped the line that set the order failed, and the buyer was sent on to
  // "You're in" with an order booked as paid and nothing bought.
  const run = () => failUnstartedOrder("ord_1", { id: "sub_1", status: "incomplete" }, { intentId: "seti_1" });

  it("fails the order before it asks Stripe for anything", async () => {
    cancel.mockImplementationOnce(async () => {
      ops.push("stripe.cancel");
      return {};
    });
    await run();
    const failed = ops.indexOf('orders.update:{"status":"failed"}');
    expect(failed).toBeGreaterThan(-1);
    expect(ops.indexOf("stripe.cancel")).toBeGreaterThan(failed);
  });

  it("still fails the order, and does not throw, when the cancel cannot be made", async () => {
    cancel.mockRejectedValueOnce(new Error("network"));
    retrieve.mockRejectedValueOnce(new Error("network"));
    await expect(run()).resolves.toBeUndefined();
    expect(ops).toContain('orders.update:{"status":"failed"}');
  });
});
