import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";

const SQL = readFileSync("supabase/migrations/0102_dated_access.sql", "utf8");

/** CHECKs are invisible to tsc, vitest and the build, so the rule is pinned here. */
describe("the dated access migration", () => {
  it("has a number nothing else has taken", () => {
    const numbers = readdirSync("supabase/migrations").filter((f) => f.endsWith(".sql")).map((f) => f.slice(0, 4));
    expect(numbers.filter((n) => n === "0102")).toHaveLength(1);
  });

  it("lets only a one-payment price say how long access lasts, 1 to 60 months", () => {
    expect(SQL).toContain("constraint offer_prices_access_months");
    expect(SQL).toContain("access_months is null or (billing_type = 'one_time' and access_months between 1 and 60)");
  });

  it("gives the access row the day it ends", () => {
    expect(SQL).toContain("alter table ownership add column if not exists access_ends_at timestamptz");
  });

  it("can be run twice, leaves product prices alone, and tells PostgREST", () => {
    expect(SQL.indexOf("drop constraint if exists offer_prices_access_months")).toBeLessThan(
      SQL.indexOf("add constraint offer_prices_access_months"),
    );
    expect(SQL).not.toContain("product_prices");
    expect(SQL.trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });
});
