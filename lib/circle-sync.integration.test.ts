import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createServiceClient } from "@/lib/supabase/server";
import { getStoreId } from "@/lib/store";
import { communityCardsFor, communityTarget, queueCircleSyncForProduct, syncCircleAccess } from "@/lib/circle-sync";

const canRun = !!process.env.SUPABASE_SERVICE_ROLE_KEY;
const stamp = Date.now();
const EMAIL = `zz-circle-${stamp}@example.test`;
const MEMBER = 4242;
const realFetch = globalThis.fetch;

/**
 * Keeping Circle in step with what a member owns.
 *
 * Circle is a mocked `fetch` that behaves like the real thing for one member:
 * it remembers which groups they are in. The store's own rows are real.
 */
describe.skipIf(!canRun)("syncCircleAccess (integration)", () => {
  const db = () => createServiceClient();
  let storeId: string;
  const userId = crypto.randomUUID();
  const productA = crypto.randomUUID(); // names groups 501 and 502
  const productB = crypto.randomUUID(); // names group 502
  let inCircle: Set<number>;
  let memberExists: boolean;
  let calls: { method: string; path: string; body: unknown }[];
  let failNext: number | null;

  const own = async (productId: string, status = "active") => {
    // The unique index on (store, user, product) is partial, so an upsert cannot name it.
    await db().from("ownership").delete().eq("user_id", userId).eq("product_id", productId);
    const { error } = await db().from("ownership").insert({ store_id: storeId, user_id: userId, product_id: productId, source: "grant", status });
    if (error) throw new Error(`fixture ownership: ${error.message}`);
  };
  const grants = async () => ((await db().from("circle_grants").select("access_group_id").eq("user_id", userId).order("access_group_id")).data ?? []).map((r) => r.access_group_id as number);
  const sent = (method: string) => calls.filter((c) => c.method === method).map((c) => c.path);

  beforeAll(async () => {
    storeId = await getStoreId();
    await db().from("users").insert({ id: userId, store_id: storeId, email: EMAIL, username: "Zz Circle" });
    for (const [id, groups] of [[productA, [501, 502]], [productB, [502]]] as const) {
      const { error } = await db().from("products").insert({ id, store_id: storeId, slug: `zz-circle-${stamp}-${id.slice(0, 6)}`, title: "zz circle fixture", price_cents: 100, status: "draft", circle_access_group_ids: groups });
      if (error) throw new Error(`fixture product: ${error.message}`);
    }
  });

  beforeEach(() => {
    vi.stubEnv("CIRCLE_ADMIN_TOKEN", "admin-token");
    inCircle = new Set();
    memberExists = false;
    calls = [];
    failNext = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit = {}) => {
        const u = new URL(String(url));
        // The store's own database goes through fetch too; only Circle is played here.
        if (!u.hostname.endsWith("circle.so")) return realFetch(url, init);
        const method = init.method ?? "GET";
        const path = u.pathname.replace("/api/admin/v2", "") + u.search;
        const body = typeof init.body === "string" ? JSON.parse(init.body) : null;
        calls.push({ method, path, body });
        const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status });
        if (failNext !== null) { const s = failNext; failNext = null; return json(s, { message: "Circle is having a day" }); }
        if (method === "GET" && path.startsWith("/community_members/search")) return memberExists ? json(200, { id: MEMBER, email: EMAIL }) : json(404, { message: "Community member not found" });
        if (method === "POST" && path === "/community_members") { memberExists = true; return json(201, { community_member: { id: MEMBER } }); }
        if (method === "GET" && path.startsWith(`/community_members/${MEMBER}/access_groups`)) return json(200, { records: [...inCircle].map((id) => ({ id, name: `g${id}`, status: "active" })), has_next_page: false });
        const m = /^\/access_groups\/(\d+)\/community_members/.exec(path);
        if (m && method === "POST") { inCircle.add(Number(m[1])); return json(200, { message: "added" }); }
        if (m && method === "DELETE") { const had = inCircle.delete(Number(m[1])); return had ? json(200, { message: "removed" }) : json(404, { message: "Missing record: access group community member" }); }
        return json(500, { message: `no stub for ${method} ${path}` });
      }),
    );
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await db().from("circle_grants").delete().eq("user_id", userId);
    await db().from("circle_members").delete().eq("user_id", userId);
    await db().from("ownership").delete().eq("user_id", userId);
    await db().from("error_events").delete().eq("source", "circle").contains("context", { userId });
  });

  afterAll(async () => {
    await db().from("users").delete().eq("id", userId);
    await db().from("products").delete().in("id", [productA, productB]);
  });

  it("does nothing at all without a token", async () => {
    vi.unstubAllEnvs();
    await own(productA);
    await syncCircleAccess(userId);
    expect(calls).toEqual([]);
    expect(await grants()).toEqual([]);
  });

  it("makes the member, adds the product's groups and remembers that it did", async () => {
    await own(productA);
    await syncCircleAccess(userId);
    expect(calls[0].path).toContain("/community_members/search?email=");
    expect(calls[1]).toMatchObject({ method: "POST", path: "/community_members", body: { email: EMAIL, name: "Zz Circle", skip_invitation: false } });
    expect([...inCircle].sort()).toEqual([501, 502]);
    expect(await grants()).toEqual([501, 502]);
    const { data } = await db().from("circle_members").select("community_member_id").eq("user_id", userId).single();
    expect(Number(data?.community_member_id)).toBe(MEMBER);
  });

  it("is safe to run twice: the second run sends nothing", async () => {
    await own(productA);
    await syncCircleAccess(userId);
    calls = [];
    await syncCircleAccess(userId);
    expect(calls).toEqual([]);
  });

  it("removes only the groups nothing owned still names", async () => {
    await own(productA);
    await own(productB);
    await syncCircleAccess(userId);
    await own(productA, "canceled");
    calls = [];
    await syncCircleAccess(userId);
    expect(sent("DELETE")).toEqual([`/access_groups/501/community_members?community_member_id=${MEMBER}`]);
    expect([...inCircle]).toEqual([502]);
    expect(await grants()).toEqual([502]);
  });

  it("keeps a past-due member in, and takes a cancelled one out", async () => {
    await own(productB);
    await syncCircleAccess(userId);
    await own(productB, "past_due");
    await syncCircleAccess(userId);
    expect([...inCircle]).toEqual([502]);
    await own(productB, "canceled");
    await syncCircleAccess(userId);
    expect([...inCircle]).toEqual([]);
    expect(await grants()).toEqual([]);
  });

  it("never claims, and so never later removes, a group the member already had from Circle", async () => {
    memberExists = true;
    inCircle.add(502); // bought through Circle's own checkout
    await own(productB);
    await syncCircleAccess(userId);
    expect(sent("POST")).toEqual([]);
    expect(await grants()).toEqual([]);
    await own(productB, "canceled");
    await syncCircleAccess(userId);
    expect(sent("DELETE")).toEqual([]);
    expect([...inCircle]).toEqual([502]);
  });

  it("never deletes, bans or deactivates a member", async () => {
    await own(productA);
    await syncCircleAccess(userId);
    await own(productA, "canceled");
    await syncCircleAccess(userId);
    for (const c of calls.filter((x) => x.method === "DELETE")) expect(c.path).toMatch(/^\/access_groups\/\d+\/community_members\?community_member_id=\d+$/);
    expect(calls.some((c) => /ban_member|delete_member/.test(c.path) || (c.method !== "GET" && c.method !== "POST" && c.path.startsWith("/community_members")))).toBe(false);
  });

  it("queues a retry and does not throw when Circle fails", async () => {
    await own(productA);
    failNext = 500;
    await expect(syncCircleAccess(userId)).resolves.toBeUndefined();
    const { data } = await db().from("error_events").select("job_kind, job_payload, source").eq("source", "circle").contains("context", { userId });
    expect(data).toHaveLength(1);
    expect(data?.[0]).toMatchObject({ job_kind: "circle_sync", job_payload: { userId } });
    expect(await grants()).toEqual([]);
  });

  it("queues one sync per live holder when a product's groups change", async () => {
    await own(productA);
    expect(await queueCircleSyncForProduct(productA)).toBe(1);
    const { data } = await db().from("error_events").select("job_kind, job_payload").eq("source", "circle").contains("context", { userId, productId: productA });
    expect(data).toEqual([{ job_kind: "circle_sync", job_payload: { userId } }]);
    await own(productA, "canceled");
    expect(await queueCircleSyncForProduct(productA)).toBe(0);
  });

  it("opens the community only for a member who holds a product that names groups", async () => {
    vi.stubEnv("CIRCLE_COMMUNITY_URL", "https://home.example.test");
    expect(await communityTarget(userId, productA)).toBeNull();
    expect(await communityCardsFor(userId)).toEqual([]);
    await own(productA);
    await syncCircleAccess(userId);
    expect(await communityTarget(userId, productA)).toEqual({ memberId: MEMBER, landing: null });
    expect(await communityCardsFor(userId)).toEqual([{ productId: productA, title: "zz circle fixture" }]);
    await db().from("products").update({ circle_landing_space: "zz-space" }).eq("id", productA);
    // The landing comes from the product the member owns, whatever id the address carried.
    expect(await communityTarget(userId, crypto.randomUUID())).toEqual({ memberId: MEMBER, landing: "zz-space" });
    await db().from("products").update({ circle_landing_space: null }).eq("id", productA);
    await own(productA, "canceled");
    expect(await communityTarget(userId, productA)).toBeNull();
  });

  it("throws instead when it is the retry itself running", async () => {
    await own(productA);
    failNext = 500;
    await expect(syncCircleAccess(userId, { queueOnFailure: false })).rejects.toThrow(/500/);
    const { data } = await db().from("error_events").select("id").eq("source", "circle").contains("context", { userId });
    expect(data).toHaveLength(0);
  });
});
