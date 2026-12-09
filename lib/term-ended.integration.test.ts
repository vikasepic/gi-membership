import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

vi.mock("server-only", () => ({}));
const pushed = vi.hoisted(() => ({ calls: [] as string[][] }));
vi.mock("@/lib/app-sync", async (orig) => ({
  ...(await orig<typeof import("@/lib/app-sync")>()),
  pushOwnershipStateToApps: async (ids: string[]) => {
    pushed.calls.push(ids);
  },
}));
const tagContact = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
vi.mock("@/lib/activecampaign", async (orig) => ({
  ...(await orig<typeof import("@/lib/activecampaign")>()),
  tagContact,
  activeCampaignEnabled: () => true,
}));

import { createServiceClient } from "@/lib/supabase/server";
import { getOffer, getStoreId } from "@/lib/store";
import { grantOfferOwnership, ownershipFor } from "@/lib/checkout";
import { markTermEnded } from "@/lib/subscription-sync";
import type { Offer } from "@/lib/types";

/**
 * A fixed term running its course, against the database.
 *
 * Founders 2027 grants a product. Until this change a product bought on a
 * subscription kept no record of which subscription paid for it, so nothing
 * that follows a subscription could find the access to end it: the term would
 * have run out and every buyer would have kept the program.
 */
const canRun = !!process.env.SUPABASE_SERVICE_ROLE_KEY;
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const SUB = `sub_zz_term_${stamp}`;
const SUB2 = `sub_zz_term2_${stamp}`;
const SUB_PLAN = `sub_zz_plan_${stamp}`;
const users: string[] = [];
let storeId = "";
let productId = "";
let offerId = "";
let termOffer: Offer;

describe.skipIf(!canRun)("a fixed term ending (0101)", () => {
  const db = () => createServiceClient();
  const member = async (tag: string) => {
    const id = crypto.randomUUID();
    users.push(id);
    const { error } = await db().from("users").insert({ id, store_id: storeId, email: `zz-term-${tag}-${stamp}@example.test` });
    if (error) throw new Error(`fixture user: ${error.message}`);
    return id;
  };
  const rowOf = async (userId: string) =>
    (await db().from("ownership").select("id, status, stripe_subscription_id, offer_id").eq("user_id", userId).order("id")).data ?? [];

  beforeAll(async () => {
    storeId = await getStoreId();
    productId = crypto.randomUUID();
    offerId = crypto.randomUUID();
    const { error: pe } = await db().from("products").insert({
      id: productId,
      store_id: storeId,
      slug: `zz-term-end-product-${stamp}`,
      title: "zz term end fixture product",
      price_cents: 15000,
      currency: "usd",
      status: "draft",
    });
    if (pe) throw new Error(`fixture product: ${pe.message}`);
    const { error: oe } = await db().from("offers").insert({
      id: offerId,
      store_id: storeId,
      key: `zz-term-end-${stamp}`,
      name: "zz term end fixture offer",
      grant_type: "product",
      grant_product_id: productId,
      billing_type: "recurring",
      interval: "month",
      interval_count: 1,
      price_cents: 15000,
      currency: "usd",
      headline: "zz",
      description: "zz",
      activecampaign_tag_id: "301",
      activecampaign_cancelled_tag_id: "302",
      activecampaign_term_ended_tag_id: "303",
    });
    if (oe) throw new Error(`fixture offer: ${oe.message}`);
    await db().from("offer_prices").delete().eq("offer_id", offerId);
    const { error: pre } = await db().from("offer_prices").insert({
      offer_id: offerId,
      billing_type: "recurring",
      interval: "month",
      interval_count: 1,
      price_cents: 15000,
      installments: 12,
      first_payment_cents: 150000,
      access_ends_with_term: true,
      sort_order: 0,
    });
    if (pre) throw new Error(`fixture price: ${pre.message}`);
    termOffer = (await getOffer(offerId))!;
    expect(termOffer.accessEndsWithTerm).toBe(true);
  });

  afterAll(async () => {
    for (const id of users) await db().from("ownership").delete().eq("user_id", id);
    await db().from("subscriptions").delete().in("stripe_subscription_id", [SUB, SUB2, SUB_PLAN]);
    await db().from("offer_prices").delete().eq("offer_id", offerId);
    await db().from("offers").delete().eq("id", offerId);
    await db().from("product_prices").delete().eq("product_id", productId);
    await db().from("products").delete().eq("id", productId);
    for (const id of users) await db().from("users").delete().eq("id", id);
  });

  it("a term price: the product grant records the subscription that pays for it", async () => {
    const userId = await member("a");
    await grantOfferOwnership(storeId, userId, termOffer, "grant", SUB);
    expect(await rowOf(userId)).toEqual([expect.objectContaining({ status: "active", stripe_subscription_id: SUB })]);
  });

  it("a keep-access plan on the same product is left exactly as it is today", async () => {
    const userId = await member("b");
    await grantOfferOwnership(storeId, userId, { ...termOffer, accessEndsWithTerm: false }, "grant", SUB_PLAN);
    expect((await rowOf(userId))[0].stripe_subscription_id).toBeNull();
  });

  it("a term bought again after it ended comes back on the new subscription", async () => {
    const userId = await member("c");
    const { error } = await db().from("ownership").insert({
      store_id: storeId,
      user_id: userId,
      product_id: productId,
      offer_id: offerId,
      source: "grant",
      status: "canceled",
      stripe_subscription_id: "sub_zz_old",
    });
    if (error) throw new Error(error.message);
    await grantOfferOwnership(storeId, userId, termOffer, "grant", SUB2);
    expect(await rowOf(userId)).toEqual([expect.objectContaining({ status: "active", stripe_subscription_id: SUB2 })]);
  });

  it("ends access, tells the apps, tags the end, and never says cancelled", async () => {
    const userId = await member("d");
    const sub = `${SUB}_d`;
    await grantOfferOwnership(storeId, userId, termOffer, "grant", sub);
    const { error } = await db().from("subscriptions").insert({
      store_id: storeId,
      started_at: new Date().toISOString(),
      stripe_subscription_id: sub,
      stripe_customer_id: "cus_zz",
      user_id: userId,
      offer_id: offerId,
      status: "canceled",
      amount_cents: 15000,
      currency: "usd",
      interval: "month",
      interval_count: 1,
      installments: 12,
      access_ends_with_term: true,
      livemode: false,
    });
    if (error) throw new Error(`fixture subscription: ${error.message}`);
    const [before] = await rowOf(userId);
    expect((await ownershipFor(userId)).productIds.has(productId)).toBe(true);
    tagContact.mockClear();
    pushed.calls.length = 0;

    expect(await markTermEnded(sub)).toEqual({ ended: 1 });

    // The row keeps its subscription id: it is the record of what ended.
    expect(await rowOf(userId)).toEqual([expect.objectContaining({ status: "canceled", stripe_subscription_id: sub })]);
    expect((await ownershipFor(userId)).productIds.has(productId)).toBe(false);
    expect(pushed.calls).toEqual([[before.id]]);
    expect(tagContact).toHaveBeenCalledTimes(1);
    expect(tagContact).toHaveBeenCalledWith(expect.objectContaining({ tagIds: ["303"], removeTagIds: ["301"] }));
    expect(JSON.stringify(tagContact.mock.calls)).not.toContain('"302"');
    const { data: subRow } = await db().from("subscriptions").select("ended_reason").eq("stripe_subscription_id", sub).single();
    expect(subRow!.ended_reason).toBe("term");

    // A second delivery of the event changes nothing and tags nobody again.
    expect(await markTermEnded(sub)).toEqual({ ended: 0 });
    expect(tagContact).toHaveBeenCalledTimes(1);
    await db().from("subscriptions").delete().eq("stripe_subscription_id", sub);
  });
});
