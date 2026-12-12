// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { ReactNode } from "react";

/**
 * A struck price on the checkout's ways to pay (12 Dec 2026): Founders 2027's
 * Pay in full shows $4,500 struck and "Save $1,500". Only where the old price
 * is above what is charged today.
 */
vi.mock("@/app/(store)/checkout/offer/actions", () => ({ startOffer: vi.fn(), previewOfferCouponAction: vi.fn() }));
vi.mock("@stripe/stripe-js", () => ({ loadStripe: () => Promise.resolve(null) }));
vi.mock("@stripe/react-stripe-js", () => ({
  Elements: ({ children }: { children: ReactNode }) => children,
  PaymentElement: () => null,
  useStripe: () => ({}),
  useElements: () => ({ update: async () => {} }),
}));

import { OfferCheckoutForm } from "@/components/checkout/offer-checkout-form";
import { compareFor, type OfferPrice } from "@/lib/offer-prices";

const payInFull: OfferPrice = { id: "full", label: "Pay in full", billingType: "one_time", interval: null, intervalCount: 1, trialDays: null, installments: null, priceCents: 300000, compareAtCents: 450000, accessMonths: 12, archived: false };
const plan: OfferPrice = { id: "plan", label: "Payment plan", billingType: "recurring", interval: "month", intervalCount: 1, trialDays: null, installments: 12, firstPaymentCents: 150000, accessEndsWithTerm: true, priceCents: 15000, compareAtCents: null, archived: false };

describe("which price shows a struck old price", () => {
  it("is one whose compare-at is above what is charged today", () => {
    expect(compareFor(payInFull)).toEqual({ wasCents: 450000, saveCents: 150000 });
  });

  it("is never one with no compare-at, an equal one, or one below the first payment", () => {
    expect(compareFor({ ...payInFull, compareAtCents: null })).toBeNull();
    expect(compareFor({ ...payInFull, compareAtCents: 300000 })).toBeNull();
    expect(compareFor({ ...plan, compareAtCents: 120000 })).toBeNull();
  });
});

let root: { unmount: () => void } | null = null;
afterEach(() => {
  const r = root;
  root = null;
  if (r) act(() => r.unmount());
});

const founders = { id: "o", key: "founders-2027", headline: "Founders 2027", description: null, chargeNowCents: 300000, trialDays: null, recurring: null, acceptLabel: "Join", currency: "usd" };

describe("the live checkout's ways to pay (the v2 layout production uses)", () => {
  it("strike the old price and say the saving on Pay in full only", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const r = createRoot(host);
    root = r;
    act(() => {
      r.render(<OfferCheckoutForm offer={founders} signedInEmail="buyer@example.com" publishableKey="pk_test_x" prices={[payInFull, plan]} chosen={0} skin="v2" />);
    });
    const cards = [...host.querySelectorAll("label")].filter((l) => l.querySelector('input[name="way-to-buy"]'));
    expect(cards).toHaveLength(2);
    expect(cards[0].querySelector("s")?.textContent).toBe("$4,500");
    expect(cards[0].textContent).toContain("Save $1,500");
    expect(cards[1].querySelector("s")).toBeNull();
    expect(cards[1].textContent).not.toContain("Save $");
  });
});

describe("the checkout's ways to pay", () => {
  it("strike the old price and say the saving on Pay in full only", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const r = createRoot(host);
    root = r;
    act(() => {
      r.render(
        <OfferCheckoutForm
          offer={{ id: "o", key: "founders-2027", headline: "Founders 2027", description: null, chargeNowCents: 300000, trialDays: null, recurring: null, acceptLabel: "Join", currency: "usd" }}
          signedInEmail="buyer@example.com"
          publishableKey="pk_test_x"
          prices={[payInFull, plan]}
          chosen={0}
        />,
      );
    });
    const cards = [...host.querySelectorAll("label")].filter((l) => l.querySelector('input[name="offer-price"]'));
    expect(cards).toHaveLength(2);
    expect(cards[0].querySelector("s")?.textContent).toBe("$4,500");
    expect(cards[0].textContent).toContain("Save $1,500");
    expect(cards[1].querySelector("s")).toBeNull();
    expect(cards[1].textContent).not.toContain("Save");
  });
});
