import "server-only";
import { createServiceClient } from "@/lib/supabase/server";
import { messageOf, recordError } from "@/lib/errors";
import { publicCoverUrl } from "@/lib/media";
import { communityLinkUrl, communityPath } from "@/lib/community-link";
import { addToGroup, circleEnabled, communityUrl, ensureMember, findMember, memberGone, memberGroupIds, planCircleSync, removeFromGroup } from "@/lib/circle";

// Keeping Circle in step with what a member holds here.
//
// One function, declarative, safe to run twice: it works out which access
// groups the member's live access names, compares that with the groups
// recorded for them (circle_grants), and makes Circle match. It never decides
// that access has ended; it only reads ownership status. `past_due` keeps
// access, the same rule the connected apps get.
//
// What names groups:
//  - a product the member owns (products.circle_access_group_ids), however
//    they came to own it: an offer, a bump, a direct purchase, a staff grant;
//  - an offer held on a row with NO product: one that gives courses, an app,
//    or nothing but the community (offers.circle_access_group_ids).
// An offer that gives a product is never read for groups. That row is one
// per person and product, and its offer_id is whichever offer wrote it last,
// so a second offer or a staff grant would drop the first offer's groups and
// take a paying member out of Circle.
//
// It only ever removes a group it added. A group the member was already in
// when the store came to add it (bought through Circle's own checkout, or
// given by hand) is recorded as not ours, and is never removed in Circle.
//
// It never deletes, deactivates or bans a Circle member. See lib/circle.ts.

/** Statuses that keep access. The same list the library and the apps use. */
const LIVE = ["active", "trialing", "past_due"];

export type CommunitySource = { kind: "product" | "offer"; id: string; title: string; groups: number[]; landing: string | null; imageUrl: string | null };

/** What this member holds that opens a community, in the order they came to hold it. */
async function sourcesFor(userId: string): Promise<CommunitySource[]> {
  const db = createServiceClient();
  const { data: rows, error } = await db.from("ownership").select("product_id, offer_id").eq("user_id", userId).in("status", LIVE).order("created_at").order("id");
  if (error) throw new Error(`ownership: ${error.message}`);
  const productIds = [...new Set((rows ?? []).flatMap((r) => (r.product_id ? [r.product_id as string] : [])))];
  // Only rows with no product: see the note at the top.
  const offerIds = [...new Set((rows ?? []).flatMap((r) => (!r.product_id && r.offer_id ? [r.offer_id as string] : [])))];
  const [products, offers] = await Promise.all([
    productIds.length ? db.from("products").select("id, title, cover_path, circle_access_group_ids, circle_landing_space").in("id", productIds) : Promise.resolve({ data: [], error: null }),
    offerIds.length ? db.from("offers").select("id, name, image_url, circle_access_group_ids, circle_landing_space").in("id", offerIds) : Promise.resolve({ data: [], error: null }),
  ]);
  if (products.error) throw new Error(`products: ${products.error.message}`);
  if (offers.error) throw new Error(`offers: ${offers.error.message}`);
  const groupsOf = (v: unknown) => (Array.isArray(v) ? (v as unknown[]).filter((n): n is number => Number.isInteger(n) && (n as number) > 0) : []);
  const out: CommunitySource[] = [];
  for (const id of productIds) {
    const p = (products.data ?? []).find((x) => x.id === id);
    const groups = groupsOf(p?.circle_access_group_ids);
    if (p && groups.length) out.push({ kind: "product", id, title: p.title as string, groups, landing: (p.circle_landing_space as string | null) || null, imageUrl: publicCoverUrl((p.cover_path as string | null) ?? null) });
  }
  for (const id of offerIds) {
    const o = (offers.data ?? []).find((x) => x.id === id);
    const groups = groupsOf(o?.circle_access_group_ids);
    if (o && groups.length) out.push({ kind: "offer", id, title: o.name as string, groups, landing: (o.circle_landing_space as string | null) || null, imageUrl: (o.image_url as string | null) || null });
  }
  return out;
}

// One sync per member at a time, in this process. Two at once (a cancellation
// and a reactivation landing together) could leave a group recorded as held
// that Circle has just removed. The sweep is the backstop across processes.
const inFlight = new Map<string, Promise<unknown>>();
function oneAtATime<T>(userId: string, job: () => Promise<T>): Promise<T> {
  const before = inFlight.get(userId) ?? Promise.resolve();
  const next = before.catch(() => undefined).then(job);
  inFlight.set(userId, next);
  const clear = () => {
    if (inFlight.get(userId) === next) inFlight.delete(userId);
  };
  next.then(clear, clear);
  return next;
}

/**
 * Make Circle match what this member holds.
 *
 * Never throws into a caller that takes money: a failure is queued as a
 * `circle_sync` retry and shows on the Errors page. The retry itself passes
 * `queueOnFailure: false` so it throws instead of queueing a second job.
 * With no Circle token configured it does nothing and queues nothing.
 *
 * `verify` also asks Circle whether the member is still in every group they
 * should have, and puts them back where they are not. For staff, on one
 * member: it costs a call the everyday sync does not make.
 */
export async function syncCircleAccess(userId: string, opts: { queueOnFailure?: boolean; verify?: boolean } = {}): Promise<boolean> {
  if (!circleEnabled()) return true;
  try {
    await oneAtATime(userId, () => sync(userId, opts.verify === true));
    return true;
  } catch (e) {
    if (opts.queueOnFailure === false) throw e;
    await recordError({
      source: "circle",
      message: `Could not update the member's Circle access: ${messageOf(e)}`,
      context: { userId },
      jobKind: "circle_sync",
      jobPayload: { userId },
    });
    return false;
  }
}

/** The same for several people, one after another. Never throws. */
export async function syncCircleAccessFor(userIds: Iterable<string | null | undefined>): Promise<void> {
  for (const id of new Set([...userIds].filter((x): x is string => Boolean(x)))) await syncCircleAccess(id);
}

async function record(userId: string, groupId: number, ours: boolean): Promise<void> {
  const { error } = await createServiceClient().from("circle_grants").upsert({ user_id: userId, access_group_id: groupId, ours }, { onConflict: "user_id,access_group_id" });
  if (error) throw new Error(`circle_grants: ${error.message}`);
}

async function sync(userId: string, verify: boolean, startedOver = false): Promise<void> {
  const db = createServiceClient();
  const wanted = [...new Set((await sourcesFor(userId)).flatMap((s) => s.groups))];
  const { data: held, error: heldErr } = await db.from("circle_grants").select("access_group_id, ours").eq("user_id", userId);
  if (heldErr) throw new Error(`circle_grants: ${heldErr.message}`);
  const heldIds = (held ?? []).map((r) => r.access_group_id as number);
  const plan = planCircleSync(wanted, heldIds);
  const recheck = verify ? wanted.filter((g) => heldIds.includes(g)) : [];
  if (plan.add.length === 0 && plan.remove.length === 0 && recheck.length === 0) return;

  const memberId = await memberFor(userId, plan.add.length > 0 || recheck.length > 0);
  if (memberId === null) {
    // Recorded groups with no member behind them cannot be acted on in
    // Circle. Only reachable if the member row was removed by hand.
    await db.from("circle_grants").delete().eq("user_id", userId).in("access_group_id", plan.remove);
    return;
  }

  // One group failing (archived in Circle, say) must not hold up the others.
  const problems: string[] = [];
  try {
    if (plan.add.length > 0 || recheck.length > 0) {
      const already = new Set(await memberGroupIds(memberId));
      for (const groupId of plan.add) {
        try {
          // Theirs before the store arrived: remembered, and never removed.
          if (already.has(groupId)) await record(userId, groupId, false);
          else {
            await addToGroup(groupId, memberId);
            await record(userId, groupId, true);
          }
        } catch (e) {
          if (memberGone(e)) throw e;
          problems.push(messageOf(e));
        }
      }
      // Asked to verify: a group they should have and Circle no longer shows
      // (removed by hand, or their Circle subscription for it ended) is put
      // back, and is the store's from now on.
      for (const groupId of recheck) {
        if (already.has(groupId)) continue;
        try {
          await addToGroup(groupId, memberId);
          await record(userId, groupId, true);
        } catch (e) {
          if (memberGone(e)) throw e;
          problems.push(messageOf(e));
        }
      }
    }
    for (const groupId of plan.remove) {
      const ours = (held ?? []).find((r) => r.access_group_id === groupId)?.ours !== false;
      try {
        if (ours) await removeFromGroup(groupId, memberId);
        const { error } = await db.from("circle_grants").delete().eq("user_id", userId).eq("access_group_id", groupId);
        if (error) throw new Error(`circle_grants: ${error.message}`);
      } catch (e) {
        problems.push(messageOf(e));
      }
    }
  } catch (e) {
    if (!memberGone(e) || startedOver) throw e;
    // The Circle member the store remembered no longer exists: someone
    // removed them in Circle. Forget them and what was recorded for them, and
    // start again from their email. Once: a second miss is a real failure.
    await db.from("circle_grants").delete().eq("user_id", userId);
    await db.from("circle_members").delete().eq("user_id", userId);
    return sync(userId, verify, true);
  }
  if (problems.length > 0) throw new Error(problems.join("; "));
}

/**
 * The Circle member this store user is, remembered once found so a later
 * change of email here does not lose them. `create` is false when there is
 * only removing to do: nobody is invited to a community to be taken out of it.
 */
async function memberFor(userId: string, create: boolean): Promise<number | null> {
  const db = createServiceClient();
  const { data: known } = await db.from("circle_members").select("community_member_id").eq("user_id", userId).maybeSingle();
  if (known) return Number(known.community_member_id);
  if (!create) return null;
  const { data: user, error } = await db.from("users").select("email, username").eq("id", userId).maybeSingle();
  if (error) throw new Error(`users: ${error.message}`);
  if (!user?.email) throw new Error("the member has no email");
  const email = user.email as string;
  const memberId = await ensureMember(email, (user.username as string | null)?.trim() || email.split("@")[0]);
  const { error: saveErr } = await db.from("circle_members").upsert({ user_id: userId, community_member_id: memberId }, { onConflict: "user_id" });
  if (saveErr) throw new Error(`circle_members: ${saveErr.message}`);
  return memberId;
}

/**
 * The five-minute sweep: everyone whose recorded groups do not match what
 * their access names, brought into step.
 *
 * This is what makes the rest safe to do in the background. A sync lost to a
 * restart, a product or offer deleted under its holders, the holders of a
 * product whose groups were just changed, a term ending for three hundred
 * people on the same day: all of them show up here as out of step and are
 * settled a batch at a time. Someone whose sync is already failing is in the
 * retry queue and is left to it for a day (see circle_sync_due, 0103).
 *
 * Three failures in a row end the run: that is Circle being down, not three
 * unlucky members, and going on would put the whole batch in the retry queue.
 * A success clears the member's older failures off the Errors page.
 */
export async function reconcileCircle(limit = 40, budgetMs = 40_000): Promise<{ due: number; synced: number; failed: number }> {
  if (!circleEnabled()) return { due: 0, synced: 0, failed: 0 };
  const db = createServiceClient();
  const { data, error } = await db.rpc("circle_sync_due", { p_limit: limit });
  if (error) throw new Error(`circle_sync_due: ${error.message}`);
  const due = ((data ?? []) as { user_id: string }[]).map((r) => r.user_id);
  const started = Date.now();
  let synced = 0;
  let failed = 0;
  let inARow = 0;
  for (const userId of due) {
    if (Date.now() - started > budgetMs || inARow >= 3) break;
    if (await syncCircleAccess(userId)) {
      synced += 1;
      inARow = 0;
      await db.from("error_events").update({ resolved_at: new Date().toISOString() }).eq("job_kind", "circle_sync").is("resolved_at", null).eq("job_payload->>userId", userId);
    } else {
      failed += 1;
      inARow += 1;
    }
  }
  return { due: due.length, synced, failed };
}

/** How many people hold this live, for the notice shown when its groups change. */
export async function countCircleHolders(kind: "product" | "offer", id: string): Promise<number> {
  const db = createServiceClient();
  const base = db.from("ownership").select("user_id", { count: "exact", head: true }).in("status", LIVE);
  const { count } = await (kind === "product" ? base.eq("product_id", id) : base.eq("offer_id", id).is("product_id", null));
  return count ?? 0;
}

/**
 * Take the member out of every group this store added, and forget them.
 * For deleting a member here: their rows are about to go, and with them the
 * only record of which groups were the store's to remove. Throws on failure,
 * so the caller can refuse to delete rather than leave access behind.
 */
export async function releaseCircleAccess(userId: string): Promise<void> {
  const db = createServiceClient();
  const { data: rows, error } = await db.from("circle_grants").select("access_group_id, ours").eq("user_id", userId);
  if (error) throw new Error(`circle_grants: ${error.message}`);
  if ((rows ?? []).length === 0) return;
  const { data: member } = await db.from("circle_members").select("community_member_id").eq("user_id", userId).maybeSingle();
  if (member && (rows ?? []).some((r) => r.ours !== false)) {
    if (!circleEnabled()) throw new Error("Circle is not connected, so their groups cannot be removed");
    for (const r of rows ?? []) if (r.ours !== false) await removeFromGroup(r.access_group_id as number, Number(member.community_member_id));
  }
  const { error: delErr } = await db.from("circle_grants").delete().eq("user_id", userId);
  if (delErr) throw new Error(`circle_grants: ${delErr.message}`);
}

/**
 * Point this store user at a different Circle member, by that member's email.
 *
 * For the buyer who checked out with one email and lives in Circle under
 * another: the purchase made them a second, empty Circle account. The groups
 * this store added come off the old member, the store remembers the found
 * one, and the sync adds the groups there. Nothing is deactivated or deleted;
 * the empty duplicate is for staff to tidy in Circle if they want to.
 */
// Not named use…: the linter reads that as a React hook and fails the build.
export async function switchCircleAccount(userId: string, email: string): Promise<{ ok: true; memberId: number } | { ok: false; error: string }> {
  if (!circleEnabled()) return { ok: false, error: "Circle is not connected." };
  const wantedEmail = email.trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(wantedEmail)) return { ok: false, error: "Enter the email they use in Circle." };
  try {
    const found = await findMember(wantedEmail);
    if (!found) return { ok: false, error: "Circle has no member with that email." };
    await oneAtATime(userId, async () => {
      const db = createServiceClient();
      const { data: current } = await db.from("circle_members").select("community_member_id").eq("user_id", userId).maybeSingle();
      if (current && Number(current.community_member_id) !== found.id) await releaseCircleAccess(userId);
      const { error } = await db.from("circle_members").upsert({ user_id: userId, community_member_id: found.id }, { onConflict: "user_id" });
      if (error) throw new Error(`circle_members: ${error.message}`);
      await sync(userId, false);
    });
    return { ok: true, memberId: found.id };
  } catch (e) {
    return { ok: false, error: messageOf(e) };
  }
}

/**
 * The library's "Open the community" cards: one per thing held that names
 * Circle groups. Empty when Circle or the community's address is not set, so
 * a card never leads nowhere.
 */
export async function communityCardsFor(userId: string): Promise<{ kind: "product" | "offer"; id: string; title: string; href: string; imageUrl: string | null }[]> {
  if (!circleEnabled() || !communityUrl()) return [];
  return (await sourcesFor(userId)).map((s) => ({ kind: s.kind, id: s.id, title: s.title, href: `/community?${s.kind === "product" ? "p" : "o"}=${s.id}`, imageUrl: s.imageUrl }));
}

/** Whether owning this product leads to a community and nothing else can be opened for it. */
export async function productOpensCommunity(productId: string): Promise<boolean> {
  if (!circleEnabled() || !communityUrl()) return false;
  const { data } = await createServiceClient().from("products").select("circle_access_group_ids").eq("id", productId).maybeSingle();
  return ((data?.circle_access_group_ids as number[] | null) ?? []).length > 0;
}

/**
 * Whether anything in a purchase opens a community, for the purchase email.
 * A product by its own groups; an offer by the product it gives, or by its
 * own groups when it gives none. False with Circle off, and on any doubt:
 * the email must not promise a community that is not there.
 */
export async function purchaseOpensCommunity(productIds: readonly string[], offerIds: readonly string[]): Promise<{ opens: boolean; link: string | null }> {
  const none = { opens: false, link: null };
  if (!circleEnabled() || !communityUrl()) return none;
  try {
    const db = createServiceClient();
    const groupsOf = (v: unknown) => ((v as number[] | null) ?? []).length > 0;
    const { data: offers } = offerIds.length ? await db.from("offers").select("id, key, grant_type, grant_product_id, circle_access_group_ids").in("id", [...offerIds]) : { data: [] };
    const opened: { kind: "product" | "offer"; id: string; key: string }[] = (offers ?? [])
      .filter((o) => o.grant_type !== "product" && groupsOf(o.circle_access_group_ids))
      .map((o) => ({ kind: "offer", id: o.id as string, key: o.key as string }));
    const ids = [...new Set([...productIds, ...(offers ?? []).flatMap((o) => (o.grant_type === "product" && o.grant_product_id ? [o.grant_product_id as string] : []))])];
    if (ids.length > 0) {
      const { data: products } = await db.from("products").select("id, slug, circle_access_group_ids").in("id", ids);
      for (const p of products ?? []) if (groupsOf(p.circle_access_group_ids)) opened.push({ kind: "product", id: p.id as string, key: p.slug as string });
    }
    if (opened.length === 0) return none;
    // One community: its own link. Several: the note, and the library has them all.
    return { opens: true, link: opened.length === 1 ? communityLinkUrl(await communityPath(opened[0])) : null };
  } catch {
    return none;
  }
}

/**
 * Who to sign in, and where to land them, for "Open the community".
 *
 * Null unless the member holds something that opens a community AND the store
 * knows which Circle member they are. The ids only pick among what they hold:
 * one they do not hold lands on the first thing's space.
 */
export async function communityTarget(userId: string, pick: { productId?: string | null; offerId?: string | null }): Promise<{ memberId: number; landing: string | null } | null> {
  if (!circleEnabled()) return null;
  const sources = await sourcesFor(userId);
  if (sources.length === 0) return null;
  const { data: member } = await createServiceClient().from("circle_members").select("community_member_id").eq("user_id", userId).maybeSingle();
  if (!member) return null;
  // A pick that names nothing they hold opens nothing: a forwarded link for
  // another program goes to the library, never into the space of something
  // else they do hold. No pick (the bare /community): the first thing held.
  const picked = Boolean(pick.productId || pick.offerId);
  const chosen = picked
    ? sources.find((s) => (s.kind === "product" && s.id === pick.productId) || (s.kind === "offer" && s.id === pick.offerId))
    : sources[0];
  if (!chosen) return null;
  return { memberId: Number(member.community_member_id), landing: chosen.landing };
}
