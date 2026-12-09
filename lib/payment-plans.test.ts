import { describe, it, expect } from "vitest";
import { isPlan, planSentence, planOutcome, endsWithTerm, termLength, endedAs } from "@/lib/payment-plans";

describe("what a plan is", () => {
  it("is a recurring price with instalments, and nothing else", () => {
    expect(isPlan({ billingType: "recurring", installments: 3 })).toBe(true);
    expect(isPlan({ billingType: "recurring", installments: null })).toBe(false);
    expect(isPlan({ billingType: "one_time", installments: null })).toBe(false);
    expect(isPlan({ billingType: "recurring" })).toBe(false);
  });
});

describe("what a plan says", () => {
  const monthly = { installments: 3, interval: "month", intervalCount: 1, trialDays: null };
  it("counts the payments and says when it is theirs", () => {
    expect(planSentence(monthly, "$199")).toBe("3 monthly payments of $199, then it's yours");
  });
  it("puts a trial in front", () => {
    expect(planSentence({ ...monthly, trialDays: 7 }, "$199")).toBe(
      "7 days free, then 3 monthly payments of $199, then it's yours",
    );
  });
  it("lets a coupon replace the trial, including taking it away", () => {
    expect(planSentence({ ...monthly, trialDays: 7 }, "$199", 30)).toContain("30 days free");
    expect(planSentence({ ...monthly, trialDays: 7 }, "$199", 0)).toBe("3 monthly payments of $199, then it's yours");
  });
  it("says the interval when it is not one month", () => {
    expect(planSentence({ ...monthly, intervalCount: 2 }, "$199")).toBe(
      "3 payments of $199 every 2 months, then it's yours",
    );
    expect(planSentence({ ...monthly, interval: "week" }, "$50")).toBe("3 weekly payments of $50, then it's yours");
  });
});

describe("what the end of a plan means", () => {
  it("is paid off only once every instalment is paid", () => {
    expect(planOutcome(3, 3)).toBe("paid_off");
    expect(planOutcome(3, 4)).toBe("paid_off");
    expect(planOutcome(3, 2)).toBe("canceled");
    expect(planOutcome(3, 0)).toBe("canceled");
  });
});

describe("which plans end access when they end", () => {
  it("a plan told to, and nothing else", () => {
    expect(endsWithTerm({ billingType: "recurring", installments: 12, accessEndsWithTerm: true })).toBe(true);
    expect(endsWithTerm({ billingType: "recurring", installments: 12, accessEndsWithTerm: false })).toBe(false);
    expect(endsWithTerm({ billingType: "recurring", installments: 12 })).toBe(false);
    expect(endsWithTerm({ billingType: "recurring", installments: null, accessEndsWithTerm: true })).toBe(false);
    expect(endsWithTerm({ billingType: "one_time", installments: null, accessEndsWithTerm: true })).toBe(false);
  });
});

describe("what a term says before it is bought", () => {
  const TERM = { installments: 12, interval: "month", intervalCount: 1, trialDays: null, accessEndsWithTerm: true };

  it.each(["$1,500", "$1,650"])("a term whose first payment is %s", (first) => {
    expect(planSentence(TERM, "$150", null, first)).toBe(
      `${first} today, then 11 monthly payments of $150. 12 months of access.`,
    );
  });

  it("a term with no first payment counts all twelve", () => {
    expect(planSentence(TERM, "$150")).toBe("12 monthly payments of $150. 12 months of access.");
  });

  it("never says it is theirs at the end, because it is not", () => {
    expect(planSentence(TERM, "$150", null, "$1,500")).not.toContain("yours");
  });

  it("a keep-access plan with a first payment is still theirs at the end", () => {
    expect(planSentence({ ...TERM, accessEndsWithTerm: false }, "$150", null, "$1,500")).toBe(
      "$1,500 today, then 11 monthly payments of $150, then it's yours",
    );
  });

  it("one payment after the first is one payment", () => {
    expect(planSentence({ ...TERM, installments: 2, accessEndsWithTerm: false }, "$150", null, "$300")).toBe(
      "$300 today, then 1 monthly payment of $150, then it's yours",
    );
  });

  it("a term billed every 2 months says its length in months", () => {
    expect(planSentence({ ...TERM, installments: 6, intervalCount: 2 }, "$300", null, "$1,500")).toBe(
      "$1,500 today, then 5 payments of $300 every 2 months. 12 months of access.",
    );
  });

  it("a term of one unit is singular", () => {
    expect(planSentence({ ...TERM, installments: 2, interval: "year" }, "$900")).toBe(
      "2 yearly payments of $900. 2 years of access.",
    );
  });
});

describe("how long a term lasts", () => {
  it("is the count times the interval, a length and never a date", () => {
    expect(termLength({ installments: 12, interval: "month", intervalCount: 1 })).toEqual({ count: 12, unit: "month" });
    expect(termLength({ installments: 6, interval: "month", intervalCount: 2 })).toEqual({ count: 12, unit: "month" });
    expect(termLength({ installments: 3, interval: null })).toEqual({ count: 3, unit: "month" });
  });
});

describe("what a subscription ending means", () => {
  // Stripe sends the same deleted event for all three. The invoices say
  // whether every payment is in; the metadata says which kind of plan it was.
  it("a term with every payment in has ended, and nobody cancelled", () => {
    expect(endedAs(true, { installments: "12", term: "ends" })).toBe("term_ended");
  });
  it("a keep-access plan with every payment in is paid off", () => {
    expect(endedAs(true, { installments: "3" })).toBe("paid_off");
  });
  it("a term that stopped short is a cancellation like any other", () => {
    expect(endedAs(false, { installments: "12", term: "ends" })).toBe("canceled");
  });
  it("anything else is a cancellation", () => {
    expect(endedAs(false, null)).toBe("canceled");
    expect(endedAs(false, undefined)).toBe("canceled");
    expect(endedAs(false, { installments: "3" })).toBe("canceled");
  });
});
