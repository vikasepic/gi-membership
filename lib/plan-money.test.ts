import { describe, it, expect } from "vitest";
import { planMoney } from "@/lib/plan-money";
import { newOfferPrice } from "@/lib/offer-prices";

/** The plan line a price card quotes beside the price. Derived, never typed. */
describe("the plan line on a price card", () => {
  const rec = { ...newOfferPrice("r"), billingType: "recurring" as const, interval: "month" as const };

  it("a fixed term with a first payment says the whole arrangement", () => {
    const FOUNDERS = { ...rec, installments: 12, priceCents: 15000, firstPaymentCents: 150000, accessEndsWithTerm: true };
    expect(planMoney({ currency: "usd", prices: [FOUNDERS] }).planLabel).toBe(
      "$1,500 today, then 11 monthly payments of $150. 12 months of access.",
    );
  });

  it("a plain plan reads as it always has", () => {
    expect(planMoney({ currency: "usd", prices: [{ ...rec, installments: 3, priceCents: 90000 }] }).planLabel).toBe(
      "3 monthly payments of $900",
    );
  });

  it("no plan, no line", () => {
    expect(planMoney({ currency: "usd", prices: [{ ...rec, priceCents: 2900 }] }).planLabel).toBeNull();
  });
});
