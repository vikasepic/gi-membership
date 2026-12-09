import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";

const FILE = "supabase/migrations/0101_fixed_term_price.sql";
const SQL = () => readFileSync(FILE, "utf8");

/**
 * CHECK constraints are invisible to tsc, vitest and the build, so the rules a
 * price has to obey are pinned here where a reader will see them.
 * Spec: docs/superpowers/specs/2026-12-09-fixed-term-price-design.md.
 */
describe("the fixed-term price migration", () => {
  it("has a number nothing else has taken", () => {
    const numbers = readdirSync("supabase/migrations")
      .filter((f) => f.endsWith(".sql"))
      .map((f) => f.slice(0, 4));
    expect(numbers.filter((n) => n === "0101")).toHaveLength(1);
  });

  it("lets a first payment be only a larger first charge on a recurring price", () => {
    expect(SQL()).toContain("constraint offer_prices_first_payment");
    expect(SQL()).toContain(
      "first_payment_cents is null or (billing_type = 'recurring' and first_payment_cents > price_cents)",
    );
  });

  it("lets access end with the term only when there is a count of payments to end on", () => {
    expect(SQL()).toContain("constraint offer_prices_term_needs_count");
    expect(SQL()).toContain("not access_ends_with_term or installments is not null");
  });

  it("gives the offer its term-ended tag and the subscription its two facts", () => {
    expect(SQL()).toContain("activecampaign_term_ended_tag_id text");
    expect(SQL()).toMatch(/alter table subscriptions[\s\S]*access_ends_with_term boolean not null default false/);
    expect(SQL()).toContain("ended_reason text");
  });

  it("can be run twice: it is applied to production by hand, and a run that stopped half-way must be repeatable", () => {
    // `add column if not exists` is repeatable and `add constraint` is not,
    // so each constraint is dropped-if-there first (found in review).
    for (const name of ["offer_prices_first_payment", "offer_prices_term_needs_count"]) {
      expect(SQL()).toContain(`drop constraint if exists ${name}`);
      expect(SQL().indexOf(`drop constraint if exists ${name}`)).toBeLessThan(SQL().indexOf(`add constraint ${name}`));
    }
  });

  it("leaves product prices alone: these settings are for offers", () => {
    expect(SQL()).not.toContain("product_prices");
  });

  it("tells PostgREST, or the API will not know the columns it is about to be asked for", () => {
    expect(SQL().trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });
});
