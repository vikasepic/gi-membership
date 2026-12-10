import "server-only";
import { createServiceClient } from "@/lib/supabase/server";
import { pushOwnershipStateToApps } from "@/lib/app-sync";
import { sendCrmEvent } from "@/lib/crm";
import { stripe } from "@/lib/stripe";
import { reportTrialConverted } from "@/lib/tracking-receipt";
import { tagLifecycle, untagRevoked } from "@/lib/ac-tags";
import { syncCircleAccess, syncCircleAccessFor } from "@/lib/circle-sync";

// Subscription lifecycle -> ownership state. This is what keeps a cancelled or
// refunded customer from retaining app access, and what stops a single failed
// renewal from cutting off someone whose card merely expired.

export type OwnershipStatus = "active" | "trialing" | "canceled" | "past_due";

// Stripe subscription.status -> our ownership.status, or null when the status
// is one nothing here reads.
//
// Unrecognised used to degrade to past_due, "rather flag an account for
// dunning than silently grant access on a status we do not understand". That
// reasoning held until past_due started counting as live in unionEntitlement
// (7 Sep 2026): after it, past_due hands over the subscription's channels, so
// the safe-looking fallback was granting app access on exactly the statuses
// nobody had looked at. Stripe's `paused` is one of them.
//
// Null keeps both intents. The known dunning statuses still read as past_due
// and still keep access while Stripe collects; a status we cannot read decides
// nothing at all, and every caller leaves the row as it found it.
export function mapSubscriptionStatus(stripeStatus: string): OwnershipStatus | null {
  switch (stripeStatus) {
    case "trialing":
      return "trialing";
    case "active":
      return "active";
    case "canceled":
    case "incomplete_expired":
      return "canceled";
    case "past_due":
    case "unpaid":
    case "incomplete": // off-session 3DS pending — not paid yet
      return "past_due";
    default:
      return null;
  }
}

// past_due still has access: Stripe retries a failed renewal for days, and
// revoking on the first failure punishes a recoverable card problem.
export function hasAccess(status: OwnershipStatus): boolean {
  return status !== "canceled";
}

/**
 * A plan ran its course: every instalment is paid, so the buyer owns it.
 *
 * The row keeps its status and loses its subscription id, which is what
 * makes it read as a plain purchase everywhere from now on: ownershipFor,
 * the library, the reconciler (which skips rows with no subscription) and
 * the connected apps, which are pushed here so they stop waiting on a
 * subscription that no longer exists. A second call matches nothing.
 */
export async function markPlanPaidOff(stripeSubscriptionId: string): Promise<{ paidOff: number }> {
  const db = createServiceClient();
  const { data, error } = await db
    .from("ownership")
    .update({ status: "active", stripe_subscription_id: null })
    .eq("stripe_subscription_id", stripeSubscriptionId)
    .select("id");
  if (error) throw new Error(`markPlanPaidOff: ${error.message}`);
  const ids = (data ?? []).map((r) => r.id as string);
  if (ids.length > 0) await pushOwnershipStateToApps(ids);
  return { paidOff: ids.length };
}

/**
 * A fixed term ran its course: every payment is in and the term is over.
 *
 * Access ends, and that is all that happened. Nobody cancelled, so the
 * Cancelled tag is not applied and no cancellation is recorded: the offer's
 * term-ended tag goes on and its buyer tag comes off. The row keeps its
 * subscription id, unlike a paid-off plan's: it is the record of what ended,
 * and with status `canceled` the reconciler agrees with Stripe and leaves it.
 * `ended_reason` on the subscription is what lets every screen say "term
 * ended" where it would say "cancelled". A second call changes nothing.
 */
export async function markTermEnded(stripeSubscriptionId: string): Promise<{ ended: number }> {
  const db = createServiceClient();
  const { data: before } = await db
    .from("ownership")
    .select("id, user_id, offer_id, status")
    .eq("stripe_subscription_id", stripeSubscriptionId);
  const rows = before ?? [];
  const changed = rows.filter((r) => r.status !== "canceled");

  if (changed.length > 0) {
    const { error } = await db
      .from("ownership")
      .update({ status: "canceled" })
      .eq("stripe_subscription_id", stripeSubscriptionId);
    if (error) throw new Error(`markTermEnded: ${error.message}`);
  }
  // Written on every call: the webhook may have ended the access on a run
  // that died before it got here.
  await db.from("subscriptions").update({ ended_reason: "term" }).eq("stripe_subscription_id", stripeSubscriptionId);

  // Told on every call, like a sync: an app that missed the first push converges.
  if (rows.length > 0) await pushOwnershipStateToApps(rows.map((r) => r.id as string));

  for (const row of changed) {
    if (!row.offer_id) continue;
    try {
      await tagLifecycle({ userId: row.user_id as string, offerIds: [row.offer_id as string], status: "term_ended" });
    } catch (e) {
      console.error("[markTermEnded] tags failed:", e);
    }
  }
  // The term is over, so the community it opened closes with it.
  void syncCircleAccessFor(changed.map((r) => r.user_id as string));
  return { ended: changed.length };
}

// Apply a subscription's current state to the ownership row that tracks it,
// then tell the connected app. Without that second step a cancellation updated
// our records and left the app still serving the customer.
export async function syncSubscriptionOwnership(
  stripeSubscriptionId: string,
  stripeStatus: string,
): Promise<void> {
  const db = createServiceClient();
  const status = mapSubscriptionStatus(stripeStatus);
  // A status we cannot read is not a decision. Writing one would either grant
  // the channels (past_due is live) or take them away, and neither is anything
  // Stripe told us. The row stays as it is and the next event, which carries a
  // status we do read, settles it.
  if (status === null) {
    console.error(`[syncSubscriptionOwnership] unread Stripe status "${stripeStatus}" on ${stripeSubscriptionId}; left alone`);
    return;
  }

  // Read the current state before writing, so the CRM can be told about real
  // transitions only. Stripe sends customer.subscription.updated for far more
  // than status changes — a renewal, a card update, a metadata edit — and
  // tagging on every one of those would fire the same "went active" event at
  // the CRM every month for the life of the subscription.
  const { data: before } = await db
    .from("ownership")
    .select("id, user_id, status")
    .eq("stripe_subscription_id", stripeSubscriptionId);
  const changed = (before ?? []).filter((r) => r.status !== status);

  const { data, error } = await db
    .from("ownership")
    .update({ status })
    .eq("stripe_subscription_id", stripeSubscriptionId)
    .select("id");
  if (error) throw new Error(`syncSubscriptionOwnership: ${error.message}`);

  // Unchanged from before: apps are told on every sync, not only on change, so
  // an app that missed an earlier push still converges.
  await pushOwnershipStateToApps((data ?? []).map((r) => r.id as string));

  if (changed.length === 0) return;
  // Circle follows the status too: a cancellation takes the member out of the
  // groups this store added, a recovery puts them back.
  void syncCircleAccessFor(changed.map((r) => r.user_id as string));

  // Move the lifecycle tags to match. This is where a trial becoming a sale is
  // recorded: `active` adds the buyer tag and takes the trial tag away, and a
  // cancellation adds the cancelled tag while LEAVING the trial tag, which is
  // the only record that someone tried this and never paid.
  try {
    const { data: rows } = await db
      .from("ownership")
      .select("offer_id")
      .eq("stripe_subscription_id", stripeSubscriptionId)
      .not("offer_id", "is", null);
    const offerIds = (rows ?? []).map((r) => r.offer_id as string);
    for (const row of changed) {
      await tagLifecycle({ userId: row.user_id as string, offerIds, status });
    }
  } catch (e) {
    console.error("[syncSubscriptionOwnership] lifecycle tags failed:", e);
  }

  // A trial converting is the event that says the acquisition was worth
  // anything. Nobody is present for it — it happens seven days later from a
  // Stripe webhook — so it is the clearest case for server-side tracking, and
  // without it Meta optimises for people who collect free trials.
  if (status === "active") {
    for (const row of changed) {
      if (row.status !== "trialing") continue;
      try {
        await reportTrialConverted(stripeSubscriptionId, row.user_id as string);
      } catch (e) {
        console.error("[syncSubscriptionOwnership] conversion tracking failed:", e);
      }
    }
  }

  const crmType =
    status === "canceled"
      ? "subscription_canceled"
      : status === "past_due"
        ? "subscription_past_due"
        : status === "trialing"
          ? "trial_started"
          : "subscription_active";
  for (const row of changed) {
    const { data: user } = await db
      .from("users")
      .select("email")
      .eq("id", row.user_id as string)
      .maybeSingle();
    if (!user?.email) continue;
    await sendCrmEvent({
      type: crmType,
      email: user.email as string,
      occurredAt: Math.floor(Date.now() / 1000),
      stripeSubscriptionId,
    });
  }
}

// A refunded order loses what it bought. Scoped to the refunded PaymentIntent's
// order so a refund of the $27 does not revoke a separately-paid subscription.
export async function revokeOwnershipForPaymentIntent(
  paymentIntentId: string,
): Promise<{ revoked: number }> {
  const db = createServiceClient();
  const { data: order, error: orderErr } = await db
    .from("orders")
    .select("id")
    .eq("stripe_payment_intent_id", paymentIntentId)
    .maybeSingle();
  if (orderErr) throw new Error(`revokeOwnership order: ${orderErr.message}`);
  if (order) return revokeOwnershipForOrder(order.id as string);

  // Not the order's own charge, then. An upsell accepted on the thank-you page
  // is charged on its OWN PaymentIntent and recorded on the order ITEM, so
  // refunding just the upsell matched no order at all and revoked nothing —
  // the buyer got their money back and kept the thing.
  //
  // Only that line is withdrawn. The order it hangs off was a separate,
  // unrefunded payment, and taking the product away because somebody changed
  // their mind about the add-on would be a worse bug than the one being fixed.
  return revokeOwnershipForItem(paymentIntentId);
}

/**
 * Revoke what ONE order line bought, for a charge of its own that was refunded.
 *
 * The bump and the upsell both write their Stripe payment intent here. A bump
 * shares the order's intent now, so in practice this is the upsell — but it is
 * keyed on the column rather than on the kind, because the next thing charged
 * separately will land here too.
 */
export async function revokeOwnershipForItem(
  paymentIntentId: string,
): Promise<{ revoked: number }> {
  const db = createServiceClient();
  const { data: item } = await db
    .from("order_items")
    .select("id, order_id, offer_id, product_id, stripe_subscription_id")
    .eq("stripe_payment_intent_id", paymentIntentId)
    .maybeSingle();
  if (!item) return { revoked: 0 };

  const { data: order } = await db
    .from("orders")
    .select("user_id")
    .eq("id", item.order_id as string)
    .maybeSingle();
  if (!order?.user_id) return { revoked: 0 };

  const offerId = item.offer_id as string | null;
  const productId = item.product_id as string | null;
  if (!offerId && !productId) return { revoked: 0 };

  const query = db
    .from("ownership")
    .update({ status: "canceled" })
    .eq("user_id", order.user_id as string);
  const { data } = await (offerId
    ? query.eq("offer_id", offerId)
    : query.eq("product_id", productId as string)
  ).select("id");

  // The app has to hear about it, or the customer keeps what they were
  // refunded for — the same reason the order-level revoke pushes.
  await pushOwnershipStateToApps((data ?? []).map((r) => r.id as string));
  void syncCircleAccess(order.user_id as string);
  return { revoked: data?.length ?? 0 };
}

// Same revocation keyed on the order itself. An order that charged nothing — a
// $0 trial start books no PaymentIntent — still granted access, so it still has
// to be revocable.
export async function revokeOwnershipForOrder(
  orderId: string,
): Promise<{ revoked: number }> {
  const db = createServiceClient();

  const { data: order, error: orderErr } = await db
    .from("orders")
    .select("id, user_id")
    .eq("id", orderId)
    .maybeSingle();
  if (orderErr) throw new Error(`revokeOwnership order: ${orderErr.message}`);
  if (!order?.user_id) return { revoked: 0 };

  await db.from("orders").update({ status: "refunded" }).eq("id", order.id);

  // Only the items bought on THIS order.
  const { data: items, error: itemsErr } = await db
    .from("order_items")
    .select("product_id, offer_id")
    .eq("order_id", order.id);
  if (itemsErr) throw new Error(`revokeOwnership items: ${itemsErr.message}`);

  const productIds = (items ?? []).map((i) => i.product_id).filter(Boolean) as string[];
  const offerIds = (items ?? []).map((i) => i.offer_id).filter(Boolean) as string[];

  let revoked = 0;
  if (productIds.length > 0) {
    const { data } = await db
      .from("ownership")
      .delete()
      .eq("user_id", order.user_id)
      .in("product_id", productIds)
      .select("id");
    revoked += data?.length ?? 0;
  }
  if (offerIds.length > 0) {
    // Only the ones Stripe agrees are over.
    //
    // Refunding this order refunds THIS order's PaymentIntent. A bump's trial
    // subscription is a separate Stripe object that the refund does not touch,
    // so revoking it here withdrew access while the card kept being charged —
    // the customer paid for something they could no longer open, and nobody
    // finds that themselves. Stripe holds the card, so Stripe decides.
    const { data: subs } = await db
      .from("ownership")
      .select("id, stripe_subscription_id")
      .eq("user_id", order.user_id)
      .in("offer_id", offerIds);

    const endable: string[] = [];
    for (const row of subs ?? []) {
      const subId = row.stripe_subscription_id as string | null;
      if (!subId) {
        // A one-time offer, or a grant with no subscription behind it. Nothing
        // is billing, so the refund is the whole story.
        endable.push(row.id as string);
        continue;
      }
      try {
        const sub = await stripe().subscriptions.retrieve(subId);
        if (mapSubscriptionStatus(sub.status) === "canceled") endable.push(row.id as string);
      } catch {
        // Stripe could not answer. Leaving access ON is the safe failure: the
        // worst case is someone keeps a product for a while, rather than a
        // paying customer being locked out by an API blip.
        console.error(`[revokeOwnershipForOrder] could not check ${subId}; leaving access alone`);
      }
    }

    if (endable.length > 0) {
      const { data } = await db
        .from("ownership")
        .update({ status: "canceled" })
        .in("id", endable)
        .select("id");
      revoked += data?.length ?? 0;
      // A refund must reach the app too, or the customer keeps the access they
      // were just refunded for.
      await pushOwnershipStateToApps((data ?? []).map((r) => r.id as string));
    }
  }

  // Tell the CRM too, so a refunded buyer can be untagged. Without this they
  // stay tagged as a customer forever and keep receiving the onboarding
  // sequence for something they no longer own.
  if (revoked > 0) {
    const { data: user } = await db
      .from("users")
      .select("email")
      .eq("id", order.user_id as string)
      .maybeSingle();
    if (user?.email) {
      await sendCrmEvent({
        type: "refunded",
        email: user.email as string,
        occurredAt: Math.floor(Date.now() / 1000),
        orderId: order.id as string,
      });
    }
    // Take back exactly the tags this order applied. Guarded: the refund itself
    // has already gone through, and a CRM outage must not make it look failed.
    //
    // A refund is access ending, so the offers go through the same lifecycle as
    // a cancellation — cancelled tag on, access tag off, trial tag left alone.
    // Products have no lifecycle beyond owning them, so they stay with untag.
    try {
      await untagRevoked({ userId: order.user_id as string, productIds });
      if (offerIds.length > 0) {
        await tagLifecycle({ userId: order.user_id as string, offerIds, status: "canceled" });
      }
    } catch (e) {
      console.error("[revokeOwnershipForOrder] untag failed (refund still stands):", e);
    }
  }
  // Whatever was refunded no longer opens its community.
  void syncCircleAccess(order.user_id as string);
  return { revoked };
}
