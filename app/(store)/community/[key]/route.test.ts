import { describe, it, expect, beforeEach, vi } from "vitest";

/** /community/{key}: the readable link resolves what it names, then opens it as /community does. */
const state = vi.hoisted(() => ({
  ref: { kind: "offer", id: "00cbf8c6-b718-4053-9f2d-beb9d2953b2e", name: "Founders 2027", key: "founders-2027" } as null | { kind: "offer" | "product"; id: string; name: string; key: string },
  opened: [] as { pick: unknown; back: string }[],
}));
vi.mock("@/lib/community-link", () => ({ resolveCommunityKey: async () => state.ref }));
vi.mock("@/lib/community-open", async (actual) => ({
  isPrefetch: (await actual<typeof import("@/lib/community-open")>()).isPrefetch,
  openCommunity: async (_req: Request, pick: unknown, back: string) => {
    state.opened.push({ pick, back });
    return new Response(null, { status: 303, headers: { Location: "opened" } });
  },
}));

const { GET } = await import("@/app/(store)/community/[key]/route");
const get = (key: string, headers: Record<string, string> = {}) =>
  GET(new Request(`https://container.internal/community/${key}`, { headers }), { params: Promise.resolve({ key }) });

beforeEach(() => {
  state.ref = { kind: "offer", id: "00cbf8c6-b718-4053-9f2d-beb9d2953b2e", name: "Founders 2027", key: "founders-2027" };
  state.opened = [];
});

describe("the readable community link", () => {
  it("opens the offer it names, coming back to the readable address after a sign-in", async () => {
    const res = await get("founders-2027");
    expect(res.headers.get("location")).toBe("opened");
    expect(state.opened).toEqual([{ pick: { offerId: "00cbf8c6-b718-4053-9f2d-beb9d2953b2e" }, back: "/community/founders-2027" }]);
  });

  it("opens a product by its id", async () => {
    state.ref = { kind: "product", id: "p-1", name: "X", key: "x" };
    await get("x");
    expect(state.opened[0].pick).toEqual({ productId: "p-1" });
  });

  it("sends an unknown key to the library", async () => {
    state.ref = null;
    const res = await get("nope");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/library");
    expect(state.opened).toEqual([]);
  });

  it("makes no ticket for a prefetch", async () => {
    const res = await get("founders-2027", { "next-router-prefetch": "1" });
    expect(res.status).toBe(204);
    expect(state.opened).toEqual([]);
  });
});
