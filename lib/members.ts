import "server-only";
import { createServiceClient } from "@/lib/supabase/server";
import { stripe } from "@/lib/stripe";
import { releaseSchedule } from "@/lib/payment-plans-stripe";
import { getStoreId, getOffer } from "@/lib/store";
import { applyPendingEntitlements, pushAppEntitlement } from "@/lib/app-sync";
import { tagAccessGranted } from "@/lib/ac-tags";
import { releaseCircleAccess, syncCircleAccess } from "@/lib/circle-sync";
import { syncSubscription } from "@/lib/subscriptions";

// Member (customer) views for admin, plus the Stripe Customer Portal that lets
// a customer manage their own card, plan and cancellation. The portal is hosted
// by Stripe on purpose: card details never touch this app.

export type MemberRow = {
  id: string;
  email: string;
  username: string | null;
  isAdmin: boolean;
  createdAt: string;
  orders: number;
  /**
   * Orders that were refunded.
   *
   * Kept apart from `orders` so a member with three refunded orders stops
   * reading as "0 orders" — arithmetically right and a plainly untrue thing to
   * say about a person who bought three times.
   */
  refundedOrders: number;
  spentCents: number;
  courses: number;
  subscriptions: { appName: string; status: string; subscriptionId: string | null }[];
};

export async function listMembers(): Promise<MemberRow[]> {
  const db = createServiceClient();

  const { data: users, error } = await db
    .from("users")
    .select("id, email, username, is_admin, created_at")
    .order("created_at", { ascending: false });
  if (error) throw new Error(`listMembers: ${error.message}`);
  const ids = (users ?? []).map((u) => u.id as string);
  if (ids.length === 0) return [];

  const [{ data: orders }, { data: owns }, { data: apps }] = await Promise.all([
    db.from("orders").select("user_id, total_cents, status, livemode").in("user_id", ids),
    db.from("ownership").select("user_id, product_id, app_id, status, stripe_subscription_id").in("user_id", ids),
    db.from("apps").select("id, name"),
  ]);

  const appName = new Map((apps ?? []).map((a) => [a.id as string, a.name as string]));

  return (users ?? []).map((u) => {
    const uid = u.id as string;
    const paid = (orders ?? []).filter((o) => o.user_id === uid && o.status === "paid");
    const mine = (owns ?? []).filter((o) => o.user_id === uid);
    return {
      id: uid,
      email: u.email as string,
      username: (u.username as string) ?? null,
      isAdmin: Boolean(u.is_admin),
      createdAt: u.created_at as string,
      orders: paid.length,
      refundedOrders: (orders ?? []).filter((o) => o.user_id === uid && o.status === "refunded")
        .length,
      // Test orders are real rows for money that never moved, so they are not
      // spend. Left in the count of purchases, because they did happen.
      spentCents: paid
        .filter((o) => (o as { livemode?: boolean }).livemode !== false)
        .reduce((n, o) => n + ((o.total_cents as number) ?? 0), 0),
      courses: mine.filter((o) => o.product_id).length,
      subscriptions: mine
        .filter((o) => o.app_id)
        .map((o) => ({
          appName: appName.get(o.app_id as string) ?? "App",
          status: o.status as string,
          subscriptionId: (o.stripe_subscription_id as string) ?? null,
        })),
    };
  });
}

// Cancel at period end rather than immediately: the customer keeps what they
// already paid for until the term runs out, which is what "cancel" means to them.
export async function cancelSubscription(subscriptionId: string): Promise<void> {
  // A plan's schedule owns the subscription until it is released; Stripe
  // refuses cancel_at_period_end on one it still manages.
  await releaseSchedule(subscriptionId);
  await stripe().subscriptions.update(subscriptionId, { cancel_at_period_end: true });
}

/** Longest single extension, in days. Longer than this is a comp, not a trial. */
export const MAX_TRIAL_EXTENSION_DAYS = 30;

/**
 * Push a trial's end later by whole days, in Stripe and in our record together.
 *
 * Asked for 28 Sep 2026 after Content Engine had to request one by message.
 * Stripe decides the charge date, so the change is made there; our row is
 * then re-synced straight away rather than waiting on the webhook. The
 * reminder re-arms itself: a stamp from before the new date no longer counts
 * (REMINDER_VALID_HOURS in lib/trial-reminders.ts).
 *
 * Only a subscription still on trial. Extending one that has converted would
 * be a free period on a paying customer, which is a different decision.
 */
export async function extendTrial(
  subscriptionId: string,
  days: number,
): Promise<{ ok: true; trialEnd: string } | { ok: false; error: string }> {
  if (!Number.isInteger(days) || days < 1 || days > MAX_TRIAL_EXTENSION_DAYS) {
    return { ok: false, error: `Pick between 1 and ${MAX_TRIAL_EXTENSION_DAYS} days.` };
  }
  const sub = await stripe().subscriptions.retrieve(subscriptionId);
  if (sub.status !== "trialing" || !sub.trial_end) {
    return { ok: false, error: `This subscription is ${sub.status}, not on trial.` };
  }
  const trialEnd = sub.trial_end + days * 86_400;
  // proration_behavior none: nothing is owed for the extra days.
  await stripe().subscriptions.update(subscriptionId, { trial_end: trialEnd, proration_behavior: "none" });
  await syncSubscription(subscriptionId);
  return { ok: true, trialEnd: new Date(trialEnd * 1000).toISOString() };
}

// Stripe-hosted portal: update card, change plan, cancel, download invoices.
// Building these screens ourselves would mean handling card data; this way the
// PCI surface stays with Stripe.
/**
 * Is there anything for this person to manage?
 *
 * A Stripe customer only exists once money has been involved. Someone comped
 * by hand, or provisioned by a connected app, holds real access with no
 * customer behind it, and sending them to the portal is a round trip to a
 * dead end. Asked before the button is drawn rather than after it is pressed.
 */
export async function hasBillingAccount(userId: string): Promise<boolean> {
  const db = createServiceClient();
  const { data } = await db
    .from("orders")
    .select("id")
    .eq("user_id", userId)
    .not("stripe_customer_id", "is", null)
    .limit(1)
    .maybeSingle();
  return !!data;
}

export async function billingPortalUrl(userId: string, returnUrl: string): Promise<string | null> {
  const db = createServiceClient();
  const { data: order } = await db
    .from("orders")
    .select("stripe_customer_id")
    .eq("user_id", userId)
    .not("stripe_customer_id", "is", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!order?.stripe_customer_id) return null;

  const session = await stripe().billingPortal.sessions.create({
    customer: order.stripe_customer_id as string,
    return_url: returnUrl,
  });
  return session.url;
}

// ---------------------------------------------------------------------------
// Managing members by hand.
//
// These exist for the cases a checkout cannot cover: comping someone, fixing a
// purchase that failed to provision, honouring a sale made off-platform, or
// letting a beta user in. Every one of them grants real entitlement, so each
// records who did it and tells the connected app, exactly as a purchase would.
// ---------------------------------------------------------------------------

export type CreateMemberResult =
  | { ok: true; userId: string; existed: boolean }
  | { ok: false; error: string };

/**
 * Create a member by email, or return the one that already exists.
 *
 * No password is set — the same as a checkout signup. They sign in with a link.
 * Returning the existing user rather than erroring makes this safe to run twice
 * and lets "add and grant" work for someone already on the list.
 */
export async function createMember(args: {
  email: string;
  fullName?: string | null;
}): Promise<CreateMemberResult> {
  const email = args.email.trim().toLowerCase();
  if (!email.includes("@")) return { ok: false, error: "That is not an email address." };

  const db = createServiceClient();
  const storeId = await getStoreId();

  const { data: existing } = await db
    .from("users")
    .select("id")
    .eq("store_id", storeId)
    .eq("email", email)
    .maybeSingle();
  if (existing?.id) return { ok: true, userId: existing.id as string, existed: true };

  const created = await db.auth.admin.createUser({
    email,
    email_confirm: true,
    user_metadata: { full_name: args.fullName ?? null },
  });

  // An auth user can exist without a profile row — someone who signed in but
  // never bought. Adopt it rather than failing.
  let userId = created.data.user?.id;
  if (created.error || !userId) {
    const { data: list } = await db.auth.admin.listUsers();
    const match = list?.users.find((u) => u.email?.toLowerCase() === email);
    if (!match) return { ok: false, error: created.error?.message ?? "Could not create the account." };
    userId = match.id;
  }

  const { error: profileErr } = await db.from("users").insert({
    id: userId,
    store_id: storeId,
    email,
    username: args.fullName?.trim() || email.split("@")[0],
  });
  if (profileErr && profileErr.code !== "23505") {
    return { ok: false, error: `profile: ${profileErr.message}` };
  }

  // A connected app may have reported this person before they had an account.
  await applyPendingEntitlements(userId, email);
  return { ok: true, userId, existed: false };
}

/** Give someone a product outright, with no charge. */
export async function grantProduct(args: {
  userId: string;
  productId: string;
  grantedBy: string;
}): Promise<{ ok: boolean; error?: string }> {
  const db = createServiceClient();
  const storeId = await getStoreId();
  const { error } = await db.from("ownership").insert({
    store_id: storeId,
    user_id: args.userId,
    product_id: args.productId,
    source: "grant",
    status: "active",
    granted_by: args.grantedBy,
  });
  // 23505 = a row for this product already exists. Usually they own it, which
  // is the desired end state. Two cases are not that, and both were silent
  // no-ops: the row is cancelled (refunded, revoked, or a set number of
  // months that ran out), so they do NOT have it; or it is access that ends
  // on a date (0102), and a comp is not meant to run out. Either way the
  // admin's grant makes it theirs: active, with no end date and no dead
  // subscription behind it. A row that is simply owned is left exactly as it is.
  if (error && error.code !== "23505") return { ok: false, error: error.message };
  if (error) {
    const { error: reviveErr } = await db
      .from("ownership")
      .update({
        status: "active",
        access_ends_at: null,
        stripe_subscription_id: null,
        source: "grant",
        granted_by: args.grantedBy,
        updated_at: new Date().toISOString(),
      })
      .eq("store_id", storeId)
      .eq("user_id", args.userId)
      .eq("product_id", args.productId)
      .or("status.eq.canceled,access_ends_at.not.is.null");
    if (reviveErr) return { ok: false, error: reviveErr.message };
  }
  await tagAccessGranted({ userId: args.userId, productId: args.productId, status: "active" });
  await syncCircleAccess(args.userId);
  return { ok: true };
}

/**
 * Give someone app access with no Stripe subscription behind it — a comp.
 *
 * The app is told the same way a paid subscription tells it, so the member can
 * actually use what they were given. It carries no subscription id, so nothing
 * renews and nothing can be cancelled in Stripe; revoking is done here.
 */
export async function grantOfferAccess(args: {
  userId: string;
  offerId: string;
  grantedBy: string;
}): Promise<{ ok: boolean; error?: string }> {
  const db = createServiceClient();
  const storeId = await getStoreId();
  const offer = await getOffer(args.offerId);
  if (!offer) return { ok: false, error: "That offer no longer exists." };

  const { data: user } = await db.from("users").select("email, username").eq("id", args.userId).maybeSingle();
  if (!user?.email) return { ok: false, error: "That member has no email on file." };

  const { error } = await db.from("ownership").insert({
    store_id: storeId,
    user_id: args.userId,
    offer_id: offer.id,
    app_id: offer.grantAppId,
    product_id: offer.grantProductId,
    source: "grant",
    status: "active",
    granted_by: args.grantedBy,
  });
  if (error && error.code !== "23505") return { ok: false, error: error.message };

  if (offer.grantAppId) {
    // The whole entitlement, not this offer's channels. Comping LinkedIn to an
    // Instagram customer used to send channels:["linkedin"], and the receiving
    // app replaces its list — so the gift took Instagram away.
    await pushAppEntitlement(storeId, args.userId, offer.grantAppId, {
      email: user.email as string,
      fullName: (user.username as string | null) ?? null,
      stripeCustomerId: null,
    });
  }
  // A comp is still access, and the sequences that go with it are still the
  // right ones to send.
  await tagAccessGranted({
    userId: args.userId,
    offerId: offer.id,
    productId: offer.grantProductId,
    status: "active",
  });
  await syncCircleAccess(args.userId);
  return { ok: true };
}

/**
 * Grant several things to one person, in one go.
 *
 * The data model always allowed it — a person can own any number of products
 * and offers — but both actions read a single `grant` field, so the screens
 * could only ever express one. Comping somebody two things meant adding them,
 * then finding them in the list, twice.
 *
 * Keeps going after a failure and reports each one. The old code returned on
 * the first error, which with three ticked meant two successful grants went
 * unmentioned and the whole thing read as though nothing had happened.
 *
 * `deps` exists so the dispatch and the tallying can be tested without a
 * database. Nothing in the app passes it.
 */
export async function applyGrants(
  args: { userId: string; ids: string[]; grantedBy: string },
  deps: {
    grantProduct: (a: { userId: string; productId: string; grantedBy: string }) => Promise<{ ok: boolean; error?: string }>;
    grantOfferAccess: (a: { userId: string; offerId: string; grantedBy: string }) => Promise<{ ok: boolean; error?: string }>;
  } = { grantProduct, grantOfferAccess },
): Promise<{ granted: number; failed: { id: string; error: string }[] }> {
  let granted = 0;
  const failed: { id: string; error: string }[] = [];

  for (const raw of args.ids) {
    const id = raw.trim();
    const sep = id.indexOf(":");
    const kind = sep === -1 ? "" : id.slice(0, sep);
    const target = sep === -1 ? "" : id.slice(sep + 1);
    // A shape we do not recognise is refused rather than guessed at. Guessing
    // here would grant somebody a thing nobody chose.
    if (!target || (kind !== "product" && kind !== "offer")) {
      failed.push({ id: raw, error: "That is not something the store can grant." });
      continue;
    }
    const out =
      kind === "offer"
        ? await deps.grantOfferAccess({ userId: args.userId, offerId: target, grantedBy: args.grantedBy })
        : await deps.grantProduct({ userId: args.userId, productId: target, grantedBy: args.grantedBy });
    if (out.ok) granted += 1;
    else failed.push({ id: raw, error: out.error ?? "The grant failed." });
  }

  return { granted, failed };
}

/**
 * Take access away.
 *
 * A product row is deleted; an app row is marked canceled and the app is told,
 * which is the same shape a refund uses — an app left serving someone whose
 * access was revoked is the failure that matters here.
 */
export async function revokeOwnership(ownershipId: string): Promise<{ ok: boolean; error?: string }> {
  const db = createServiceClient();
  const { data: row } = await db
    .from("ownership")
    .select("id, user_id, app_id, offer_id, product_id")
    .eq("id", ownershipId)
    .maybeSingle();
  if (!row) return { ok: false, error: "That access record no longer exists." };

  if (row.app_id) {
    await db
      .from("ownership")
      .update({ status: "canceled" })
      .eq("id", ownershipId);
    const { data: user } = await db
      .from("users")
      .select("email, username")
      .eq("id", row.user_id as string)
      .maybeSingle();
    if (user?.email) {
      // Read every row back rather than announcing this one's cancellation.
      // Revoking one of two subscriptions used to send hasAccess:false and
      // killed both; what the app needs is what is LEFT.
      await pushAppEntitlement(await getStoreId(), row.user_id as string, row.app_id as string, {
        email: user.email as string,
        fullName: (user.username as string | null) ?? null,
        stripeCustomerId: null,
      });
    }
  } else {
    await db.from("ownership").delete().eq("id", ownershipId);
  }
  // A product taken away no longer opens its community.
  await syncCircleAccess(row.user_id as string);
  return { ok: true };
}

/**
 * Flag or unflag an admin.
 *
 * ADMIN_EMAILS is separate and always wins, so nobody can remove the
 * break-glass accounts from in here and lock the team out.
 *
 * Either way read-only access is dropped. An admin does not need it, and the
 * person page hides that switch on an admin, so a flag left behind could not
 * be seen or cleared, and taking admin away would leave them reading every
 * customer (final review, 18 Nov 2026).
 */
export async function setMemberAdmin(userId: string, isAdmin: boolean): Promise<void> {
  const db = createServiceClient();
  const { error } = await db.from("users").update({ is_admin: isAdmin, is_viewer: false }).eq("id", userId);
  // A switch that did not save must not look as if it did.
  if (error) throw new Error(error.message);
}

/**
 * Give or take away read-only access to the admin's report pages.
 *
 * Which pages is lib/viewer-paths.ts; what it can never do is everything
 * behind requireAdmin(). is_admin and ADMIN_EMAILS win over it.
 */
export async function setMemberViewer(userId: string, isViewer: boolean): Promise<void> {
  const db = createServiceClient();
  const { error } = await db.from("users").update({ is_viewer: isViewer }).eq("id", userId);
  if (error) throw new Error(error.message);
}

/** What a member currently holds, for the admin row. */
/** One thing a member holds, and whether it was granted by hand. */
export type AccessRow = {
  id: string;
  label: string;
  kind: "product" | "app";
  status: string;
  granted: boolean;
  /** The day this access ends by itself, for one payment with a set number of months (0102). */
  endsAt?: string | null;
  /** What this row came from, in the same "kind:id" vocabulary applyGrants takes,
   *  so the grant picker can show what a member already holds. Null on a row
   *  predating per-offer ownership, which simply shows as un-held. */
  grantValue: string | null;
};

export async function accessForMember(userId: string): Promise<AccessRow[]> {
  const db = createServiceClient();
  const { data: rows } = await db
    .from("ownership")
    .select("id, product_id, app_id, offer_id, status, source, granted_by, access_ends_at")
    .eq("user_id", userId);
  if (!rows || rows.length === 0) return [];

  const productIds = rows.map((r) => r.product_id).filter(Boolean) as string[];
  const appIds = rows.map((r) => r.app_id).filter(Boolean) as string[];
  // A courses-only offer's row names the offer and nothing else (0095).
  const courseOfferIds = rows.filter((r) => !r.product_id && !r.app_id && r.offer_id).map((r) => r.offer_id as string);
  const [{ data: products }, { data: apps }, { data: offers }] = await Promise.all([
    productIds.length ? db.from("products").select("id, title").in("id", productIds) : { data: [] },
    appIds.length ? db.from("apps").select("id, name").in("id", appIds) : { data: [] },
    courseOfferIds.length ? db.from("offers").select("id, name").in("id", courseOfferIds) : { data: [] },
  ]);
  const pName = new Map((products ?? []).map((p) => [p.id as string, p.title as string]));
  const aName = new Map((apps ?? []).map((a) => [a.id as string, a.name as string]));
  const oName = new Map((offers ?? []).map((o) => [o.id as string, o.name as string]));

  return rows.map((r) => ({
    id: r.id as string,
    kind: r.app_id ? "app" : "product",
    label: r.app_id
      ? (aName.get(r.app_id as string) ?? "App")
      : r.product_id
        ? (pName.get(r.product_id as string) ?? "Product")
        : `${oName.get(r.offer_id as string) ?? "Offer"} (courses)`,
    status: r.status as string,
    endsAt: (r.access_ends_at as string | null) ?? null,
    // By hand means an admin is named on the row. The offer checkout writes
    // source "grant" for every offer it sells, with nobody as the granter.
    granted: r.source === "grant" && Boolean(r.granted_by),
    // An offer grant is recorded with the offer that granted it (0069); a bare
    // product grant has only the product. Either way this is the value that
    // would grant it again, which is exactly what the picker must not offer.
    grantValue: r.offer_id
      ? `offer:${r.offer_id as string}`
      : r.product_id
        ? `product:${r.product_id as string}`
        : null,
  }));
}

/**
 * Delete a member outright — auth account and profile.
 *
 * Refused for anyone who has ever ordered. `orders.user_id` is ON DELETE SET
 * NULL, so deleting a buyer leaves the payment on the books with nobody
 * attached: the money is still recorded, but which human paid it is gone, and
 * that link is the thing a refund request or a chargeback needs. Revoking
 * their access does the intended job and keeps the trail.
 *
 * Everything else about a member does cascade — ownership, progress, upsell
 * tokens — which is why this is worth guarding rather than leaving to a
 * confirm dialog. The purpose here is cleaning up mistakes: a typo'd address,
 * a test account, someone added twice.
 */
export async function deleteMember(userId: string): Promise<{ ok: boolean; error?: string }> {
  const db = createServiceClient();

  const { count, error: countErr } = await db
    .from("orders")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId);
  // A failed count is not permission to delete. If we cannot tell whether this
  // person has bought anything, the safe answer is no.
  if (countErr) return { ok: false, error: `Could not check their orders: ${countErr.message}` };
  if ((count ?? 0) > 0) {
    return {
      ok: false,
      error:
        "This member has orders, so deleting them would leave those payments with no customer attached. Revoke their access instead.",
    };
  }

  // Their rows cascade, and with them the only record of which Circle groups
  // this store added. Take those off first, and refuse if that fails: once
  // the record is gone nothing would ever remove them.
  try {
    await releaseCircleAccess(userId);
  } catch (e) {
    return { ok: false, error: `Could not take them out of their Circle groups, so nothing was deleted: ${e instanceof Error ? e.message : String(e)}` };
  }

  // Auth first: a profile row with no way to sign in is a harmless leftover,
  // whereas an auth account with no profile can still request a login link.
  const { error: authErr } = await db.auth.admin.deleteUser(userId);
  if (authErr && !/not found/i.test(authErr.message)) {
    return { ok: false, error: authErr.message };
  }

  const { error } = await db.from("users").delete().eq("id", userId);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}
