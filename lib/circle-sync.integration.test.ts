import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createServiceClient } from "@/lib/supabase/server";
import { getStoreId } from "@/lib/store";
import {
  communityCardsFor,
  communityTarget,
  countCircleHolders,
  purchaseOpensCommunity,
  reconcileCircle,
  releaseCircleAccess,
  syncCircleAccess,
  switchCircleAccount,
} from "@/lib/circle-sync";

const canRun = !!process.env.SUPABASE_SERVICE_ROLE_KEY;
const stamp = Date.now();
const EMAIL = `zz-circle-${stamp}@example.test`;
const OTHER_EMAIL = `zz-circle-other-${stamp}@example.test`;
const realFetch = globalThis.fetch;

/**
 * Keeping Circle in step with what a member holds.
 *
 * Circle is played by a small fake that behaves like the real thing: members
 * by email, the groups each is in, a member that can be removed, a group that
 * can be archived. The store's own rows are real.
 */
describe.skipIf(!canRun)("Circle access (integration)", () => {
  const db = () => createServiceClient();
  let storeId: string;
  const userId = crypto.randomUUID();
  const productA = crypto.randomUUID(); // names groups 501 and 502
  const productB = crypto.randomUUID(); // names group 502
  const offerC = crypto.randomUUID(); // gives courses; names group 503, lands on zz-offer-space
  const offerD = crypto.randomUUID(); // gives product B; names 599, which must never count

  // The fake Circle.
  let members: Map<string, number>;
  let groupsOf: Map<number, Set<number>>;
  let gone: Set<number>;
  let archived: Set<number>;
  let nextId: number;
  let calls: { method: string; path: string; body: unknown }[];
  let failNext: number | null;
  const memberId = () => members.get(EMAIL)!;
  const inCircle = (id = memberId()) => [...(groupsOf.get(id) ?? [])].sort((a, b) => a - b);
  const join = (email: string, groups: number[] = []) => {
    const id = nextId++;
    members.set(email, id);
    groupsOf.set(id, new Set(groups));
    return id;
  };

  const own = async (target: { product?: string; offer?: string; both?: [string, string] }, status = "active") => {
    const q = db().from("ownership").delete().eq("user_id", userId);
    if (target.product) await q.eq("product_id", target.product);
    else if (target.both) await q.eq("product_id", target.both[0]);
    else await q.eq("offer_id", target.offer!).is("product_id", null);
    const row = target.product
      ? { product_id: target.product }
      : target.both
        ? { product_id: target.both[0], offer_id: target.both[1] }
        : { offer_id: target.offer };
    const { error } = await db().from("ownership").insert({ store_id: storeId, user_id: userId, source: "grant", status, ...row });
    if (error) throw new Error(`fixture ownership: ${error.message}`);
  };
  const grants = async () =>
    ((await db().from("circle_grants").select("access_group_id, ours").eq("user_id", userId).order("access_group_id")).data ?? []).map((r) => `${r.access_group_id}${r.ours ? "" : ":theirs"}`);
  const sent = (method: string) => calls.filter((c) => c.method === method).map((c) => c.path);
  const errorsFor = async () => (await db().from("error_events").select("job_kind, job_payload, message, resolved_at").eq("source", "circle").contains("context", { userId })).data ?? [];
  const due = async () => (((await db().rpc("circle_sync_due", { p_limit: 1000 })).data ?? []) as { user_id: string }[]).some((r) => r.user_id === userId);

  beforeAll(async () => {
    storeId = await getStoreId();
    await db().from("users").insert({ id: userId, store_id: storeId, email: EMAIL, username: "Zz Circle" });
    for (const [id, groups] of [[productA, [501, 502]], [productB, [502]]] as const) {
      const { error } = await db().from("products").insert({ id, store_id: storeId, slug: `zz-circle-${stamp}-${id.slice(0, 6)}`, title: `zz circle product ${id === productA ? "A" : "B"}`, price_cents: 100, status: "draft", circle_access_group_ids: groups });
      if (error) throw new Error(`fixture product: ${error.message}`);
    }
    const offer = (id: string, extra: Record<string, unknown>) => ({ id, store_id: storeId, key: `zz-circle-${stamp}-${id.slice(0, 6)}`, name: `zz circle offer ${id === offerC ? "C" : "D"}`, billing_type: "one_time", price_cents: 100, currency: "usd", headline: "fixture", description: "fixture", active: false, ...extra });
    const { error } = await db().from("offers").insert([
      offer(offerC, { grant_type: "course", circle_access_group_ids: [503], circle_landing_space: "zz-offer-space" }),
      offer(offerD, { grant_type: "product", grant_product_id: productB, circle_access_group_ids: [599] }),
    ]);
    if (error) throw new Error(`fixture offers: ${error.message}`);
  });

  beforeEach(() => {
    vi.stubEnv("CIRCLE_ADMIN_TOKEN", "admin-token");
    vi.stubEnv("CIRCLE_COMMUNITY_URL", "https://home.example.test");
    members = new Map();
    groupsOf = new Map();
    gone = new Set();
    archived = new Set();
    nextId = 4000;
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
        const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
        calls.push({ method, path, body });
        const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status });
        if (failNext !== null) {
          const s = failNext;
          failNext = null;
          return json(s, { message: "Circle is having a day" });
        }
        if (method === "GET" && path.startsWith("/community_members/search")) {
          const email = u.searchParams.get("email") ?? "";
          const id = members.get(email);
          return id && !gone.has(id) ? json(200, { id, email }) : json(404, { message: "Community member not found" });
        }
        if (method === "POST" && path === "/community_members") {
          const email = String(body?.email);
          const existing = members.get(email);
          const id = existing && !gone.has(existing) ? existing : join(email);
          return json(201, { community_member: { id } });
        }
        const mg = /^\/community_members\/(\d+)\/access_groups/.exec(path);
        if (mg && method === "GET") {
          const id = Number(mg[1]);
          if (gone.has(id) || !groupsOf.has(id)) return json(404, { message: "Missing record: community member" });
          return json(200, { records: [...groupsOf.get(id)!].map((g) => ({ id: g, name: `g${g}`, status: "active" })), has_next_page: false });
        }
        const m = /^\/access_groups\/(\d+)\/community_members/.exec(path);
        if (m && (method === "POST" || method === "DELETE")) {
          const group = Number(m[1]);
          const id = Number(method === "POST" ? body?.community_member_id : u.searchParams.get("community_member_id"));
          if (archived.has(group)) return json(404, { message: "Missing record: access group" });
          if (gone.has(id) || !groupsOf.has(id)) return json(404, { message: "Missing record: user" });
          if (method === "POST") {
            groupsOf.get(id)!.add(group);
            return json(200, { message: "added" });
          }
          return groupsOf.get(id)!.delete(group) ? json(200, { message: "removed" }) : json(404, { message: "Missing record: access group community member" });
        }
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
    await db().from("offers").delete().in("id", [offerC, offerD]);
    await db().from("products").delete().in("id", [productA, productB]);
  });

  describe("the everyday sync", () => {
    it("does nothing at all without a token", async () => {
      vi.unstubAllEnvs();
      await own({ product: productA });
      await syncCircleAccess(userId);
      expect(calls).toEqual([]);
      expect(await grants()).toEqual([]);
    });

    it("makes the member, adds the product's groups and remembers that it did", async () => {
      await own({ product: productA });
      await syncCircleAccess(userId);
      expect(calls[0].path).toContain("/community_members/search?email=");
      expect(calls[1]).toMatchObject({ method: "POST", path: "/community_members", body: { email: EMAIL, name: "Zz Circle", skip_invitation: false } });
      expect(inCircle()).toEqual([501, 502]);
      expect(await grants()).toEqual(["501", "502"]);
      const { data } = await db().from("circle_members").select("community_member_id").eq("user_id", userId).single();
      expect(Number(data?.community_member_id)).toBe(memberId());
    });

    it("uses the member Circle already has for that email and does not invite them again", async () => {
      join(EMAIL);
      await own({ product: productB });
      await syncCircleAccess(userId);
      expect(sent("POST")).toEqual([`/access_groups/502/community_members`]);
      expect(inCircle()).toEqual([502]);
    });

    it("is safe to run twice: the second run sends nothing", async () => {
      await own({ product: productA });
      await syncCircleAccess(userId);
      calls = [];
      await syncCircleAccess(userId);
      expect(calls).toEqual([]);
    });

    it("removes only the groups nothing held still names", async () => {
      await own({ product: productA });
      await own({ product: productB });
      await syncCircleAccess(userId);
      await own({ product: productA }, "canceled");
      calls = [];
      await syncCircleAccess(userId);
      expect(sent("DELETE")).toEqual([`/access_groups/501/community_members?community_member_id=${memberId()}`]);
      expect(inCircle()).toEqual([502]);
      expect(await grants()).toEqual(["502"]);
    });

    it("keeps a trialing and a past-due member in, and takes a cancelled one out", async () => {
      await own({ product: productB }, "trialing");
      await syncCircleAccess(userId);
      expect(inCircle()).toEqual([502]);
      await own({ product: productB }, "past_due");
      await syncCircleAccess(userId);
      expect(inCircle()).toEqual([502]);
      await own({ product: productB }, "canceled");
      await syncCircleAccess(userId);
      expect(inCircle()).toEqual([]);
      expect(await grants()).toEqual([]);
    });

    it("takes them out when the row is deleted outright, as a refund does", async () => {
      await own({ product: productB });
      await syncCircleAccess(userId);
      await db().from("ownership").delete().eq("user_id", userId);
      await syncCircleAccess(userId);
      expect(inCircle()).toEqual([]);
    });

    it("never deletes, bans or deactivates a member", async () => {
      await own({ product: productA });
      await syncCircleAccess(userId);
      await own({ product: productA }, "canceled");
      await syncCircleAccess(userId);
      for (const c of calls.filter((x) => x.method === "DELETE")) expect(c.path).toMatch(/^\/access_groups\/\d+\/community_members\?community_member_id=\d+$/);
      expect(calls.some((c) => /ban_member|delete_member/.test(c.path) || (c.method !== "GET" && c.method !== "POST" && c.path.startsWith("/community_members")))).toBe(false);
      expect(members.has(EMAIL)).toBe(true);
    });
  });

  describe("a group the member already had from Circle", () => {
    it("is remembered as theirs, asked about once, and never removed", async () => {
      join(EMAIL, [502]); // bought through Circle's own checkout
      await own({ product: productB });
      await syncCircleAccess(userId);
      expect(sent("POST")).toEqual([]);
      expect(await grants()).toEqual(["502:theirs"]);
      // Settled: nothing is asked again, and the sweep does not see them as out of step.
      calls = [];
      await syncCircleAccess(userId);
      expect(calls).toEqual([]);
      expect(await due()).toBe(false);
      // Their access here ends. Circle is not touched; the record goes.
      await own({ product: productB }, "canceled");
      await syncCircleAccess(userId);
      expect(sent("DELETE")).toEqual([]);
      expect(inCircle()).toEqual([502]);
      expect(await grants()).toEqual([]);
    });

    it("keeps the two kinds apart on one member", async () => {
      join(EMAIL, [502]);
      await own({ product: productA }); // wants 501 and 502
      await syncCircleAccess(userId);
      expect(await grants()).toEqual(["501", "502:theirs"]);
      await own({ product: productA }, "canceled");
      await syncCircleAccess(userId);
      expect(inCircle()).toEqual([502]);
    });
  });

  describe("an offer that names groups", () => {
    it("opens them for an offer that gives no product, and closes them when it ends", async () => {
      await own({ offer: offerC });
      await syncCircleAccess(userId);
      expect(inCircle()).toEqual([503]);
      expect(await grants()).toEqual(["503"]);
      await own({ offer: offerC }, "canceled");
      await syncCircleAccess(userId);
      expect(inCircle()).toEqual([]);
    });

    it("is never read on a product's row, so a staff grant or a second offer cannot take a buyer out", async () => {
      await own({ both: [productB, offerD] }); // bought offer D, which gives product B
      await syncCircleAccess(userId);
      expect(inCircle()).toEqual([502]); // the product's group; never the offer's 599
      // Staff grant the product again and the row forgets which offer wrote it.
      await db().from("ownership").update({ offer_id: null }).eq("user_id", userId).eq("product_id", productB);
      calls = [];
      await syncCircleAccess(userId);
      expect(calls).toEqual([]);
      expect(inCircle()).toEqual([502]);
    });
  });

  describe("when Circle does not cooperate", () => {
    it("queues a retry and does not throw", async () => {
      await own({ product: productA });
      failNext = 500;
      await expect(syncCircleAccess(userId)).resolves.toBe(false);
      const rows = await errorsFor();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ job_kind: "circle_sync", job_payload: { userId } });
      expect(await grants()).toEqual([]);
    });

    it("throws instead when it is the retry itself running, and queues nothing more", async () => {
      await own({ product: productA });
      failNext = 500;
      await expect(syncCircleAccess(userId, { queueOnFailure: false })).rejects.toThrow(/500/);
      expect(await errorsFor()).toHaveLength(0);
    });

    it("adds the groups it can when one has been archived, and reports the one it could not", async () => {
      archived.add(501);
      await own({ product: productA });
      await syncCircleAccess(userId);
      expect(inCircle()).toEqual([502]);
      expect(await grants()).toEqual(["502"]);
      const rows = await errorsFor();
      expect(rows).toHaveLength(1);
      expect(rows[0].message).toContain("group 501");
    });

    it("starts again from the email when the member it remembered was removed in Circle", async () => {
      await own({ product: productB });
      await syncCircleAccess(userId);
      const first = memberId();
      gone.add(first);
      await own({ product: productA }); // now wants 501 as well
      await syncCircleAccess(userId);
      const second = memberId();
      expect(second).not.toBe(first);
      expect(inCircle(second)).toEqual([501, 502]);
      expect(await grants()).toEqual(["501", "502"]);
      expect(await errorsFor()).toHaveLength(0);
    });

    it("creates one member when two syncs for the same person land together", async () => {
      await own({ product: productA });
      await Promise.all([syncCircleAccess(userId), syncCircleAccess(userId)]);
      expect(calls.filter((c) => c.method === "POST" && c.path === "/community_members")).toHaveLength(1);
      expect(sent("POST").filter((p) => p.startsWith("/access_groups/"))).toHaveLength(2);
      expect(await grants()).toEqual(["501", "502"]);
    });
  });

  describe("checking again, for staff", () => {
    it("puts back a group someone took the member out of by hand, which the everyday sync cannot see", async () => {
      await own({ product: productB });
      await syncCircleAccess(userId);
      groupsOf.get(memberId())!.delete(502);
      calls = [];
      await syncCircleAccess(userId);
      expect(calls).toEqual([]);
      await syncCircleAccess(userId, { verify: true });
      expect(inCircle()).toEqual([502]);
    });

    it("takes over a group that was theirs once Circle has dropped it", async () => {
      join(EMAIL, [502]);
      await own({ product: productB });
      await syncCircleAccess(userId);
      expect(await grants()).toEqual(["502:theirs"]);
      groupsOf.get(memberId())!.delete(502); // their Circle subscription for it ended
      await syncCircleAccess(userId, { verify: true });
      expect(inCircle()).toEqual([502]);
      expect(await grants()).toEqual(["502"]);
    });
  });

  describe("the sweep", () => {
    it("finds a holder who was never synced, settles them, and then finds nothing", async () => {
      await own({ product: productA });
      expect(await due()).toBe(true);
      await reconcileCircle(1000);
      expect(inCircle()).toEqual([501, 502]);
      expect(await due()).toBe(false);
    });

    it("finds someone still recorded in a group their access no longer names", async () => {
      await own({ product: productB });
      await syncCircleAccess(userId);
      await db().from("ownership").delete().eq("user_id", userId); // the product was deleted under them
      expect(await due()).toBe(true);
      await reconcileCircle(1000);
      expect(inCircle()).toEqual([]);
      expect(await due()).toBe(false);
    });

    it("leaves someone whose sync is already failing to the retry queue", async () => {
      archived.add(502);
      await own({ product: productB });
      await syncCircleAccess(userId);
      expect(await errorsFor()).toHaveLength(1);
      expect(await due()).toBe(false);
      // Resolved, by a retry or by hand: the sweep takes them up again.
      await db().from("error_events").update({ resolved_at: new Date().toISOString() }).eq("source", "circle").contains("context", { userId });
      expect(await due()).toBe(true);
    });

    it("takes them up again a day after the retries gave up, and clears the old failure once it works", async () => {
      archived.add(502);
      await own({ product: productB });
      await syncCircleAccess(userId);
      // Still retrying: left alone, however old.
      await db().from("error_events").update({ created_at: new Date(Date.now() - 3 * 86_400_000).toISOString() }).eq("source", "circle").contains("context", { userId });
      expect(await due()).toBe(false);
      // Gave up (no next attempt) more than a day ago: the sweep's turn.
      await db().from("error_events").update({ next_attempt_at: null }).eq("source", "circle").contains("context", { userId });
      expect(await due()).toBe(true);
      archived.delete(502); // Circle is well again
      await reconcileCircle(1000);
      expect(inCircle()).toEqual([502]);
      expect((await errorsFor()).every((e) => e.resolved_at !== null)).toBe(true);
    });

    it("stops a run after three failures in a row: that is an outage, not three members", async () => {
      const others = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
      try {
        for (const [i, id] of others.entries()) {
          await db().from("users").insert({ id, store_id: storeId, email: `zz-circle-out-${stamp}-${i}@example.test`, username: "Zz Out" });
          await db().from("ownership").insert({ store_id: storeId, user_id: id, product_id: productB, source: "grant", status: "active" });
        }
        archived.add(502); // every sync in this run fails
        const res = await reconcileCircle(1000);
        expect(res.failed).toBe(3);
        expect(res.synced).toBe(0);
        expect(res.due).toBeGreaterThanOrEqual(4);
      } finally {
        await db().from("error_events").delete().eq("source", "circle").in("job_payload->>userId", others);
        await db().from("users").delete().in("id", others);
      }
    });

    it("does nothing without a token", async () => {
      vi.unstubAllEnvs();
      await own({ product: productA });
      expect(await reconcileCircle(1000)).toEqual({ due: 0, synced: 0, failed: 0 });
      expect(calls).toEqual([]);
    });
  });

  describe("deleting a member here", () => {
    it("takes them out of the groups the store added first, and leaves the ones that were theirs", async () => {
      join(EMAIL, [502]);
      await own({ product: productA });
      await syncCircleAccess(userId);
      await releaseCircleAccess(userId);
      expect(inCircle()).toEqual([502]);
      expect(await grants()).toEqual([]);
      expect(members.has(EMAIL)).toBe(true);
    });

    it("refuses rather than leave access behind when Circle cannot be reached", async () => {
      await own({ product: productB });
      await syncCircleAccess(userId);
      failNext = 500;
      await expect(releaseCircleAccess(userId)).rejects.toThrow(/500/);
      expect(await grants()).toEqual(["502"]);
    });
  });

  describe("a buyer who lives in Circle under another email", () => {
    it("moves the store's groups to the member staff point at, and deactivates nobody", async () => {
      await own({ product: productA });
      await syncCircleAccess(userId); // made a second, empty account for the checkout email
      const duplicate = memberId();
      const real = join(OTHER_EMAIL, [777]);
      const res = await switchCircleAccount(userId, ` ${OTHER_EMAIL.toUpperCase()} `);
      expect(res).toEqual({ ok: true, memberId: real });
      expect(inCircle(duplicate)).toEqual([]);
      expect(inCircle(real)).toEqual([501, 502, 777]);
      expect(members.has(EMAIL)).toBe(true);
      expect(calls.some((c) => /ban_member|delete_member/.test(c.path))).toBe(false);
      // From now on the sync works on the real member.
      await own({ product: productA }, "canceled");
      await syncCircleAccess(userId);
      expect(inCircle(real)).toEqual([777]);
    });

    it("says so when Circle has nobody with that email, and changes nothing", async () => {
      await own({ product: productB });
      await syncCircleAccess(userId);
      const before = memberId();
      expect(await switchCircleAccount(userId, "nobody@example.test")).toEqual({ ok: false, error: "Circle has no member with that email." });
      expect(inCircle(before)).toEqual([502]);
    });
  });

  describe("opening the community", () => {
    it("is offered for a product or an offer that names groups, and lands where that one says", async () => {
      expect(await communityTarget(userId, { productId: productA })).toBeNull();
      expect(await communityCardsFor(userId)).toEqual([]);
      await own({ product: productA });
      await own({ offer: offerC });
      await syncCircleAccess(userId);
      expect(await communityCardsFor(userId)).toEqual([
        { kind: "product", id: productA, title: "zz circle product A", href: `/community?p=${productA}`, imageUrl: null },
        { kind: "offer", id: offerC, title: "zz circle offer C", href: `/community?o=${offerC}`, imageUrl: null },
      ]);
      // The program's picture: the offer's own image, or the product's cover.
      await db().from("offers").update({ image_url: "https://cdn.example.test/c.webp" }).eq("id", offerC);
      await db().from("products").update({ cover_path: "zz/a.webp" }).eq("id", productA);
      const withPictures = await communityCardsFor(userId);
      expect(withPictures.find((c) => c.id === offerC)?.imageUrl).toBe("https://cdn.example.test/c.webp");
      expect(withPictures.find((c) => c.id === productA)?.imageUrl).toMatch(/zz\/a\.webp$/);
      await db().from("offers").update({ image_url: null }).eq("id", offerC);
      await db().from("products").update({ cover_path: null }).eq("id", productA);
      expect(await communityTarget(userId, { productId: productA })).toEqual({ memberId: memberId(), landing: null });
      expect(await communityTarget(userId, { offerId: offerC })).toEqual({ memberId: memberId(), landing: "zz-offer-space" });
      // An id they do not hold opens nothing: a forwarded link for another program sends them to the library,
      // never into the space of something else they hold.
      expect(await communityTarget(userId, { productId: crypto.randomUUID() })).toBeNull();
      expect(await communityTarget(userId, { offerId: crypto.randomUUID() })).toBeNull();
      // No pick at all (the bare /community): the first thing they hold.
      expect(await communityTarget(userId, {})).toEqual({ memberId: memberId(), landing: null });
    });

    it("is closed once nothing they hold names a group", async () => {
      await own({ product: productA });
      await syncCircleAccess(userId);
      await own({ product: productA }, "canceled");
      expect(await communityTarget(userId, { productId: productA })).toBeNull();
      expect(await communityCardsFor(userId)).toEqual([]);
    });
  });

  it("knows whether a purchase opens a community, for the email that says so", async () => {
    const site = (process.env.NEXT_PUBLIC_SITE_URL ?? "https://grow.greaterinside.com").replace(/\/$/, "");
    expect(await purchaseOpensCommunity([productA], [])).toEqual({ opens: true, link: `${site}/community/zz-circle-${stamp}-${productA.slice(0, 6)}` });
    expect(await purchaseOpensCommunity([], [offerC])).toEqual({ opens: true, link: `${site}/community/zz-circle-${stamp}-${offerC.slice(0, 6)}` }); // its own group
    expect((await purchaseOpensCommunity([], [offerD])).opens).toBe(true); // through the product it gives
    // Two communities in one purchase: the note, but no single link to give.
    expect(await purchaseOpensCommunity([productA], [offerC])).toEqual({ opens: true, link: null });
    expect(await purchaseOpensCommunity([], [])).toEqual({ opens: false, link: null });
    expect(await purchaseOpensCommunity([crypto.randomUUID()], [crypto.randomUUID()])).toEqual({ opens: false, link: null });
    vi.unstubAllEnvs(); // Circle off: the email never promises it
    expect(await purchaseOpensCommunity([productA], [])).toEqual({ opens: false, link: null });
  });

  it("counts live holders, of a product and of an offer that gives no product", async () => {
    await own({ product: productA });
    await own({ offer: offerC });
    expect(await countCircleHolders("product", productA)).toBe(1);
    expect(await countCircleHolders("offer", offerC)).toBe(1);
    await own({ product: productA }, "canceled");
    expect(await countCircleHolders("product", productA)).toBe(0);
  });
});
