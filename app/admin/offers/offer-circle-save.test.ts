// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Saving an offer's Circle groups.
 *
 * An offer that gives courses, an app or only the community can name the
 * Circle groups it opens. One that gives a product cannot: the product says
 * that (lib/circle-sync.ts). And a save from a form with no Circle section
 * must leave what is stored alone.
 */
const updated = vi.fn(async (_id: string, _input: unknown) => {});
const stored = vi.hoisted(() => ({ offer: null as null | { circleAccessGroupIds: number[] }, holders: 0 }));

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: () => {} }));
vi.mock("@/lib/admin-guard", () => ({ requireAdmin: async () => {} }));
vi.mock("@/lib/apps", () => ({ appChannels: async () => [] }));
vi.mock("@/lib/store", () => ({ getOffer: async () => stored.offer }));
vi.mock("@/lib/circle-sync", () => ({ countCircleHolders: async () => stored.holders }));
vi.mock("@/lib/admin", () => ({
  createOffer: async () => "new-id",
  updateOffer: (id: string, i: unknown) => updated(id, i),
  deleteOffer: async () => {},
}));

const { saveOffer } = await import("@/app/admin/offers/actions");

const ID = "00000000-0000-0000-0000-0000000000b1";
const PRICE = { id: "p1", label: "", billingType: "one_time", interval: null, intervalCount: 1, trialDays: null, priceCents: 300000, compareAtCents: null, archived: false };

function form(entries: [string, string][]): FormData {
  const fd = new FormData();
  fd.set("id", ID);
  fd.set("key", "community-only");
  fd.set("name", "Community only");
  fd.set("grantType", "course");
  fd.set("headline", "A program that lives in Circle");
  fd.set("prices", JSON.stringify([PRICE]));
  fd.set("currency", "usd");
  fd.set("acceptLabel", "Yes, add this");
  fd.set("declineLabel", "No thanks");
  for (const empty of ["grantProductId", "grantAppId", "grantEntitlementKey", "description", "imageUrl", "bullets", "pageAltOfferId", "activecampaignTagId", "activecampaignTrialTagId", "activecampaignCancelledTagId", "otoBody", "otoVideoUrl"]) fd.set(empty, "");
  for (const [k, v] of entries) fd.append(k, v);
  return fd;
}
const sentInput = () => updated.mock.calls[0][1] as Record<string, unknown>;

beforeEach(() => {
  updated.mockClear();
  stored.offer = { circleAccessGroupIds: [] };
  stored.holders = 0;
});

describe("an offer that gives nothing but the community", () => {
  it("saves with no course, as long as a Circle group is ticked", async () => {
    const res = await saveOffer({}, form([["circleFields", "1"], ["circleAccessGroupIds", "180357"], ["circleLandingSpace", "founders-2027"]]));
    expect(res.error, res.error).toBeFalsy();
    expect(sentInput()).toMatchObject({ grantType: "course", courseIds: [], circleAccessGroupIds: [180357], circleLandingSpace: "founders-2027" });
  });

  it("is refused with no course and no group: the buyer would get nothing", async () => {
    const res = await saveOffer({}, form([["circleFields", "1"]]));
    expect(res.error).toContain("at least one course or one Circle group");
    expect(updated).not.toHaveBeenCalled();
  });
});

describe("a save from a form with no Circle section", () => {
  it("leaves the stored groups alone, and still counts them as something the buyer gets", async () => {
    stored.offer = { circleAccessGroupIds: [180357] };
    const res = await saveOffer({}, form([]));
    expect(res.error, res.error).toBeFalsy();
    expect(sentInput()).not.toHaveProperty("circleAccessGroupIds");
    expect(sentInput()).not.toHaveProperty("circleLandingSpace");
  });
});

describe("changing the groups of an offer people already hold", () => {
  it("says how many members will be brought into step", async () => {
    stored.holders = 12;
    const res = await saveOffer({}, form([["circleFields", "1"], ["circleAccessGroupIds", "180357"]]));
    expect(res.notice).toContain("12 members who hold this offer");
  });

  it("says nothing when the groups did not change", async () => {
    stored.offer = { circleAccessGroupIds: [180357] };
    stored.holders = 12;
    const res = await saveOffer({}, form([["circleFields", "1"], ["circleAccessGroupIds", "180357"]]));
    expect(res).toEqual({ saved: true });
  });
});
