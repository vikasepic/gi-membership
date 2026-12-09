import { it, expect, vi, afterEach } from "vitest";

vi.mock("@/lib/retry", () => ({ runDueJobs: vi.fn(async () => ({})) }));
vi.mock("@/lib/leads", () => ({ flushDueLeads: vi.fn(async () => ({})) }));
vi.mock("@/lib/subscription-reconcile", () => ({ repairSubscriptionDrift: vi.fn(async () => ({ repaired: [], skipped: [] })) }));
vi.mock("@/lib/post-purchase-send", () => ({ sweepPostPurchaseEmails: vi.fn(async () => ({ sent: 0, skipped: 0 })) }));
const due = vi.hoisted(() => vi.fn(async () => ({ sent: 2, skipped: 1, failed: 0 })));
const requeue = vi.hoisted(() => vi.fn(async () => 3));
vi.mock("@/lib/post-purchase-sequences", () => ({ sendDueSequenceEmails: due, requeueMissedSequences: requeue }));

const endDated = vi.hoisted(() => vi.fn(async () => ({ ended: 4 })));
vi.mock("@/lib/dated-access", () => ({ endDatedAccess: endDated }));

const { POST } = await import("@/app/api/cron/retry/route");
afterEach(() => vi.unstubAllEnvs());

it("the 5-minute retry cron sends due sequence emails and reports what happened", async () => {
  vi.stubEnv("CRON_SECRET", "test-secret");
  const res = await POST(new Request("http://localhost/api/cron/retry", { method: "POST", headers: { authorization: "Bearer test-secret" } }));
  expect(due).toHaveBeenCalledTimes(1);
  // Missed sequences are queued first, so this same run can already send them.
  expect(requeue).toHaveBeenCalledTimes(1);
  expect(requeue.mock.invocationCallOrder[0]).toBeLessThan(due.mock.invocationCallOrder[0]);
  expect(await res.json()).toMatchObject({ ok: true, sequenceRequeued: 3, sequenceSent: 2, sequenceSkipped: 1, sequenceFailed: 0 });
});

it("the same sweep ends one-payment access whose months are up, so no separate job has to be remembered", async () => {
  vi.stubEnv("CRON_SECRET", "test-secret");
  endDated.mockClear();
  const res = await POST(new Request("http://localhost/api/cron/retry", { method: "POST", headers: { authorization: "Bearer test-secret" } }));
  expect(endDated).toHaveBeenCalledTimes(1);
  expect(await res.json()).toMatchObject({ ok: true, datedAccessEnded: 4 });
});

it("ends nobody's access for a caller without the secret", async () => {
  vi.stubEnv("CRON_SECRET", "test-secret");
  endDated.mockClear();
  const res = await POST(new Request("http://localhost/api/cron/retry", { method: "POST", headers: { authorization: "Bearer wrong" } }));
  expect(res.status).toBe(401);
  expect(endDated).not.toHaveBeenCalled();
});

it("a failure ending dated access does not stop the emails that come after it in the same sweep", async () => {
  // Found in review: this sweep is also how welcome emails and sequences go
  // out. A new step must not be able to take the old ones down with it.
  vi.stubEnv("CRON_SECRET", "test-secret");
  due.mockClear();
  endDated.mockRejectedValueOnce(new Error("database unreachable"));
  const res = await POST(new Request("http://localhost/api/cron/retry", { method: "POST", headers: { authorization: "Bearer test-secret" } }));
  expect(due).toHaveBeenCalledTimes(1);
  expect(await res.json()).toMatchObject({ ok: true, datedAccessEnded: 0, sequenceSent: 2 });
});
