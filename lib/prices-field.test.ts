import { describe, it, expect } from "vitest";
import { pricesField } from "@/lib/prices-field";

const base = {
  id: "p",
  label: "",
  billingType: "recurring",
  interval: "month",
  intervalCount: 1,
  trialDays: null,
  priceCents: 19900,
  compareAtCents: null,
  archived: false,
};
const parse = (over: Record<string, unknown>) => pricesField.safeParse(JSON.stringify([{ ...base, ...over }]));

describe("a plan through the save", () => {
  it("keeps the count", () => {
    const r = parse({ installments: 3 });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data[0].installments).toBe(3);
  });
  it("defaults to none", () => {
    const r = parse({});
    expect(r.success && r.data[0].installments).toBeNull();
  });
  it("refuses fewer than 2 or more than 24", () => {
    expect(parse({ installments: 1 }).success).toBe(false);
    expect(parse({ installments: 25 }).success).toBe(false);
  });
  it("refuses a plan on a one-off", () => {
    expect(parse({ billingType: "one_time", interval: null, installments: 3 }).success).toBe(false);
  });
  it("lets a plan carry a trial", () => {
    expect(parse({ installments: 3, trialDays: 7 }).success).toBe(true);
  });
});

describe("a first payment and a term through the save", () => {
  // Founders 2027: $1,500 today, then 11 monthly payments of $150, 12 months of access.
  const founders = { priceCents: 15000, installments: 12, firstPaymentCents: 150000, accessEndsWithTerm: true };

  it("carries both settings", () => {
    const r = parse(founders);
    expect(r.success).toBe(true);
    if (r.success) expect(r.data[0]).toMatchObject({ installments: 12, firstPaymentCents: 150000, accessEndsWithTerm: true });
  });

  it("defaults to neither", () => {
    const r = parse({});
    expect(r.success).toBe(true);
    if (r.success) expect(r.data[0]).toMatchObject({ firstPaymentCents: null, accessEndsWithTerm: false });
  });

  it("refuses a first payment that is not larger than the rest", () => {
    expect(parse({ ...founders, firstPaymentCents: 15000 }).success).toBe(false);
    expect(parse({ ...founders, firstPaymentCents: 10000 }).success).toBe(false);
  });

  it("refuses a first payment on a one-off price", () => {
    expect(parse({ billingType: "one_time", interval: null, priceCents: 15000, firstPaymentCents: 150000 }).success).toBe(false);
  });

  it("refuses a first payment with no number of payments: nothing could describe it", () => {
    expect(parse({ priceCents: 15000, firstPaymentCents: 150000 }).success).toBe(false);
  });

  it("refuses a first payment with free days: the two contradict each other", () => {
    expect(parse({ ...founders, trialDays: 7 }).success).toBe(false);
  });

  it("refuses a term with no number of payments to end on", () => {
    expect(parse({ priceCents: 15000, accessEndsWithTerm: true }).success).toBe(false);
  });
});

describe("a one-payment price whose access lasts a set number of months", () => {
  const oneOff = { billingType: "one_time", interval: null, priceCents: 300000 };

  it("carries the months", () => {
    const r = parse({ ...oneOff, accessMonths: 12 });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data[0].accessMonths).toBe(12);
  });

  it("defaults to none: the buyer keeps it", () => {
    const r = parse(oneOff);
    expect(r.success).toBe(true);
    if (r.success) expect(r.data[0].accessMonths).toBeNull();
  });

  it("refuses it on a recurring price, whose end is its own", () => {
    expect(parse({ accessMonths: 12 }).success).toBe(false);
  });

  it("refuses nonsense lengths", () => {
    expect(parse({ ...oneOff, accessMonths: 0 }).success).toBe(false);
    expect(parse({ ...oneOff, accessMonths: 61 }).success).toBe(false);
  });
});
