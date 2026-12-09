import { describe, it, expect } from "vitest";
import { membershipTerms } from "@/lib/offer-terms";

describe("membershipTerms", () => {
  it("says a one-time price is paid once, with no interval after the amount", () => {
    const t = membershipTerms({ billingType: "one_time", interval: null, trialDays: null }, "$19");
    expect(t.suffix).toBeNull();
    expect(t.terms).toBe("One-time payment. Yours to keep.");
    // The bug this replaces: a null interval interpolated into a sentence.
    expect(t.terms).not.toContain("null");
  });

  it("keeps the subscription wording exactly as it was", () => {
    expect(membershipTerms({ billingType: "recurring", interval: "month", trialDays: null }, "$47")).toEqual({
      suffix: "/month",
      terms: "Billed every month. Cancel any time.",
    });
    expect(membershipTerms({ billingType: "recurring", interval: "month", trialDays: 7 }, "$47")).toEqual({
      suffix: "/month",
      terms: "Free for 7 days, then $47 each month. Cancel any time before then and you pay nothing.",
    });
  });

  it("treats a recurring row with no interval as one-time rather than printing null", () => {
    // The offer check constraint forbids this shape, but a mirror column can
    // lag a price edit for a moment; the card must not lie in that moment.
    const t = membershipTerms({ billingType: "recurring", interval: null, trialDays: null }, "$19");
    expect(t.terms).not.toContain("null");
  });
});

describe("membership terms on a plan", () => {
  it("says the plan sentence with a count instead of a per-interval suffix", () => {
    const r = membershipTerms(
      { billingType: "recurring", interval: "month", intervalCount: 1, trialDays: null, installments: 3 },
      "$199",
    );
    expect(r).toEqual({ suffix: " × 3", terms: "3 monthly payments of $199, then it's yours" });
  });
  it("leaves an ordinary subscription alone", () => {
    const r = membershipTerms(
      { billingType: "recurring", interval: "month", intervalCount: 1, trialDays: null, installments: null },
      "$29",
    );
    expect(r.suffix).toBe("/month");
  });
});

describe("a fixed term with a first payment on the storefront", () => {
  it("has no suffix after the figure, and the whole arrangement as its terms", () => {
    expect(
      membershipTerms(
        { billingType: "recurring", interval: "month", intervalCount: 1, trialDays: null, installments: 12, firstPaymentCents: 150000, accessEndsWithTerm: true, currency: "usd" },
        "$150",
      ),
    ).toEqual({ suffix: null, terms: "$1,500 today, then 11 monthly payments of $150. 12 months of access." });
  });

  it("a plain plan keeps its count as the suffix", () => {
    const t = membershipTerms({ billingType: "recurring", interval: "month", intervalCount: 1, trialDays: null, installments: 3 }, "$199");
    expect(t).toEqual({ suffix: " × 3", terms: "3 monthly payments of $199, then it's yours" });
  });
});

describe("a one-payment price with dated access on the storefront", () => {
  it("never says it is theirs to keep", () => {
    const t = membershipTerms({ billingType: "one_time", interval: null, trialDays: null, accessMonths: 12 }, "$3,000");
    expect(t).toEqual({ suffix: null, terms: "One payment. 12 months of access." });
    expect(t.terms).not.toContain("keep");
  });

  it("an ordinary one-off still is", () => {
    expect(membershipTerms({ billingType: "one_time", interval: null, trialDays: null }, "$19").terms).toBe("One-time payment. Yours to keep.");
  });
});
