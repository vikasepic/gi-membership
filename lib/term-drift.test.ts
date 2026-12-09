import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * The nightly repair, when the term-end webhook was missed.
 *
 * Stripe reports a finished term as "canceled", the same as somebody leaving.
 * "Match Stripe" would mark it cancelled and send the Cancelled tag for a
 * member who paid every month and simply reached the end. The repair has to
 * end the term the way the webhook would have.
 */
vi.mock("server-only", () => ({}));

const state = vi.hoisted(() => ({ ours: "active", paid: 12, metadata: { installments: "12", term: "ends" } as Record<string, string> }));
const update = vi.fn();
vi.mock("@/lib/stripe", () => ({
  stripe: () => ({
    subscriptions: { retrieve: async () => ({ id: "sub_t", status: "canceled", metadata: state.metadata }) },
    invoices: { list: async () => ({ data: Array.from({ length: state.paid }, () => ({ status: "paid", amount_paid: 15000 })) }) },
  }),
}));
function table(name: string) {
  const data =
    name === "ownership"
      ? [{ id: "own-1", user_id: "u1", offer_id: "o1", product_id: "p1", status: state.ours, stripe_subscription_id: "sub_t" }]
      : name === "users"
        ? [{ id: "u1", email: "a@b.c" }]
        : name === "offers"
          ? [{ id: "o1", name: "Founders 2027" }]
          : [];
  const b: Record<string, unknown> = {};
  for (const m of ["select", "not", "in", "eq", "is"]) b[m] = () => b;
  b.update = (...args: unknown[]) => {
    update(name, ...args);
    return b;
  };
  b.then = (res: (v: { data: unknown[] }) => unknown) => Promise.resolve({ data }).then(res);
  return b;
}
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: () => ({ from: table }) }));
const markTermEnded = vi.fn(async () => ({ ended: 1 }));
const markPlanPaidOff = vi.fn(async () => ({ paidOff: 1 }));
vi.mock("@/lib/subscription-sync", async (orig) => ({
  ...(await orig<typeof import("@/lib/subscription-sync")>()),
  markTermEnded,
  markPlanPaidOff,
}));
const pushOwnershipStateToApps = vi.fn();
vi.mock("@/lib/app-sync", () => ({ pushOwnershipStateToApps }));
const tagLifecycle = vi.fn();
vi.mock("@/lib/ac-tags", () => ({ tagLifecycle }));

const { findSubscriptionDrift, repairSubscriptionDrift } = await import("@/lib/subscription-reconcile");

beforeEach(() => {
  vi.clearAllMocks();
  state.ours = "active";
  state.paid = 12;
  state.metadata = { installments: "12", term: "ends" };
});

describe("a term Stripe has ended while our row still says active", () => {
  it("is reported as a term that ended, not as somebody losing access they pay for", async () => {
    expect((await findSubscriptionDrift()).drift).toEqual([
      expect.objectContaining({ subscriptionId: "sub_t", theirs: "canceled", termEnded: true, losingAccess: false }),
    ]);
  });

  it("is repaired by ending the term: no status written by hand, no Cancelled tag", async () => {
    await repairSubscriptionDrift();
    expect(markTermEnded).toHaveBeenCalledWith("sub_t");
    expect(markPlanPaidOff).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(tagLifecycle).not.toHaveBeenCalled();
  });
});

describe("the neighbours it must not be confused with", () => {
  it("a term already ended in our records is not drift", async () => {
    state.ours = "canceled";
    expect((await findSubscriptionDrift()).drift).toEqual([]);
  });

  it("a term that stopped a payment short is matched to Stripe as a cancellation", async () => {
    state.paid = 11;
    await repairSubscriptionDrift();
    expect(markTermEnded).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith("ownership", { status: "canceled" });
    expect(tagLifecycle).toHaveBeenCalledWith(expect.objectContaining({ status: "canceled" }));
  });

  it("a keep-access plan with every payment in is still paid off", async () => {
    state.metadata = { installments: "12" };
    await repairSubscriptionDrift();
    expect(markPlanPaidOff).toHaveBeenCalledWith("sub_t");
    expect(markTermEnded).not.toHaveBeenCalled();
  });
});
