// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { ReactNode } from "react";

/**
 * The checkout for a price with a first payment: "Due today" is the first
 * payment, and there is nowhere to type a code, because the server refuses
 * one on this price (lib/first-payment-codes.test.ts).
 */
vi.mock("@/app/(store)/checkout/offer/actions", () => ({
  startOffer: vi.fn(),
  previewOfferCouponAction: vi.fn(),
}));
vi.mock("@stripe/stripe-js", () => ({ loadStripe: () => Promise.resolve(null) }));
vi.mock("@stripe/react-stripe-js", () => ({
  Elements: ({ children }: { children: ReactNode }) => children,
  PaymentElement: () => null,
  useStripe: () => ({}),
  useElements: () => ({ update: async () => {} }),
}));

import { OfferCheckoutForm } from "@/components/checkout/offer-checkout-form";
import { newOfferPrice, chargeNowCents, type OfferPrice } from "@/lib/offer-prices";

const FOUNDERS: OfferPrice = {
  ...newOfferPrice("f"),
  billingType: "recurring",
  interval: "month",
  installments: 12,
  priceCents: 15000,
  firstPaymentCents: 150000,
  accessEndsWithTerm: true,
};
const MONTHLY: OfferPrice = { ...newOfferPrice("m"), billingType: "recurring", interval: "month", priceCents: 2900 };

let root: { unmount: () => void } | null = null;
afterEach(() => {
  const r = root;
  root = null;
  if (r) act(() => r.unmount());
  document.body.innerHTML = "";
});

function mount(prices: OfferPrice[]) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const r = createRoot(host);
  root = r;
  act(() => {
    r.render(
      <OfferCheckoutForm
        offer={{
          id: "offer-1",
          key: "founders",
          headline: "Founders 2027",
          description: null,
          chargeNowCents: chargeNowCents(prices[0]),
          trialDays: null,
          recurring: { priceCents: prices[0].priceCents, interval: "month" },
          acceptLabel: "Join",
          currency: "usd",
        }}
        signedInEmail="buyer@example.com"
        publishableKey="pk_test_x"
        prices={prices}
        chosen={0}
      />,
    );
  });
  return host;
}

const codeLink = (host: HTMLElement) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Have a discount code?"));

describe("checking out a price with a first payment", () => {
  it("says the first payment is due today", () => {
    const host = mount([FOUNDERS]);
    expect(host.textContent).toContain("Due today");
    expect(host.textContent).toContain("$1,500");
    expect(host.textContent).not.toContain("Due today$150");
  });

  it("offers nowhere to type a code", () => {
    const host = mount([FOUNDERS]);
    expect(codeLink(host)).toBeUndefined();
    expect(host.querySelector('input[aria-label="Discount code"]')).toBeNull();
  });

  it("takes the code field away when the buyer switches to it from a price that has one", () => {
    const host = mount([MONTHLY, FOUNDERS]);
    expect(codeLink(host)).toBeTruthy();
    const radios = host.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    act(() => radios[1].click());
    expect(codeLink(host)).toBeUndefined();
  });
});

describe("checking out an ordinary price", () => {
  it("still offers the code field", () => {
    expect(codeLink(mount([MONTHLY]))).toBeTruthy();
  });
});
