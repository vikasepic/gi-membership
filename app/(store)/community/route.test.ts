import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * "Open the community": the store asks Circle for a one-hour ticket for this
 * member and sends the browser to Circle's cookie address, which signs them
 * in. The ticket is made on the click and never stored or logged.
 */
const state = vi.hoisted(() => ({
  user: { id: "u1", viewingAs: false } as { id: string; viewingAs: boolean } | null,
  target: { memberId: 77, landing: "founders-2027" } as { memberId: number; landing: string | null } | null,
  base: "https://home.example.test" as string | null,
  token: "ticket-abc" as string | Error,
  asked: [] as { productId?: string | null; offerId?: string | null }[],
  errors: [] as Record<string, unknown>[],
}));
vi.mock("@/lib/view-as", () => ({ viewer: async () => state.user }));
vi.mock("@/lib/circle-sync", () => ({ communityTarget: async (_u: string, pick: { productId?: string | null; offerId?: string | null }) => (state.asked.push(pick), state.target) }));
vi.mock("@/lib/circle", () => ({
  communityUrl: () => state.base,
  memberToken: async () => {
    if (state.token instanceof Error) throw state.token;
    return state.token;
  },
}));
vi.mock("@/lib/errors", () => ({ recordError: async (e: Record<string, unknown>) => void state.errors.push(e), messageOf: (e: unknown) => (e instanceof Error ? e.message : String(e)) }));

const { GET } = await import("@/app/(store)/community/route");
const PRODUCT = "4ed6267c-e2a5-421c-95df-9641b1933f51";
const OFFER = "00cbf8c6-b718-4053-9f2d-beb9d2953b2e";
const get = (query = `?p=${PRODUCT}`, headers: Record<string, string> = {}) => GET(new Request(`https://container.internal/community${query}`, { headers }));

beforeEach(() => {
  state.user = { id: "u1", viewingAs: false };
  state.target = { memberId: 77, landing: "founders-2027" };
  state.base = "https://home.example.test";
  state.token = "ticket-abc";
  state.asked = [];
  state.errors = [];
});

describe("opening the community", () => {
  it("signs the member in and lands them in the product's space", async () => {
    const res = await get();
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://home.example.test/session/cookies?access_token=ticket-abc&redirect_path=%2Fc%2Ffounders-2027");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(state.asked).toEqual([{ productId: PRODUCT, offerId: null }]);
  });

  it("opens from an offer the same way", async () => {
    const res = await get(`?o=${OFFER}`);
    expect(res.status).toBe(303);
    expect(state.asked).toEqual([{ productId: null, offerId: OFFER }]);
    state.user = null;
    expect((await get(`?o=${OFFER}`)).headers.get("location")).toBe(`/login?next=${encodeURIComponent(`/community?o=${OFFER}`)}`);
  });

  it("makes no ticket for a prefetch: only a press signs anyone in", async () => {
    const prefetches: Record<string, string>[] = [{ "next-router-prefetch": "1" }, { "sec-purpose": "prefetch;prerender" }, { purpose: "prefetch" }];
    for (const headers of prefetches) {
      const res = await get(undefined, headers);
      expect(res.status).toBe(204);
      expect(res.headers.get("location")).toBeNull();
    }
    expect(state.asked).toEqual([]);
  });

  it("lands on the community's home when the product names no space", async () => {
    state.target = { memberId: 77, landing: null };
    expect((await get()).headers.get("location")).toBe("https://home.example.test/session/cookies?access_token=ticket-abc");
  });

  it("sends someone signed out to log in, and back here after", async () => {
    state.user = null;
    expect((await get()).headers.get("location")).toBe(`/login?next=${encodeURIComponent(`/community?p=${PRODUCT}`)}`);
  });

  it("never carries anything but a product id back through the login", async () => {
    state.user = null;
    expect((await get("?p=https://evil.test")).headers.get("location")).toBe(`/login?next=${encodeURIComponent("/community")}`);
  });

  it("refuses under View as: an admin is never signed into Circle as the member", async () => {
    state.user = { id: "u1", viewingAs: true };
    const res = await get();
    expect(res.headers.get("location")).toBe("/library?offer=viewing_as");
    expect(state.asked).toEqual([]);
  });

  it("sends a member with no community to the library", async () => {
    state.target = null;
    expect((await get()).headers.get("location")).toBe("/library");
  });

  it("falls back to Circle's own login when the ticket cannot be made, and logs it without the ticket", async () => {
    state.token = new Error("Circle sign-in ticket failed (500)");
    const res = await get();
    expect(res.headers.get("location")).toBe("https://home.example.test");
    expect(state.errors).toHaveLength(1);
    expect(JSON.stringify(state.errors[0])).not.toContain("ticket-abc");
    expect(state.errors[0]).toMatchObject({ source: "circle", context: { userId: "u1" } });
  });
});
