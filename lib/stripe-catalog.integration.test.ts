import { describe, it, expect, afterAll } from "vitest";
import { ensureStripeProduct } from "@/lib/stripe-catalog";
import { stripe } from "@/lib/stripe";
import { getOffer, getStoreId } from "@/lib/store";
import { createServiceClient } from "@/lib/supabase/server";

// The same promise as stripe-catalog.test.ts, kept by the real Stripe (test
// mode): what it answers for a deleted or archived product is the whole bug.
const canRun =
  !!process.env.STRIPE_SECRET_KEY?.startsWith("sk_test_") && !!process.env.SUPABASE_SERVICE_ROLE_KEY;

let offerId = "";
const made = new Set<string>();

describe.skipIf(!canRun)("a plan's Stripe product, deleted and archived in Stripe", () => {
  afterAll(async () => {
    if (offerId) await createServiceClient().from("offers").delete().eq("id", offerId);
    for (const id of made) await stripe().products.update(id, { active: false }).catch(() => {});
  });

  it("sells a plan again after each", async () => {
    const { data, error } = await createServiceClient()
      .from("offers")
      .insert({ store_id: await getStoreId(), key: `zz-catalog-${Date.now()}`, name: "zz catalog", headline: "zz", grant_type: "course", billing_type: "recurring", interval: "month", price_cents: 15000, active: false })
      .select("id")
      .single();
    if (error) throw error;
    offerId = data.id as string;
    const product = async () => {
      const id = await ensureStripeProduct((await getOffer(offerId))!);
      made.add(id);
      return id;
    };
    const customer = await stripe().customers.create({ source: "tok_visa" });
    const sell = async (id: string) =>
      (
        await stripe().subscriptions.create({
          customer: customer.id,
          items: [{ price_data: { currency: "usd", product: id, unit_amount: 15000, recurring: { interval: "month" } } }],
        })
      ).status;

    try {
      const first = await product();
      await stripe().products.del(first);
      await expect(sell(first)).rejects.toThrow(/No such product/);

      const second = await product();
      expect(second).not.toBe(first);
      expect(await sell(second)).toBe("active");
      expect(await product()).toBe(second); // remembered

      await stripe().products.update(second, { active: false });
      await expect(sell(second)).rejects.toThrow(/archived/);
      expect(await product()).toBe(second);
      expect(await sell(second)).toBe("active");
    } finally {
      await stripe().customers.del(customer.id); // ends its subscriptions
    }
  });
});
