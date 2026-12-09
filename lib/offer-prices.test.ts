import { describe, it, expect } from "vitest";
import {
  chargeNowCents,
  everyLabel,
  livePrices,
  needsAnswer,
  newOfferPrice,
  priceForChoice,
  priceLabel,
  priceRow,
  priceSummary,
  priceTerms,
  savingAgainst,
  shownPrices,
  sortPrices,
  type OfferPrice,
} from "@/lib/offer-prices";

const price = (p: Partial<OfferPrice>): OfferPrice => ({ ...newOfferPrice("x"), ...p });

const MONTHLY = price({ id: "m", billingType: "recurring", interval: "month", priceCents: 2900 });
const YEARLY = price({ id: "y", billingType: "recurring", interval: "year", priceCents: 29000 });
const ONCE = price({ id: "o", billingType: "one_time", priceCents: 49000 });

describe("what a price says it costs", () => {
  it("says the term, not just the money", () => {
    expect(priceLabel(MONTHLY, "usd")).toBe("$29/month");
    expect(priceLabel(ONCE, "usd")).toBe("$490");
  });

  it("counts the interval, which is what makes fortnightly possible", () => {
    const fortnightly = price({ billingType: "recurring", interval: "week", intervalCount: 2 });
    expect(everyLabel(fortnightly)).toBe("2 weeks");
    expect(priceLabel({ ...fortnightly, priceCents: 1500 }, "usd")).toBe("$15/2 weeks");
  });

  it("says what happens today when there is a trial", () => {
    const trial = { ...MONTHLY, trialDays: 7 };
    expect(priceTerms(trial, "usd")).toContain("7 days free");
    expect(chargeNowCents(trial)).toBe(0);
    expect(chargeNowCents(MONTHLY)).toBe(2900);
    expect(chargeNowCents(ONCE)).toBe(49000);
  });

  // The sentence has to state the trial that will actually run, which on a
  // coupon carrying `trial_days` is the coupon's. Built from the price alone it
  // said "7 days free" beside a subscription Stripe had been told to give 30 —
  // two different trials on one screen, and the buyer left to guess which the
  // card would honour.
  it("states the trial a coupon replaced, not the one the price carries", () => {
    const trial = { ...MONTHLY, trialDays: 7 };
    expect(priceTerms(trial, "usd", 30)).toContain("30 days free");
    expect(priceTerms(trial, "usd", 30)).not.toContain("7 days free");
    // Zero is a real answer — a code may take the trial away — and distinct
    // from "this code says nothing about a trial", which is null.
    expect(priceTerms(trial, "usd", 0)).toBe("then $29 every month, cancel any time");
    expect(priceTerms(trial, "usd", null)).toContain("7 days free");
  });

  it("has nothing to add to a one-off", () => {
    expect(priceTerms(ONCE, "usd")).toBe(null);
  });

  it("puts a typed label in front of derived money, never instead of it", () => {
    // A sentence somebody wrote once outlives the next price change; the
    // figures beside it cannot.
    expect(priceSummary({ ...YEARLY, label: "Best value" }, "usd")).toContain("Best value —");
    expect(priceSummary({ ...YEARLY, label: "Best value" }, "usd")).toContain("$290/year");
  });
});

describe("which prices a placement shows", () => {
  const all = [MONTHLY, YEARLY, ONCE];

  it("falls back to the headline price when nothing is ticked", () => {
    // Which is exactly what every bump does today: one tickbox, one price.
    expect(shownPrices(all, [])).toEqual([MONTHLY]);
  });

  it("shows what was ticked, in the offer's order rather than the ticking order", () => {
    // A checkout must never present prices in an order the editor never saw.
    expect(shownPrices(all, ["o", "m"]).map((p) => p.id)).toEqual(["m", "o"]);
  });

  it("drops an archived price even when it is still named", () => {
    // Otherwise a hidden price keeps selling from a stale product row.
    const hidden = [{ ...MONTHLY, archived: true }, YEARLY];
    expect(shownPrices(hidden, ["m", "y"]).map((p) => p.id)).toEqual(["y"]);
  });

  it("falls back to the first LIVE price, not the first row", () => {
    expect(shownPrices([{ ...MONTHLY, archived: true }, YEARLY], [])).toEqual([YEARLY]);
  });
});

describe("what a click actually buys", () => {
  const shown = [MONTHLY, YEARLY];

  it("resolves an index against the list the server built", () => {
    expect(priceForChoice(shown, 1)).toBe(YEARLY);
    expect(priceForChoice(shown, "none")).toBe(null);
  });

  it("refuses anything outside that list rather than falling back", () => {
    // The invariant inherited from offerForChoice: the form sends an index,
    // never an id, so the only thing a tampered request can pick is something
    // it was already shown. Falling back to the default would charge somebody
    // for a thing they did not choose, which is the whole point of refusing.
    for (const bad of [-1, 2, 99, 1.5, NaN]) {
      expect(priceForChoice(shown, bad), String(bad)).toBe(null);
    }
  });

  it("refuses an archived price even at a valid index", () => {
    expect(priceForChoice([{ ...MONTHLY, archived: true }], 0)).toBe(null);
  });
});

describe("whether an answer is owed", () => {
  it("is owed only when there is something to choose between", () => {
    expect(needsAnswer(2, null)).toBe(true);
    expect(needsAnswer(2, "none")).toBe(false);
    expect(needsAnswer(2, 0)).toBe(false);
  });

  it("is never owed for one price — an unticked box IS none", () => {
    // Holding the pay button over a question nobody was asked is how a
    // checkout loses a sale it had already won.
    expect(needsAnswer(1, null)).toBe(false);
    expect(needsAnswer(0, null)).toBe(false);
  });
});

describe("what a longer term saves", () => {
  it("works it out per day, so it is not limited to month against year", () => {
    expect(savingAgainst(MONTHLY, YEARLY)).toBe("save 17%");
    const fortnightly = price({ billingType: "recurring", interval: "week", intervalCount: 2, priceCents: 1500 });
    expect(savingAgainst(fortnightly, YEARLY)).toBeTruthy();
  });

  it("refuses rather than inventing one", () => {
    // Dearer per day, one-off, or a rounding-error difference: say nothing.
    expect(savingAgainst(YEARLY, MONTHLY)).toBe(null);
    expect(savingAgainst(MONTHLY, ONCE)).toBe(null);
    expect(savingAgainst(MONTHLY, { ...YEARLY, priceCents: 34799 })).toBe(null);
  });
});

/**
 * What the database actually hands back.
 *
 * `offer_prices.label` is nullable there and not nullable here, and a
 * difference like that is invisible to tsc: the null arrives typed as a string
 * and the first `.trim()` throws. Every price the 0048 backfill created has
 * one, so this took down every admin screen that listed a price — the type was
 * green, the tests were green, the build was green, and a person found it.
 */
describe("hydrating a price row", () => {
  it("turns a null label into an empty one", () => {
    const [row] = sortPrices([{ id: "a", label: null as unknown as string, priceCents: 900 }]);
    expect(row.label).toBe("");
    expect(() => priceSummary(row, "usd")).not.toThrow();
  });

  it("fills in anything else the row is missing", () => {
    // A row selected with fewer columns, or an older row, must still come out
    // as a whole price rather than as something with holes in it.
    const [row] = sortPrices([{ id: "b" }]);
    expect(row).toMatchObject({ billingType: "one_time", intervalCount: 1, archived: false });
  });

  it("still orders by sortOrder and drops it", () => {
    const rows = sortPrices([
      { id: "second", sortOrder: 1 },
      { id: "first", sortOrder: 0 },
    ]);
    expect(rows.map((r) => r.id)).toEqual(["first", "second"]);
    expect("sortOrder" in rows[0]).toBe(false);
  });
});

/**
 * Who decided which prices are on offer.
 *
 * These two look alike and answer opposite questions, and confusing them is
 * what made the builder draw two prices while the live page drew one.
 */
describe("a page's prices versus a placement's", () => {
  const all = [MONTHLY, YEARLY, { ...ONCE, archived: true }];

  it("a page sells everything that is not hidden", () => {
    // You put the block there to sell the thing, so it sells all of it. The
    // way to show fewer is to hide one on the offer, where it is visible.
    expect(livePrices(all).map((p) => p.id)).toEqual(["m", "y"]);
  });

  it("a placement shows only the headline until somebody ticks more", () => {
    // Opt-in per product: adding a third price to an offer must not light up a
    // third radio on a checkout nobody was looking at.
    expect(shownPrices(all, []).map((p) => p.id)).toEqual(["m"]);
  });

  it("and both refuse to offer something hidden", () => {
    expect(livePrices(all).some((p) => p.archived)).toBe(false);
    expect(shownPrices(all, ["o"]).some((p) => p.archived)).toBe(false);
  });
});

describe("a payment plan", () => {
  const plan: OfferPrice = price({
    id: "plan",
    billingType: "recurring",
    interval: "month",
    intervalCount: 1,
    installments: 3,
    priceCents: 19900,
  });

  it("labels the count, not a term", () => {
    expect(priceLabel(plan, "usd")).toBe("3 × $199");
  });
  it("says the whole arrangement in the terms", () => {
    expect(priceTerms(plan, "usd")).toBe("3 monthly payments of $199, then it's yours");
    expect(priceTerms({ ...plan, trialDays: 7 }, "usd")).toBe(
      "7 days free, then 3 monthly payments of $199, then it's yours",
    );
    expect(priceTerms({ ...plan, trialDays: 7 }, "usd", 0)).toBe("3 monthly payments of $199, then it's yours");
  });
  it("charges the first instalment today, or nothing through a trial", () => {
    expect(chargeNowCents(plan)).toBe(19900);
    expect(chargeNowCents({ ...plan, trialDays: 7 })).toBe(0);
  });
  it("summarises with the total, so the admin sees what the plan really costs", () => {
    expect(priceSummary(plan, "usd")).toBe("3 × $199 monthly ($597 total)");
    expect(priceSummary({ ...plan, intervalCount: 2 }, "usd")).toBe("3 × $199 every 2 months ($597 total)");
  });
  it("is never a saving and never saved against", () => {
    expect(savingAgainst(MONTHLY, plan)).toBeNull();
    expect(savingAgainst(plan, MONTHLY)).toBeNull();
    expect(savingAgainst(ONCE, plan)).toBeNull();
  });
  it("starts null on a new price", () => {
    expect(newOfferPrice("x").installments).toBeNull();
  });
});

describe("the row a price is saved as", () => {
  const FOUNDERS = {
    ...newOfferPrice("f"),
    billingType: "recurring" as const,
    interval: "month" as const,
    installments: 12,
    priceCents: 15000,
    firstPaymentCents: 150000,
    accessEndsWithTerm: true,
  };

  it("an offer's row carries the first payment and the term", () => {
    expect(priceRow(FOUNDERS, 0, "offer")).toMatchObject({
      installments: 12,
      price_cents: 15000,
      first_payment_cents: 150000,
      access_ends_with_term: true,
      sort_order: 0,
    });
  });

  it("a product's row has neither column: its table does not have them", () => {
    const row = priceRow(FOUNDERS, 0, "product");
    expect(row).not.toHaveProperty("first_payment_cents");
    expect(row).not.toHaveProperty("access_ends_with_term");
    expect(row).toMatchObject({ installments: 12, price_cents: 15000 });
  });

  it("a one-off price on an offer clears both, whatever the form held", () => {
    const oneOff = { ...FOUNDERS, billingType: "one_time" as const, interval: null };
    expect(priceRow(oneOff, 2, "offer")).toMatchObject({
      first_payment_cents: null,
      access_ends_with_term: false,
      installments: null,
      interval: null,
      sort_order: 2,
    });
  });
});

describe("what a price charges today, by shape", () => {
  const rec = { ...newOfferPrice("r"), billingType: "recurring" as const, interval: "month" as const };
  it.each([
    ["a one-off of $47", { ...newOfferPrice("o"), priceCents: 4700 }, 4700],
    ["a monthly $29", { ...rec, priceCents: 2900 }, 2900],
    ["a monthly $29 with 7 free days", { ...rec, priceCents: 2900, trialDays: 7 }, 0],
    ["a plan of 3 x $900", { ...rec, priceCents: 90000, installments: 3 }, 90000],
    ["Founders: $1,500 first, then $150", { ...rec, priceCents: 15000, installments: 12, firstPaymentCents: 150000 }, 150000],
    ["$1,650 first, then $150", { ...rec, priceCents: 15000, installments: 12, firstPaymentCents: 165000 }, 165000],
    ["a first payment with 7 free days", { ...rec, priceCents: 15000, installments: 12, firstPaymentCents: 150000, trialDays: 7 }, 0],
  ])("%s", (_what, price, cents) => {
    expect(chargeNowCents(price)).toBe(cents);
  });
});

describe("what a price with a first payment and a term says", () => {
  const term = (first: number) => ({
    ...newOfferPrice("f"),
    billingType: "recurring" as const,
    interval: "month" as const,
    installments: 12,
    priceCents: 15000,
    firstPaymentCents: first,
    accessEndsWithTerm: true,
  });

  it.each([
    [150000, "$1,500"],
    [165000, "$1,650"],
  ])("a first payment of %i", (cents, first) => {
    const sentence = `${first} today, then 11 monthly payments of $150. 12 months of access.`;
    expect(priceTerms(term(cents), "usd")).toBe(sentence);
    expect(priceSummary(term(cents), "usd")).toBe(sentence);
    expect(priceLabel(term(cents), "usd")).toBe(`${first} + 11 × $150`);
  });

  it("keeps the admin's label in front of the summary", () => {
    expect(priceSummary({ ...term(150000), label: "Founders" }, "usd")).toBe(
      "Founders — $1,500 today, then 11 monthly payments of $150. 12 months of access.",
    );
  });

  it("a plain keep-access plan reads as it always has", () => {
    const plan = { ...newOfferPrice("p"), billingType: "recurring" as const, interval: "month" as const, installments: 3, priceCents: 19900 };
    expect(priceSummary(plan, "usd")).toBe("3 × $199 monthly ($597 total)");
    expect(priceTerms(plan, "usd")).toBe("3 monthly payments of $199, then it's yours");
    expect(priceLabel(plan, "usd")).toBe("3 × $199");
  });
});

describe("the row a dated one-payment price is saved as", () => {
  const FULL = { ...newOfferPrice("full"), priceCents: 300000, accessMonths: 12 };

  it("an offer's row carries the months", () => {
    expect(priceRow(FULL, 0, "offer")).toMatchObject({ billing_type: "one_time", price_cents: 300000, access_months: 12 });
  });

  it("a recurring price on an offer clears them, whatever the form held", () => {
    const rec = { ...FULL, billingType: "recurring" as const, interval: "month" as const };
    expect(priceRow(rec, 0, "offer")).toMatchObject({ access_months: null });
  });

  it("a product's row never has the column", () => {
    expect(priceRow(FULL, 0, "product")).not.toHaveProperty("access_months");
  });
});

describe("what a one-payment price with dated access says", () => {
  const FULL = { ...newOfferPrice("full"), priceCents: 300000, accessMonths: 12 };

  it("says how long access lasts, where an ordinary one-off says nothing", () => {
    expect(priceTerms(FULL, "usd")).toBe("12 months of access.");
    expect(priceTerms({ ...FULL, accessMonths: 1 }, "usd")).toBe("1 month of access.");
    expect(priceTerms({ ...FULL, accessMonths: null }, "usd")).toBeNull();
  });

  it("reads as one payment for a set time in the editor's summary", () => {
    expect(priceSummary(FULL, "usd")).toBe("$3,000, one payment. 12 months of access.");
    expect(priceSummary({ ...FULL, accessMonths: null }, "usd")).toBe("$3,000, one-time");
  });

  it("keeps its plain figure as the label", () => {
    expect(priceLabel(FULL, "usd")).toBe("$3,000");
  });
});
