import { describe, it, expect, vi, beforeEach } from "vitest";
import { newOfferPrice } from "@/lib/offer-prices";

/**
 * No coupon code on a price with a first payment.
 *
 * Two reasons (spec, "Codes and trials"). A code that carries free days
 * replaces the price's trial, so the button would say $0 while the first
 * payment still billed. And it is not established that a code's discount
 * survives the schedule rewriting the subscription's phases. Refused on the
 * server, before any Stripe call: the checkout hiding the field is a
 * convenience, not the rule.
 */
vi.mock("server-only", () => ({}));
const state = vi.hoisted(() => ({ prices: [] as Record<string, unknown>[] }));
const resolveCoupon = vi.fn(async () => ({ ok: false as const, error: "That code isn’t valid." }));
const setupCreate = vi.fn();
const piCreate = vi.fn();
vi.mock("@/lib/store", () => ({
  getOffer: async () => ({
    id: "o1",
    key: "founders",
    name: "Founders 2027",
    active: true,
    currency: "usd",
    grantType: "product",
    grantProductId: "p1",
    grantAppId: null,
    grantChannels: [],
    bumpOfferId: null,
    billingType: "recurring",
    interval: "month",
    intervalCount: 1,
    trialDays: null,
    priceCents: 15000,
    compareAtCents: null,
    ...state.prices[0],
    prices: state.prices,
  }),
  getStoreId: async () => "store-1",
  getStoreName: async () => "Greater Inside",
}));
vi.mock("@/lib/trial-history", () => ({
  hasHadTrial: async () => false,
  withoutTrial: <T,>(o: T) => o,
  offerAsSoldTo: async <T,>(o: T) => o,
}));
vi.mock("@/lib/coupons", () => ({ resolveCoupon, MIN_CHARGE_CENTS: 50 }));
vi.mock("@/lib/stripe", () => ({
  stripe: () => ({ setupIntents: { create: setupCreate }, paymentIntents: { create: piCreate } }),
  stripeMode: () => "test",
}));
vi.mock("@/lib/checkout", () => ({
  ownershipFor: async () => ({ productIds: new Set(), appIds: new Set(), appChannels: new Map() }),
  customerForUser: async () => "cus_1",
  visitorFor: async () => null,
  fulfilOffer: vi.fn(),
  fulfilBump: vi.fn(),
  grantOfferOwnership: vi.fn(),
  trackOfferSale: vi.fn(),
  FirstChargeDeclined: class extends Error {},
}));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: () => ({}) }));

const { previewOfferCoupon, startOfferCheckout } = await import("@/lib/offer-checkout");

const FOUNDERS = {
  ...newOfferPrice("f"),
  billingType: "recurring" as const,
  interval: "month" as const,
  installments: 12,
  priceCents: 15000,
  firstPaymentCents: 150000,
  accessEndsWithTerm: true,
};
const PLAN = { ...newOfferPrice("p"), billingType: "recurring" as const, interval: "month" as const, installments: 3, priceCents: 90000 };
const REFUSAL = { ok: false, error: "Codes can’t be used with this price." };

beforeEach(() => {
  vi.clearAllMocks();
  state.prices = [FOUNDERS];
});

describe("a code on a price with a first payment", () => {
  it("is refused at the preview, before the code is even looked up", async () => {
    expect(await previewOfferCoupon({ offerId: "o1", code: "SAVE", priceChoice: 0 })).toEqual(REFUSAL);
    expect(resolveCoupon).not.toHaveBeenCalled();
  });

  it("is refused at the preview when the first payment is the headline price, with no choice sent", async () => {
    expect(await previewOfferCoupon({ offerId: "o1", code: "SAVE" })).toEqual(REFUSAL);
    expect(resolveCoupon).not.toHaveBeenCalled();
  });

  it("is refused when the checkout starts, before Stripe is asked for anything", async () => {
    const res = await startOfferCheckout({ userId: "u1", email: "a@example.test", offerId: "o1", priceChoice: 0, couponCode: "SAVE" });
    expect(res).toEqual(REFUSAL);
    expect(resolveCoupon).not.toHaveBeenCalled();
    expect(setupCreate).not.toHaveBeenCalled();
    expect(piCreate).not.toHaveBeenCalled();
  });
});

describe("a code on an ordinary plan", () => {
  it("is still looked up as before", async () => {
    state.prices = [PLAN];
    await previewOfferCoupon({ offerId: "o1", code: "SAVE", priceChoice: 0 });
    expect(resolveCoupon).toHaveBeenCalledTimes(1);
  });
});
