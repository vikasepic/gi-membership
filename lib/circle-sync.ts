import "server-only";
import { createServiceClient } from "@/lib/supabase/server";
import { messageOf, recordError } from "@/lib/errors";
import { addToGroup, circleEnabled, communityUrl, ensureMember, memberGroupIds, planCircleSync, removeFromGroup } from "@/lib/circle";
import { allRows } from "@/lib/traffic";

// Keeping Circle in step with what a member owns here.
//
// One function, declarative, safe to run twice: it works out which access
// groups the member's products name, compares that with the groups THIS STORE
// added (circle_grants), and makes Circle match. It never decides that access
// has ended; it only reads ownership status. `past_due` keeps access, the
// same rule the connected apps get.
//
// It only ever removes a group it added. A group the member already held
// when the store came to add it (bought through Circle's own checkout, or
// given by hand) is left unrecorded, so nothing here can take it away later.

/** Statuses that keep access. The same list the library and the apps use. */
const LIVE = ["active", "trialing", "past_due"];

/**
 * Make Circle match what this user owns.
 *
 * Never throws into a caller that takes money: a failure is queued as a
 * `circle_sync` retry and shows on the Errors page. The retry itself passes
 * `queueOnFailure: false` so it throws instead of queueing a second job.
 * With no Circle token configured it does nothing and queues nothing.
 */
export async function syncCircleAccess(userId: string, opts: { queueOnFailure?: boolean } = {}): Promise<void> {
  if (!circleEnabled()) return;
  try {
    await sync(userId);
  } catch (e) {
    if (opts.queueOnFailure === false) throw e;
    await recordError({
      source: "circle",
      message: `Could not update the member's Circle access: ${messageOf(e)}`,
      context: { userId },
      jobKind: "circle_sync",
      jobPayload: { userId },
    });
  }
}

/** The same for several people, one after another. Never throws. */
export async function syncCircleAccessFor(userIds: Iterable<string | null | undefined>): Promise<void> {
  for (const id of new Set([...userIds].filter((x): x is string => Boolean(x)))) await syncCircleAccess(id);
}

/**
 * A product's groups changed: bring everyone who holds it into step.
 *
 * Through the retry queue, one job per holder, so a product with a thousand
 * owners does not make the save wait on a thousand Circle calls. Returns how
 * many were queued, for the save notice. Paged, because PostgREST stops at
 * 1000 rows without saying so.
 */
export async function queueCircleSyncForProduct(productId: string): Promise<number> {
  if (!circleEnabled()) return 0;
  const db = createServiceClient();
  const rows = await allRows<{ user_id: string }>((from, to) =>
    db.from("ownership").select("user_id").eq("product_id", productId).in("status", LIVE).order("user_id").range(from, to).then((r) => {
      if (r.error) throw new Error(`queueCircleSyncForProduct: ${r.error.message}`);
      return { data: r.data as { user_id: string }[] };
    }),
  );
  const holders = [...new Set(rows.map((r) => r.user_id))];
  for (const userId of holders) {
    await recordError({
      source: "circle",
      message: "This product's Circle groups changed. The member's access is being brought into step.",
      context: { userId, productId },
      jobKind: "circle_sync",
      jobPayload: { userId },
    });
  }
  return holders.length;
}

async function sync(userId: string): Promise<void> {
  const db = createServiceClient();

  const { data: owned, error: ownErr } = await db.from("ownership").select("product_id").eq("user_id", userId).not("product_id", "is", null).in("status", LIVE);
  if (ownErr) throw new Error(`ownership: ${ownErr.message}`);
  const productIds = [...new Set((owned ?? []).map((r) => r.product_id as string))];
  let wanted: number[] = [];
  if (productIds.length > 0) {
    const { data: products, error } = await db.from("products").select("circle_access_group_ids").in("id", productIds);
    if (error) throw new Error(`products: ${error.message}`);
    wanted = (products ?? []).flatMap((p) => (p.circle_access_group_ids as number[] | null) ?? []);
  }

  const { data: grantRows, error: grantErr } = await db.from("circle_grants").select("access_group_id").eq("user_id", userId);
  if (grantErr) throw new Error(`circle_grants: ${grantErr.message}`);
  const plan = planCircleSync(wanted, (grantRows ?? []).map((r) => r.access_group_id as number));
  if (plan.add.length === 0 && plan.remove.length === 0) return;

  const memberId = await memberFor(userId, plan.add.length > 0);
  if (memberId === null) {
    // Grants with no member behind them cannot be acted on in Circle. Only
    // reachable if the member row was removed by hand; forget the grants.
    await db.from("circle_grants").delete().eq("user_id", userId).in("access_group_id", plan.remove);
    return;
  }

  if (plan.add.length > 0) {
    const already = new Set(await memberGroupIds(memberId));
    for (const groupId of plan.add) {
      // Theirs before the store arrived: not the store's to record, so not
      // the store's to remove when this product's access ends.
      if (already.has(groupId)) continue;
      await addToGroup(groupId, memberId);
      const { error } = await db.from("circle_grants").upsert({ user_id: userId, access_group_id: groupId }, { onConflict: "user_id,access_group_id" });
      if (error) throw new Error(`circle_grants: ${error.message}`);
    }
  }

  for (const groupId of plan.remove) {
    await removeFromGroup(groupId, memberId);
    const { error } = await db.from("circle_grants").delete().eq("user_id", userId).eq("access_group_id", groupId);
    if (error) throw new Error(`circle_grants: ${error.message}`);
  }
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

type CommunityProduct = { id: string; title: string; landing: string | null };

/** The products this member holds that open a Circle community, in the order they were granted. */
async function communityProducts(userId: string): Promise<CommunityProduct[]> {
  const db = createServiceClient();
  const { data: owned } = await db.from("ownership").select("product_id, created_at").eq("user_id", userId).not("product_id", "is", null).in("status", LIVE).order("created_at").order("id");
  const ids = [...new Set((owned ?? []).map((r) => r.product_id as string))];
  if (ids.length === 0) return [];
  const { data: products } = await db.from("products").select("id, title, circle_access_group_ids, circle_landing_space").in("id", ids);
  const byId = new Map((products ?? []).map((p) => [p.id as string, p]));
  return ids.flatMap((id) => {
    const p = byId.get(id);
    return p && ((p.circle_access_group_ids as number[] | null) ?? []).length > 0 ? [{ id, title: p.title as string, landing: (p.circle_landing_space as string | null) || null }] : [];
  });
}

/**
 * The library's "Open the community" cards: one per owned product that names
 * Circle groups. Empty when Circle or the community's address is not set, so
 * a card never leads nowhere.
 */
export async function communityCardsFor(userId: string): Promise<{ productId: string; title: string }[]> {
  if (!circleEnabled() || !communityUrl()) return [];
  return (await communityProducts(userId)).map((p) => ({ productId: p.id, title: p.title }));
}

/**
 * Who to sign in, and where to land them, for "Open the community".
 *
 * Null unless the member holds a product that opens a community AND the store
 * knows which Circle member they are. `productId` only picks among the
 * products they own: an id they do not own lands on the first one's space.
 */
export async function communityTarget(userId: string, productId: string | null): Promise<{ memberId: number; landing: string | null } | null> {
  if (!circleEnabled()) return null;
  const products = await communityProducts(userId);
  if (products.length === 0) return null;
  const { data: member } = await createServiceClient().from("circle_members").select("community_member_id").eq("user_id", userId).maybeSingle();
  if (!member) return null;
  const chosen = products.find((p) => p.id === productId) ?? products[0];
  return { memberId: Number(member.community_member_id), landing: chosen.landing };
}

