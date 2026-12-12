import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createServiceClient } from "@/lib/supabase/server";
import { getStoreId } from "@/lib/store";
import { communityLoginHeading, communityPath, resolveCommunityKey } from "@/lib/community-link";

/**
 * The readable community link: /community/{offer key or product slug}.
 * An offer wins a shared word; only something that opens a community resolves.
 */
const canRun = !!process.env.SUPABASE_SERVICE_ROLE_KEY;
const stamp = Date.now();

describe.skipIf(!canRun)("resolving a community key (integration)", () => {
  const db = () => createServiceClient();
  const offerId = crypto.randomUUID();
  const productOfferId = crypto.randomUUID();
  const productId = crypto.randomUUID();
  const sharedProductId = crypto.randomUUID();
  const offerKey = `zz-cl-offer-${stamp}`;
  const productSlug = `zz-cl-product-${stamp}`;

  beforeAll(async () => {
    const storeId = await getStoreId();
    const product = (id: string, slug: string, groups: number[]) => ({ id, store_id: storeId, slug, title: `zz cl ${slug}`, price_cents: 100, status: "draft", circle_access_group_ids: groups });
    const { error: pe } = await db().from("products").insert([product(productId, productSlug, [7]), product(sharedProductId, offerKey, [8])]);
    if (pe) throw new Error(pe.message);
    const offer = (id: string, key: string, extra: Record<string, unknown>) => ({ id, store_id: storeId, key, name: `zz cl offer ${key}`, billing_type: "one_time", price_cents: 100, currency: "usd", headline: "x", description: "x", active: false, ...extra });
    const { error: oe } = await db().from("offers").insert([
      offer(offerId, offerKey, { grant_type: "course", circle_access_group_ids: [9] }),
      offer(productOfferId, `zz-cl-gives-product-${stamp}`, { grant_type: "product", grant_product_id: productId, circle_access_group_ids: [] }),
    ]);
    if (oe) throw new Error(oe.message);
  });

  afterAll(async () => {
    await db().from("offers").delete().in("id", [offerId, productOfferId]);
    await db().from("products").delete().in("id", [productId, sharedProductId]);
  });

  it("resolves an offer key that opens a community", async () => {
    expect(await resolveCommunityKey(offerKey)).toEqual({ kind: "offer", id: offerId, name: `zz cl offer ${offerKey}`, key: offerKey });
  });

  it("resolves a product slug that opens a community", async () => {
    expect(await resolveCommunityKey(productSlug)).toEqual({ kind: "product", id: productId, name: `zz cl ${productSlug}`, key: productSlug });
  });

  it("gives the word to the offer when an offer and a product share it, and gives that product the id link", async () => {
    expect((await resolveCommunityKey(offerKey))?.kind).toBe("offer");
    expect(await communityPath({ kind: "product", key: offerKey, id: sharedProductId })).toBe(`/community?p=${sharedProductId}`);
    expect(await communityPath({ kind: "product", key: productSlug, id: productId })).toBe(`/community/${productSlug}`);
    expect(await communityPath({ kind: "offer", key: offerKey, id: offerId })).toBe(`/community/${offerKey}`);
  });

  it("does not resolve an offer that gives a product", async () => {
    expect(await resolveCommunityKey(`zz-cl-gives-product-${stamp}`)).toBeNull();
  });

  it("gives the login page a heading for a community link, by key or by id, and nothing else", async () => {
    expect(await communityLoginHeading(`/community/${offerKey}`)).toBe(`Sign in to open the zz cl offer ${offerKey} community`);
    expect(await communityLoginHeading(`/community?o=${offerId}`)).toBe(`Sign in to open the zz cl offer ${offerKey} community`);
    expect(await communityLoginHeading(`/community?p=${productId}`)).toBe(`Sign in to open the zz cl ${productSlug} community`);
    for (const other of [null, "/library", `/community/zz-cl-nothing-${stamp}`, "/community?o=not-a-uuid", "/communityx", `/community?o=${productOfferId}`]) expect(await communityLoginHeading(other)).toBeNull();
  });

  it("does not resolve an unknown key", async () => {
    expect(await resolveCommunityKey(`zz-cl-nothing-${stamp}`)).toBeNull();
  });
});

describe("a key that is not a key", () => {
  it("is refused before anything is looked up", async () => {
    const spy = vi.spyOn(globalThis, "fetch");
    for (const bad of ["../x", "A B", "", "-x", "x".repeat(101), "founders/2027"]) expect(await resolveCommunityKey(bad)).toBeNull();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("when the store cannot be read", () => {
  it("resolves nothing and gives the login page no heading, instead of failing the page", async () => {
    vi.resetModules();
    vi.doMock("@/lib/store", () => ({
      getOfferByKey: async () => { throw new Error("getOfferByKey: connection refused"); },
      getProductBySlug: async () => { throw new Error("down"); },
      getOffer: async () => { throw new Error("down"); },
      getProductById: async () => { throw new Error("down"); },
      getStoreId: async () => "s",
    }));
    const m = await import("@/lib/community-link");
    await expect(m.resolveCommunityKey("founders-2027")).resolves.toBeNull();
    await expect(m.communityLoginHeading("/community/founders-2027")).resolves.toBeNull();
    await expect(m.communityLoginHeading("/community?o=00cbf8c6-b718-4053-9f2d-beb9d2953b2e")).resolves.toBeNull();
    vi.doUnmock("@/lib/store");
    vi.resetModules();
  });
});
