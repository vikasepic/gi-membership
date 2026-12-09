// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Where the product checkout sends a buyer after the card form.
 *
 * A subscription's first charge can be declined after the card was saved
 * (lib/checkout.ts, FirstChargeDeclined). The buyer must be told, not shown
 * the thank-you page and an upsell for something that was never sold.
 */
const finalizeOrder = vi.fn();
const resolveOtoForOrder = vi.fn();
vi.mock("@/lib/checkout", () => ({ finalizeOrder, resolveOtoForOrder }));
vi.mock("@/lib/post-purchase", () => ({ mintPostPurchaseLogin: vi.fn(async () => null) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "u1" } } }), verifyOtp: vi.fn() } }),
}));

const { GET } = await import("@/app/(store)/checkout/complete/route");
const back = () =>
  GET(new Request("http://localhost/checkout/complete?setup_intent=seti_1&setup_intent_client_secret=s&redirect_status=succeeded"));

beforeEach(() => {
  vi.clearAllMocks();
  resolveOtoForOrder.mockResolvedValue("tok_upsell");
});

describe("coming back from the card form", () => {
  it("a declined first charge goes to the declined page, and is offered no upsell", async () => {
    finalizeOrder.mockResolvedValueOnce("declined");
    const res = await back();
    expect(res.status).toBe(307);
    expect(res.headers.get("Location")).toBe("/checkout/thank-you?declined=1");
    expect(resolveOtoForOrder).not.toHaveBeenCalled();
  });

  it("a purchase that went through carries on to the upsell as before", async () => {
    finalizeOrder.mockResolvedValueOnce(undefined);
    const res = await back();
    expect(res.headers.get("Location")).toBe("/checkout/oto?token=tok_upsell");
  });

  it("and to the thank-you page when there is no upsell", async () => {
    finalizeOrder.mockResolvedValueOnce(undefined);
    resolveOtoForOrder.mockResolvedValueOnce(null);
    const res = await back();
    expect(res.headers.get("Location")).toBe("/checkout/thank-you?payment_intent=seti_1&redirect_status=succeeded");
  });
});
