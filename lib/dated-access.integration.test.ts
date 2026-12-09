import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

vi.mock("server-only", () => ({}));
const pushed = vi.hoisted(() => ({ calls: [] as string[][] }));
vi.mock("@/lib/app-sync", async (orig) => ({
  ...(await orig<typeof import("@/lib/app-sync")>()),
  pushOwnershipStateToApps: async (ids: string[]) => {
    pushed.calls.push(ids);
  },
}));
const tagContact = vi.hoisted(() => vi.fn(async (_contact: Record<string, unknown>) => ({ ok: true })));
vi.mock("@/lib/activecampaign", async (orig) => ({
  ...(await orig<typeof import("@/lib/activecampaign")>()),
  tagContact,
  activeCampaignEnabled: () => true,
}));

import { createServiceClient } from "@/lib/supabase/server";
import { getOffer, getStoreId } from "@/lib/store";
import { grantOfferOwnership, ownershipFor } from "@/lib/checkout";
import { offerAtPrice } from "@/lib/offers";
import { endDatedAccess } from "@/lib/dated-access";
import { accessForMember, grantProduct } from "@/lib/members";
import type { Offer } from "@/lib/types";

/**
 * One payment, access for a set number of months, against the database.
 * Founders 2027 paid in full: $3,000 once, 12 months of access.
 * Spec: docs/superpowers/specs/2026-12-09-dated-access-design.md.
 */
const canRun = !!process.env.SUPABASE_SERVICE_ROLE_KEY;
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const users: string[] = [];
let storeId = "";
let productId = "";
let offerId = "";
let full: Offer;
let kept: Offer;

describe.skipIf(!canRun)("dated access (0102)", () => {
  const db = () => createServiceClient();
  const member = async (tag: string) => {
    const id = crypto.randomUUID();
    users.push(id);
    const { error } = await db().from("users").insert({ id, store_id: storeId, email: `zz-dated-${tag}-${stamp}@example.test` });
    if (error) throw new Error(`fixture user: ${error.message}`);
    return id;
  };
  const rows = async (userId: string) =>
    (await db().from("ownership").select("id, status, access_ends_at").eq("user_id", userId).order("id")).data ?? [];

  beforeAll(async () => {
    storeId = await getStoreId();
    productId = crypto.randomUUID();
    offerId = crypto.randomUUID();
    const { error: pe } = await db().from("products").insert({
      id: productId, store_id: storeId, slug: `zz-dated-product-${stamp}`, title: "zz dated fixture product",
      price_cents: 300000, currency: "usd", status: "draft",
    });
    if (pe) throw new Error(`fixture product: ${pe.message}`);
    const { error: oe } = await db().from("offers").insert({
      id: offerId, store_id: storeId, key: `zz-dated-${stamp}`, name: "zz dated fixture offer",
      grant_type: "product", grant_product_id: productId, billing_type: "one_time", interval: null, interval_count: 1,
      price_cents: 300000, currency: "usd", headline: "zz", description: "zz",
      activecampaign_tag_id: "401", activecampaign_cancelled_tag_id: "402", activecampaign_term_ended_tag_id: "403",
    });
    if (oe) throw new Error(`fixture offer: ${oe.message}`);
    await db().from("offer_prices").delete().eq("offer_id", offerId);
    const { error: pre } = await db().from("offer_prices").insert([
      { offer_id: offerId, billing_type: "one_time", interval: null, interval_count: 1, price_cents: 300000, access_months: 12, sort_order: 0 },
      { offer_id: offerId, billing_type: "one_time", interval: null, interval_count: 1, price_cents: 500000, sort_order: 1 },
    ]);
    if (pre) throw new Error(`fixture prices: ${pre.message}`);
    const offer = (await getOffer(offerId))!;
    full = offerAtPrice(offer, offer.prices[0]);
    kept = offerAtPrice(offer, offer.prices[1]);
  });

  afterAll(async () => {
    for (const id of users) await db().from("ownership").delete().eq("user_id", id);
    await db().from("offer_prices").delete().eq("offer_id", offerId);
    await db().from("offers").delete().eq("id", offerId);
    await db().from("product_prices").delete().eq("product_id", productId);
    await db().from("products").delete().eq("id", productId);
    for (const id of users) await db().from("users").delete().eq("id", id);
  });

  it("the database refuses the months on a recurring price, and lengths outside 1 to 60", async () => {
    const bad = async (row: Record<string, unknown>) =>
      (await db().from("offer_prices").insert({ offer_id: offerId, sort_order: 9, ...row })).error?.code;
    expect(await bad({ billing_type: "recurring", interval: "month", interval_count: 1, price_cents: 15000, access_months: 12 })).toBe("23514");
    expect(await bad({ billing_type: "one_time", interval: null, interval_count: 1, price_cents: 1000, access_months: 0 })).toBe("23514");
    expect(await bad({ billing_type: "one_time", interval: null, interval_count: 1, price_cents: 1000, access_months: 61 })).toBe("23514");
  });

  it("every reader of the offer is handed the months, on the price and mirrored on the offer", async () => {
    const offer = (await getOffer(offerId))!;
    expect(offer.prices[0].accessMonths).toBe(12);
    expect(offer.accessMonths).toBe(12);
    expect(offer.prices[1].accessMonths ?? null).toBeNull();
  });

  it("buying it records the day access ends: twelve months from now", async () => {
    const userId = await member("a");
    const before = Date.now();
    await grantOfferOwnership(storeId, userId, full, "grant", null);
    const [row] = await rows(userId);
    expect(row.status).toBe("active");
    const ends = new Date(row.access_ends_at as string);
    const want = new Date(before);
    want.setUTCFullYear(want.getUTCFullYear() + 1);
    expect(Math.abs(ends.getTime() - want.getTime())).toBeLessThan(86_400_000 + 60_000);
  });

  it("the admin's access list carries the day, for the member page to print", async () => {
    const userId = await member("g");
    await grantOfferOwnership(storeId, userId, full, "grant", null);
    const list = await accessForMember(userId);
    expect(list).toHaveLength(1);
    expect(list[0].label).toBe("zz dated fixture product");
    expect(new Date(list[0].endsAt as string).getTime()).toBeGreaterThan(Date.now() + 300 * 86_400_000);
  });

  it("buying at a price with no term records none, and clears a stale one on a re-buy", async () => {
    const userId = await member("b");
    await grantOfferOwnership(storeId, userId, kept, "grant", null);
    expect((await rows(userId))[0].access_ends_at).toBeNull();

    const again = await member("c");
    const { error } = await db().from("ownership").insert({
      store_id: storeId, user_id: again, product_id: productId, offer_id: offerId, source: "grant",
      status: "canceled", access_ends_at: "2025-01-01T00:00:00Z",
    });
    if (error) throw new Error(error.message);
    await grantOfferOwnership(storeId, again, kept, "grant", null);
    expect(await rows(again)).toEqual([expect.objectContaining({ status: "active", access_ends_at: null })]);
  });

  it("a term bought again after it ended gets a fresh twelve months", async () => {
    const userId = await member("d");
    const { error } = await db().from("ownership").insert({
      store_id: storeId, user_id: userId, product_id: productId, offer_id: offerId, source: "grant",
      status: "canceled", access_ends_at: "2025-01-01T00:00:00Z",
    });
    if (error) throw new Error(error.message);
    await grantOfferOwnership(storeId, userId, full, "grant", null);
    const [row] = await rows(userId);
    expect(row.status).toBe("active");
    expect(new Date(row.access_ends_at as string).getTime()).toBeGreaterThan(Date.now() + 300 * 86_400_000);
  });

  it("an admin granting it again after the months ran out gives it back, with no end date", async () => {
    // Found in review: the grant hit the one-row-per-product rule, treated the
    // cancelled row as "already owns it", and did nothing.
    const admin = await member("admin1");
    const userId = await member("h");
    const { error } = await db().from("ownership").insert({
      store_id: storeId, user_id: userId, product_id: productId, offer_id: offerId, source: "grant",
      status: "canceled", access_ends_at: "2025-01-01T00:00:00Z",
    });
    if (error) throw new Error(error.message);
    expect((await ownershipFor(userId)).productIds.has(productId)).toBe(false);
    expect(await grantProduct({ userId, productId, grantedBy: admin })).toEqual({ ok: true });
    expect(await rows(userId)).toEqual([expect.objectContaining({ status: "active", access_ends_at: null })]);
    expect((await ownershipFor(userId)).productIds.has(productId)).toBe(true);
  });

  it("an admin comp for someone on a running term makes it theirs: the sweep no longer ends it", async () => {
    const admin = await member("admin2");
    const userId = await member("i");
    await grantOfferOwnership(storeId, userId, full, "grant", null);
    expect((await rows(userId))[0].access_ends_at).not.toBeNull();
    expect(await grantProduct({ userId, productId, grantedBy: admin })).toEqual({ ok: true });
    expect((await rows(userId))[0].access_ends_at).toBeNull();
    await endDatedAccess(new Date("2031-01-01T00:00:00Z"));
    expect((await rows(userId))[0].status).toBe("active");
  });

  it("an admin grant to someone who simply owns it changes nothing about their row", async () => {
    const admin = await member("admin3");
    const userId = await member("j");
    await grantOfferOwnership(storeId, userId, kept, "grant", null);
    const before = (await db().from("ownership").select("source, granted_by, offer_id, status").eq("user_id", userId).single()).data;
    expect(await grantProduct({ userId, productId, grantedBy: admin })).toEqual({ ok: true });
    const after = (await db().from("ownership").select("source, granted_by, offer_id, status").eq("user_id", userId).single()).data;
    expect(after).toEqual(before);
  });

  it("ends what is due, leaves what is not, tags the end and never says cancelled", async () => {
    const due = await member("e");
    const notYet = await member("f");
    await grantOfferOwnership(storeId, due, full, "grant", null);
    await grantOfferOwnership(storeId, notYet, full, "grant", null);
    const [dueRow] = await rows(due);
    await db().from("ownership").update({ access_ends_at: "2026-12-01T00:00:00Z" }).eq("id", dueRow.id);
    tagContact.mockClear();
    pushed.calls.length = 0;

    const first = await endDatedAccess(new Date("2026-12-09T00:00:00Z"));
    expect(first.ended).toBeGreaterThanOrEqual(1);

    expect((await rows(due))[0].status).toBe("canceled");
    expect((await ownershipFor(due)).productIds.has(productId)).toBe(false);
    expect((await rows(notYet))[0].status).toBe("active");
    expect((await ownershipFor(notYet)).productIds.has(productId)).toBe(true);
    expect(pushed.calls.flat()).toContain(dueRow.id);
    const mine = tagContact.mock.calls.filter((c) => JSON.stringify(c).includes(`zz-dated-e-${stamp}`));
    expect(mine).toHaveLength(1);
    expect(mine[0][0]).toMatchObject({ tagIds: ["403"], removeTagIds: ["401"] });
    expect(JSON.stringify(mine)).not.toContain('"402"');

    // Run again the next day: nothing left to end for this member, nobody tagged twice.
    tagContact.mockClear();
    await endDatedAccess(new Date("2026-12-10T00:00:00Z"));
    expect(tagContact.mock.calls.filter((c) => JSON.stringify(c).includes(`zz-dated-e-${stamp}`))).toHaveLength(0);
  });
});
