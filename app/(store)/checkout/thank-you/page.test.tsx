// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * The page a buyer lands on after the card form, when the bank declined the
 * first charge of a subscription. Nothing was sold, so nothing on it may say
 * otherwise, and nothing may be finalised or reported from it.
 */
const confirmCheckout = vi.fn();
const purchaseSummary = vi.fn(async () => null);
const purchaseForTracking = vi.fn(async () => null);
vi.mock("@/app/(store)/checkout/actions", () => ({ confirmCheckout }));
vi.mock("@/lib/view-as", () => ({ viewer: async () => null }));
vi.mock("@/lib/purchase-summary", () => ({ purchaseSummary }));
vi.mock("@/lib/tracking-receipt", () => ({ purchaseForTracking }));
vi.mock("@/lib/env", () => ({ googleAdsPurchaseLabel: () => null }));
vi.mock("@/components/checkout/purchase-receipt", () => ({ PurchaseReceipt: () => null }));
vi.mock("@/components/track-purchase", () => ({ TrackPurchase: () => null }));

const { default: ThankYouPage } = await import("@/app/(store)/checkout/thank-you/page");
const render = async (params: Record<string, string>) =>
  renderToStaticMarkup(await ThankYouPage({ searchParams: Promise.resolve(params) }));

beforeEach(() => vi.clearAllMocks());

describe("a declined first charge", () => {
  it("says the bank declined, that nothing was taken, and what to do", async () => {
    const html = await render({ declined: "1" });
    expect(html).toContain("Your bank declined the charge");
    expect(html).toContain("Nothing was taken and nothing was added. You can try again with another card.");
    expect(html).toContain('href="/"');
  });

  it("never reads as a purchase, and finalises and reports nothing", async () => {
    const html = await render({ declined: "1", payment_intent: "seti_1", redirect_status: "succeeded" });
    expect(html).not.toContain("You’re in");
    expect(html).not.toContain("You&#x27;re in");
    expect(confirmCheckout).not.toHaveBeenCalled();
    expect(purchaseForTracking).not.toHaveBeenCalled();
  });
});

describe("an ordinary arrival", () => {
  it("is not touched by any of this", async () => {
    const html = await render({ payment_intent: "pi_1", redirect_status: "succeeded" });
    expect(html).not.toContain("Your bank declined the charge");
    expect(confirmCheckout).toHaveBeenCalledWith("pi_1");
  });
});
