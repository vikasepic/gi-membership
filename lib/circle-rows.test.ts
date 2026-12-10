import { describe, expect, it } from "vitest";
import { toOfferRow, toRow, type OfferInput, type ProductInput } from "@/lib/admin";
import { duplicateRow } from "@/lib/duplicate";

/**
 * What a save writes to the Circle columns.
 *
 * Both row builders write every column they name on every save. A default
 * here would empty a product's or an offer's groups on any save made without
 * the Circle section (Circle not connected, or another screen that saves the
 * same row), and the next sync would take every holder out of the community.
 */
const product = (extra: Partial<ProductInput>) => ({ slug: "x", title: "X", tagline: null, description: null, type: null, priceCents: 100, compareAtCents: null, currency: "usd", status: "draft", activecampaignTagId: null, activecampaignAbandonedTagId: null, ...extra }) as unknown as ProductInput;
const offer = (extra: Partial<OfferInput>) => ({ key: "x", name: "X", grantType: "course", grantProductId: null, grantAppId: null, grantEntitlementKey: null, prices: [{ billingType: "one_time", priceCents: 100 }], currency: "usd", headline: "X", description: null, bullets: [], imageUrl: null, acceptLabel: "Yes", declineLabel: "No", active: true, ...extra }) as unknown as OfferInput;

describe("a product row", () => {
  it("does not mention the Circle columns when the save did not carry them", () => {
    const row = toRow(product({}), "store");
    expect(row).not.toHaveProperty("circle_access_group_ids");
    expect(row).not.toHaveProperty("circle_landing_space");
  });

  it("writes them when it did, including an empty list that unticks everything", () => {
    expect(toRow(product({ circleAccessGroupIds: [5, 9], circleLandingSpace: "space" }), "store")).toMatchObject({ circle_access_group_ids: [5, 9], circle_landing_space: "space" });
    expect(toRow(product({ circleAccessGroupIds: [], circleLandingSpace: null }), "store")).toMatchObject({ circle_access_group_ids: [], circle_landing_space: null });
  });
});

describe("an offer row", () => {
  it("does not mention the Circle columns when the save did not carry them", () => {
    const row = toOfferRow(offer({}), "store");
    expect(row).not.toHaveProperty("circle_access_group_ids");
    expect(row).not.toHaveProperty("circle_landing_space");
  });

  it("keeps the groups of an offer that gives courses or an app", () => {
    expect(toOfferRow(offer({ circleAccessGroupIds: [5], circleLandingSpace: "space" }), "store")).toMatchObject({ circle_access_group_ids: [5], circle_landing_space: "space" });
    expect(toOfferRow(offer({ grantType: "subscription", grantAppId: "a", circleAccessGroupIds: [5], circleLandingSpace: null }), "store")).toMatchObject({ circle_access_group_ids: [5] });
  });

  it("holds none for an offer that gives a product, whatever was posted: the product says where its owner belongs", () => {
    expect(toOfferRow(offer({ grantType: "product", grantProductId: "p", circleAccessGroupIds: [5], circleLandingSpace: "space" }), "store")).toMatchObject({ circle_access_group_ids: [], circle_landing_space: null });
  });
});

describe("a duplicated product or offer", () => {
  it("opens no community until someone ticks one: next year's copy must not put its buyers in this year's group", () => {
    const copy = duplicateRow({ id: "1", title: "Founders 2027", circle_access_group_ids: [180357], circle_landing_space: "founders-2027", tagline: "x" }, { title: "Copy of Founders 2027" });
    expect(copy).toEqual({ title: "Copy of Founders 2027", tagline: "x" });
  });
});
