// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * The read-only switch on a member's page (18 Nov 2026).
 * Spec: docs/superpowers/specs/2026-11-18-journeys-and-read-only-login-design.md
 */

const setMemberViewer = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/admin-guard", () => ({
  requireAdmin: async () => ({ id: "admin", email: "owner@example.test" }),
  isAdminEmail: (e: string) => e === "owner@example.test",
}));
vi.mock("@/lib/members", async (actual) => ({ ...(await actual<typeof import("@/lib/members")>()), setMemberViewer }));

const circle = vi.hoisted(() => ({
  enabled: true,
  sync: vi.fn(async (_id: string, _o: unknown) => {}),
  use: vi.fn(async (_id: string, _email: string): Promise<{ ok: true; memberId: number } | { ok: false; error: string }> => ({ ok: true, memberId: 77 })),
}));
vi.mock("@/lib/circle", () => ({ circleEnabled: () => circle.enabled }));
vi.mock("@/lib/circle-sync", () => ({ syncCircleAccess: circle.sync, switchCircleAccount: circle.use, releaseCircleAccess: async () => {} }));

const { toggleViewerAction, circleCheckAction, circleAccountAction } = await import("@/app/admin/members/actions");
const form = (o: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(o)) fd.set(k, v);
  return fd;
};

beforeEach(() => setMemberViewer.mockClear());

describe("the read-only switch", () => {
  it("gives read-only access", async () => {
    await toggleViewerAction(form({ userId: "u1", email: "ads@example.test", makeViewer: "true" }));
    expect(setMemberViewer).toHaveBeenCalledWith("u1", true);
  });

  it("takes it away", async () => {
    await toggleViewerAction(form({ userId: "u1", email: "ads@example.test", makeViewer: "false" }));
    expect(setMemberViewer).toHaveBeenCalledWith("u1", false);
  });

  it("leaves an environment admin alone: the flag would say something the guard ignores", async () => {
    await toggleViewerAction(form({ userId: "o1", email: "owner@example.test", makeViewer: "true" }));
    expect(setMemberViewer).not.toHaveBeenCalled();
  });

  it("writes nothing without a member", async () => {
    await toggleViewerAction(form({ email: "ads@example.test", makeViewer: "true" }));
    expect(setMemberViewer).not.toHaveBeenCalled();
  });
});

describe("a member's Circle tools", () => {
  beforeEach(() => {
    circle.enabled = true;
    circle.sync.mockClear();
    circle.use.mockClear();
  });

  it("checks Circle again by asking it, and reports a failure instead of queueing it", async () => {
    const out = await circleCheckAction({}, form({ userId: "u1" }));
    expect(circle.sync).toHaveBeenCalledWith("u1", { verify: true, queueOnFailure: false });
    expect(out.message).toContain("match");
    circle.sync.mockRejectedValueOnce(new Error("Circle member groups failed (500)"));
    expect((await circleCheckAction({}, form({ userId: "u1" }))).error).toContain("500");
  });

  it("says so when Circle is not connected", async () => {
    circle.enabled = false;
    expect(await circleCheckAction({}, form({ userId: "u1" }))).toEqual({ error: "Circle is not connected." });
    expect(circle.sync).not.toHaveBeenCalled();
  });

  it("points the member at the Circle account staff name, and passes on why it could not", async () => {
    expect((await circleAccountAction({}, form({ userId: "u1", circleEmail: "real@example.test" }))).message).toContain("77");
    expect(circle.use).toHaveBeenCalledWith("u1", "real@example.test");
    circle.use.mockResolvedValueOnce({ ok: false, error: "Circle has no member with that email." });
    expect(await circleAccountAction({}, form({ userId: "u1", circleEmail: "x@example.test" }))).toEqual({ error: "Circle has no member with that email." });
  });
});
