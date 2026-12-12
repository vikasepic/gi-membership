// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Offer, Product } from "@/lib/types";

/**
 * The Community (Circle) section of the offer editor and the product editor.
 *
 * What it posts is what saveOffer and saveProduct read: `circleFields` says
 * the form carried the section, and without it a save leaves the stored
 * groups alone.
 */
vi.mock("@/app/admin/offers/actions", () => ({ saveOffer: async () => ({}), removeOffer: async () => {} }));
vi.mock("@/app/admin/actions", () => ({ saveProduct: async () => ({}), removeProduct: async () => {}, uploadAsset: async () => ({}) }));

const { OfferForm } = await import("@/components/admin/offer-form");
const { ProductForm } = await import("@/components/admin/product-form");

const circle = { reachable: true, groups: [{ id: 180357, name: "Founders 2027" }, { id: 49087, name: "Buyers Access" }], spaces: [{ slug: "founders-2027", name: "Founders 2027" }] };
const doc = (html: string) => new DOMParser().parseFromString(html, "text/html");
const posted = (d: Document, name: string) => [...d.querySelectorAll<HTMLInputElement>(`input[name=${name}]`)];
const offer = (extra: Partial<Offer>) => ({ id: "o1", key: "k", name: "N", grantType: "course", grantProductId: null, grantAppId: null, grantChannels: [], circleAccessGroupIds: [], circleLandingSpace: null, prices: [], active: true, otoSections: {}, bullets: [], bumpBullets: [], pagePriceIds: [], bumpPriceIds: [], upsellPriceIds: [], ...extra }) as unknown as Offer;
const products = [{ id: "p1", title: "Founders 2027", status: "draft" as const, circleAccessGroupIds: [180357] }];

describe("the offer editor's Community section", () => {
  it("is not shown at all when Circle is not connected, so nothing about it is posted", () => {
    const d = doc(renderToStaticMarkup(<OfferForm products={products} apps={[]} offer={offer({})} />));
    expect(d.body.textContent).not.toContain("Community (Circle)");
    expect(posted(d, "circleFields")).toHaveLength(0);
  });

  it("offers Circle's groups by name on an offer that gives no product, with the saved ones ticked", () => {
    const d = doc(renderToStaticMarkup(<OfferForm products={products} apps={[]} offer={offer({ circleAccessGroupIds: [180357], circleLandingSpace: "founders-2027" })} circle={circle} />));
    expect(posted(d, "circleFields").map((i) => i.value)).toEqual(["1"]);
    const boxes = posted(d, "circleAccessGroupIds");
    expect(boxes.map((b) => [b.value, b.checked])).toEqual([["180357", true], ["49087", false]]);
    expect(d.body.textContent).toContain("Buyers Access");
    const space = d.querySelector<HTMLSelectElement>("select[name=circleLandingSpace]")!;
    expect([...space.options].map((o) => o.value)).toEqual(["", "founders-2027"]);
  });

  it("posts nothing for an offer that gives a product, and points to the product instead", () => {
    const d = doc(renderToStaticMarkup(<OfferForm products={products} apps={[]} offer={offer({ grantType: "product", grantProductId: "p1" })} circle={circle} />));
    expect(posted(d, "circleFields")).toHaveLength(0);
    expect(posted(d, "circleAccessGroupIds")).toHaveLength(0);
    expect(d.querySelector('a[href="/admin/products/p1"]')?.textContent).toContain("Set it on Founders 2027");
    expect(d.body.textContent).toContain("It opens 1 Circle group now.");
  });

  it("keeps the saved groups as they are when Circle cannot be reached", () => {
    const d = doc(renderToStaticMarkup(<OfferForm products={products} apps={[]} offer={offer({ circleAccessGroupIds: [180357, 49087] })} circle={{ reachable: false, groups: [], spaces: [] }} />));
    const kept = posted(d, "circleAccessGroupIds");
    expect(kept.map((i) => [i.type, i.value])).toEqual([["hidden", "180357"], ["hidden", "49087"]]);
    expect(d.body.textContent).toContain("could not be reached");
  });

  it("keeps a saved group Circle no longer lists, ticked and named as such, so a save does not drop it unseen", () => {
    const d = doc(renderToStaticMarkup(<OfferForm products={products} apps={[]} offer={offer({ circleAccessGroupIds: [555] })} circle={circle} />));
    const old = posted(d, "circleAccessGroupIds").find((b) => b.value === "555")!;
    expect(old.checked).toBe(true);
    expect(d.body.textContent).toContain("Group 555 (no longer active in Circle)");
  });
});

describe("the product editor's Community section", () => {
  const product = (extra: Partial<Product>) => ({ id: "p1", slug: "founders-2027", title: "Founders 2027", priceCents: 300000, currency: "usd", status: "draft", prices: [], checkoutBullets: [], circleAccessGroupIds: [], circleLandingSpace: null, ...extra }) as unknown as Product;

  it("is not shown when Circle is not connected", () => {
    const d = doc(renderToStaticMarkup(<ProductForm product={product({ circleAccessGroupIds: [180357] })} offers={[]} allCourses={[]} />));
    expect(posted(d, "circleFields")).toHaveLength(0);
    expect(posted(d, "circleAccessGroupIds")).toHaveLength(0);
  });

  it("offers the groups and the landing space, with the saved ones chosen", () => {
    const d = doc(renderToStaticMarkup(<ProductForm product={product({ circleAccessGroupIds: [180357], circleLandingSpace: "founders-2027" })} offers={[]} allCourses={[]} circle={circle} />));
    expect(posted(d, "circleFields").map((i) => i.value)).toEqual(["1"]);
    expect(posted(d, "circleAccessGroupIds").map((b) => [b.value, b.checked])).toEqual([["180357", true], ["49087", false]]);
    const space = d.querySelector<HTMLSelectElement>("select[name=circleLandingSpace]")!;
    expect(space.querySelector("option[selected]")?.getAttribute("value")).toBe("founders-2027");
  });
});

describe("the link to send", () => {
  const url = "https://grow.example.test/community/founders-2027";

  it("shows on an offer that opens a community, with a Copy button", () => {
    const d = doc(renderToStaticMarkup(<OfferForm products={products} apps={[]} offer={offer({ circleAccessGroupIds: [180357] })} circle={circle} communityLink={url} />));
    expect(d.querySelector<HTMLInputElement>("input[readonly]")?.value).toBe(url);
    expect(d.body.textContent).toContain("Link for emails");
    expect([...d.querySelectorAll("button")].some((b) => b.textContent?.trim() === "Copy")).toBe(true);
  });

  it("is not shown before the offer opens a community", () => {
    const d = doc(renderToStaticMarkup(<OfferForm products={products} apps={[]} offer={offer({ circleAccessGroupIds: [] })} circle={circle} communityLink={null} />));
    expect(d.body.textContent).not.toContain("Link for emails");
  });

  it("shows on a product that opens a community", () => {
    const product = { id: "p1", slug: "founders-2027", title: "Founders 2027", priceCents: 300000, currency: "usd", status: "draft", prices: [], checkoutBullets: [], circleAccessGroupIds: [180357], circleLandingSpace: null } as unknown as Product;
    const d = doc(renderToStaticMarkup(<ProductForm product={product} offers={[]} allCourses={[]} circle={circle} communityLink={url} />));
    expect([...d.querySelectorAll<HTMLInputElement>("input[readonly]")].some((i) => i.value === url)).toBe(true);
  });
});
