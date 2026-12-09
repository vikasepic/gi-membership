import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { createServiceClient } from "@/lib/supabase/server";
import { getOffer, getStoreId } from "@/lib/store";
import { savePrices } from "@/lib/admin";
import { newOfferPrice, type OfferPrice } from "@/lib/offer-prices";

/**
 * The rules a price with a first payment and a term has to obey, asked of the
 * database itself. A CHECK is invisible to tsc, vitest and the build: a
 * feature can be green everywhere and unable to save (AGENTS.md).
 * Spec: docs/superpowers/specs/2026-12-09-fixed-term-price-design.md.
 */
const canRun = !!process.env.SUPABASE_SERVICE_ROLE_KEY;
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
// The one column the offer editor writes for this, by its database name: a
// typo here or in toOfferRow is a tag that silently never fires.
const toOfferRowTag = (id: string) => ({ activecampaign_term_ended_tag_id: id });
let offerId = "";
let productId = "";

// Founders 2027: $1,500 today, then 11 monthly payments of $150.
const FOUNDERS_ROW = {
  billing_type: "recurring",
  interval: "month",
  interval_count: 1,
  price_cents: 15000,
  installments: 12,
  first_payment_cents: 150000,
  access_ends_with_term: true,
  sort_order: 0,
};
const FOUNDERS: OfferPrice = {
  ...newOfferPrice("f"),
  billingType: "recurring",
  interval: "month",
  installments: 12,
  priceCents: 15000,
  firstPaymentCents: 150000,
  accessEndsWithTerm: true,
};

describe.skipIf(!canRun)("a price with a first payment and a term, in the database (0101)", () => {
  const db = () => createServiceClient();
  const insert = (row: Record<string, unknown>) => db().from("offer_prices").insert({ offer_id: offerId, ...row }).select("*");
  const clear = () => db().from("offer_prices").delete().eq("offer_id", offerId);

  beforeAll(async () => {
    const storeId = await getStoreId();
    productId = crypto.randomUUID();
    offerId = crypto.randomUUID();
    const { error: pe } = await db().from("products").insert({
      id: productId,
      store_id: storeId,
      slug: `zz-term-product-${stamp}`,
      title: "zz term fixture product",
      price_cents: 15000,
      currency: "usd",
      status: "draft",
    });
    if (pe) throw new Error(`fixture product: ${pe.message}`);
    const { error: oe } = await db().from("offers").insert({
      id: offerId,
      store_id: storeId,
      key: `zz-term-${stamp}`,
      name: "zz term fixture offer",
      grant_type: "product",
      grant_product_id: productId,
      billing_type: "recurring",
      interval: "month",
      interval_count: 1,
      price_cents: 15000,
      currency: "usd",
      headline: "zz",
      description: "zz",
    });
    if (oe) throw new Error(`fixture offer: ${oe.message}`);
    await clear();
  });

  afterAll(async () => {
    await clear();
    await db().from("offers").delete().eq("id", offerId);
    await db().from("product_prices").delete().eq("product_id", productId);
    await db().from("products").delete().eq("id", productId);
  });

  it("accepts the Founders row", async () => {
    const { data, error } = await insert(FOUNDERS_ROW);
    expect(error).toBeNull();
    expect(data![0]).toMatchObject({ first_payment_cents: 150000, access_ends_with_term: true, installments: 12 });
    await clear();
  });

  it("accepts a first payment on a plan that keeps access", async () => {
    const { error } = await insert({ ...FOUNDERS_ROW, access_ends_with_term: false });
    expect(error).toBeNull();
    await clear();
  });

  it("gives an ordinary monthly price neither", async () => {
    const { data, error } = await insert({ billing_type: "recurring", interval: "month", interval_count: 1, price_cents: 2900, sort_order: 0 });
    expect(error).toBeNull();
    expect(data![0]).toMatchObject({ first_payment_cents: null, access_ends_with_term: false });
    await clear();
  });

  it.each([
    ["a first payment on a one-off price", { billing_type: "one_time", interval: null, price_cents: 15000, first_payment_cents: 150000, installments: null, access_ends_with_term: false, sort_order: 0 }],
    ["a first payment equal to the rest", { ...FOUNDERS_ROW, first_payment_cents: 15000 }],
    ["a first payment smaller than the rest", { ...FOUNDERS_ROW, first_payment_cents: 10000 }],
    ["a term with no number of payments", { ...FOUNDERS_ROW, installments: null, first_payment_cents: null }],
  ])("refuses %s", async (_what, row) => {
    const { error } = await insert(row);
    expect(error?.code).toBe("23514");
    await clear();
  });

  it("hands the settings to every reader of the offer, on the price and mirrored on the offer", async () => {
    await insert(FOUNDERS_ROW);
    const offer = await getOffer(offerId);
    expect(offer!.prices[0]).toMatchObject({ firstPaymentCents: 150000, accessEndsWithTerm: true, installments: 12 });
    expect(offer).toMatchObject({ firstPaymentCents: 150000, accessEndsWithTerm: true, installments: 12 });
    await clear();
  });

  it("stores the term-ended tag on the offer and hands it to every reader", async () => {
    const { error } = await db().from("offers").update(toOfferRowTag("303")).eq("id", offerId);
    expect(error).toBeNull();
    expect((await getOffer(offerId))!.activecampaignTermEndedTagId).toBe("303");
  });

  it("saves them through savePrices, and reads them back", async () => {
    await savePrices(offerId, [FOUNDERS], "offer");
    const { data } = await db().from("offer_prices").select("*").eq("offer_id", offerId);
    expect(data).toHaveLength(1);
    expect(data![0]).toMatchObject({ first_payment_cents: 150000, access_ends_with_term: true, installments: 12, price_cents: 15000 });
    await clear();
  });

  it("does not send them to a product's table, which has no such columns", async () => {
    await expect(savePrices(productId, [FOUNDERS], "product")).resolves.toBeUndefined();
    const { data } = await db().from("product_prices").select("installments, price_cents").eq("product_id", productId);
    expect(data!.some((r) => r.installments === 12 && r.price_cents === 15000)).toBe(true);
  });
});
