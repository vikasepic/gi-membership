import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Offer } from "@/lib/types";

/**
 * A payment plan is sold on a Stripe product the store made once and
 * remembers. Deleted in Stripe on 21 Dec 2026, it stopped every Founders 2027
 * plan for two days: the card was saved, then "No such product", and no
 * declined charge anywhere to notice.
 */
const products = { retrieve: vi.fn(), update: vi.fn(), create: vi.fn() };
vi.mock("@/lib/stripe", () => ({ stripe: () => ({ products }), stripeMode: () => "live" }));

const saved = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createServiceClient: () => ({
    from: (table: string) => ({ update: (row: unknown) => ({ eq: async (_: string, id: string) => (saved(table, row, id), { error: null }) }) }),
  }),
}));

const { ensureStripeProduct, ensureStripeProductForProduct } = await import("@/lib/stripe-catalog");

const offer = (live: string | null) =>
  ({ id: "o1", name: "Founders 2027", stripeProductIdLive: live, stripeProductIdTest: null }) as unknown as Offer;
const gone = Object.assign(new Error("No such product: 'prod_old'"), { code: "resource_missing" });

beforeEach(() => {
  vi.resetAllMocks();
  products.create.mockResolvedValue({ id: "prod_new" });
});

describe("the Stripe product a sale is made on", () => {
  it("is the remembered one while Stripe still has it", async () => {
    products.retrieve.mockResolvedValue({ id: "prod_old", active: true });
    expect(await ensureStripeProduct(offer("prod_old"))).toBe("prod_old");
    expect(products.create).not.toHaveBeenCalled();
    expect(products.update).not.toHaveBeenCalled();
    expect(saved).not.toHaveBeenCalled();
  });

  it("is made again, and remembered, when it was deleted in Stripe", async () => {
    products.retrieve.mockRejectedValue(gone);
    expect(await ensureStripeProduct(offer("prod_old"))).toBe("prod_new");
    expect(products.create.mock.calls[0][0]).toEqual({ name: "Founders 2027", metadata: { offerId: "o1" } });
    expect(saved).toHaveBeenCalledWith("offers", { stripe_product_id_live: "prod_new" }, "o1");
  });

  it("is made again under a new key, because the first key answers with the deleted product", async () => {
    await ensureStripeProduct(offer(null));
    products.retrieve.mockRejectedValue(gone);
    await ensureStripeProduct(offer("prod_old"));
    expect(products.create).toHaveBeenCalledTimes(2);
    const [first, again] = products.create.mock.calls.map((c) => c[1].idempotencyKey);
    expect(first).toBe("prod_offer_o1_live");
    expect(again).not.toBe(first);
  });

  it("is unarchived when it was archived in Stripe", async () => {
    products.retrieve.mockResolvedValue({ id: "prod_old", active: false });
    expect(await ensureStripeProduct(offer("prod_old"))).toBe("prod_old");
    expect(products.update).toHaveBeenCalledWith("prod_old", { active: true });
    expect(products.create).not.toHaveBeenCalled();
  });

  it("is not replaced because Stripe could not be reached", async () => {
    products.retrieve.mockRejectedValue(new Error("connection reset"));
    expect(await ensureStripeProduct(offer("prod_old"))).toBe("prod_old");
    expect(products.create).not.toHaveBeenCalled();
  });

  it("is made again for a product sold on its own too", async () => {
    products.retrieve.mockRejectedValue(gone);
    expect(await ensureStripeProductForProduct({ id: "p1", title: "Guide", stripeProductIdLive: "prod_old" })).toBe("prod_new");
    expect(products.create.mock.calls[0][0]).toEqual({ name: "Guide", metadata: { productId: "p1" } });
    expect(saved).toHaveBeenCalledWith("products", { stripe_product_id_live: "prod_new" }, "p1");
  });
});
