import type Stripe from "stripe";
import { stripe } from "@/lib/stripe";
import { recordRenewal, subscriptionIdOf } from "@/lib/renewals";
import { reportAffiliateRefund } from "@/lib/affiliate-tracker";
import { reportReversal, handleDispute, disputeWon } from "@/lib/reversals";
import { orderForPaymentIntent, orderForInvoicePayment } from "@/lib/orders";
import { finalizeOrder } from "@/lib/checkout";
import { completeOfferCheckout } from "@/lib/offer-checkout";
import { sendPaymentFailedEmail } from "@/lib/subscription-emails";
import {
  syncSubscriptionOwnership,
  markPlanPaidOff,
  markTermEnded,
  revokeOwnershipForPaymentIntent,
  revokeOwnershipForOrder,
} from "@/lib/subscription-sync";
import { endedPlanIsPaidOff } from "@/lib/payment-plans-stripe";
import { endedAs } from "@/lib/payment-plans";
import { pushSubscriptionToApps } from "@/lib/app-sync";
import { linkRefundsToInvoice } from "@/lib/credit-notes";
import { syncSubscriptionQuietly } from "@/lib/subscriptions";

// Stripe webhook — the authoritative order finalizer and subscription-state
// owner. Calls the SAME idempotent finalizeOrder as the thank-you page, so the
// two never diverge. The signing secret comes from `stripe listen` (dev) or the
// Dashboard endpoint (prod).
export async function POST(req: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  const sig = req.headers.get("stripe-signature");
  if (!secret || !sig) return new Response("Webhook not configured", { status: 400 });

  const body = await req.text(); // raw body required for signature verification
  let event: Stripe.Event;
  try {
    event = stripe().webhooks.constructEvent(body, sig, secret);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "invalid signature";
    return new Response(`Webhook signature failed: ${msg}`, { status: 400 });
  }

  switch (event.type) {
    case "payment_intent.succeeded": {
      const pi = event.data.object as Stripe.PaymentIntent;
      // A standalone offer's PaymentIntent has no order row for finalizeOrder
      // to find — offer-checkout.ts doesn't write one until completeOfferCheckout
      // runs, which otherwise only happens on the buyer's own way back through
      // the return route. Closing the tab after confirming would then mean
      // charged, no order, no ownership, no email, and nothing left to retry.
      // offerId is how the two are told apart: only an offer's own intent
      // carries it (a product's carries productId/bumpOfferId instead).
      // completeOfferCheckout is idempotent the same way finalizeOrder already
      // is here — the eligibility re-check short-circuits a second run, and
      // fulfilment's idempotency key is derived from the intent id — so this
      // racing the return route is safe.
      if (pi.metadata?.offerId) {
        const result = await completeOfferCheckout(pi.id);
        // Redeliver ONLY a failure a second pass can actually heal.
        // "order_failed" is a claim/DB hiccup that a retry can win, and
        // "grant_failed" is completeOfferCheckout's own paid-path key — the
        // PaymentIntent already succeeded, the order was voided for a retry,
        // and returning 200 here would tell Stripe this event is handled
        // while the buyer has no order and no ownership row. "unavailable"
        // and "unknown_intent_metadata" are the opposite: permanent. No
        // redelivery ever makes a withdrawn offer active again or grows
        // metadata an old (or foreign) intent was never written with —
        // throwing on those would have Stripe retry a failure forever for no
        // gain. Same shape finalizeOrder already uses a few lines below
        // (throwing out of this handler so Stripe's own retry redelivers).
        if (!result.ok && (result.error === "order_failed" || result.error === "grant_failed")) {
          throw new Error(`completeOfferCheckout: ${result.error}`);
        }
      } else {
        await finalizeOrder(pi.id);
      }
      break;
    }

    // Subscription lifecycle: trial -> active at day 7, dunning on a failed
    // renewal, cancellation. Store-created subs are tagged store_created in
    // metadata; we only own those (the connected app owns its own).
    // The billing copy the admin reads (migration 0086). Its own case so a
    // subscription's very first event — created, which nothing else here
    // handled — writes the trial end the Members page shows. Never throws.
    case "customer.subscription.created": {
      await syncSubscriptionQuietly((event.data.object as Stripe.Subscription).id);
      break;
    }

    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      const sub = event.data.object as Stripe.Subscription;
      await syncSubscriptionQuietly(sub.id);
      // A plan that ended is either paid off or given up on, and the event
      // looks the same either way (endedPlanIsPaidOff counts the invoices).
      // Paid off keeps its access and never reaches the cancellation below,
      // which is where the CRM's Cancelled tag is applied.
      // A fixed term with every payment in is the third outcome: access
      // ends, the term-ended tag goes on, and it is not a cancellation either.
      if (event.type === "customer.subscription.deleted") {
        const outcome = endedAs(await endedPlanIsPaidOff(sub), sub.metadata);
        if (outcome === "paid_off") {
          await markPlanPaidOff(sub.id);
          break;
        }
        if (outcome === "term_ended") {
          await markTermEnded(sub.id);
          break;
        }
      }
      const status = event.type === "customer.subscription.deleted" ? "canceled" : sub.status;
      await syncSubscriptionOwnership(sub.id, status);
      break;
    }

    // Failed renewal (expired/declined card) and off-session 3DS at the day-7
    // conversion. Both flag the account for dunning without revoking access —
    // Stripe keeps retrying, and the subscription.updated event that follows
    // carries the authoritative status.
    case "invoice.payment_failed":
    case "invoice.payment_action_required": {
      const subId = subscriptionIdOf(event.data.object as Stripe.Invoice) ?? undefined;
      if (subId) {
        await syncSubscriptionQuietly(subId);
        await syncSubscriptionOwnership(subId, "past_due");
        // Access is deliberately kept while Stripe retries, so this email is
        // the only thing standing between an expired card and a customer who
        // silently disappears. Guarded: a mail failure must not 500 the
        // webhook and have Stripe redeliver a state we already applied.
        try {
          await sendPaymentFailedEmail(subId);
        } catch (e) {
          console.error("[stripe webhook] dunning email failed:", e);
        }
      }
      break;
    }

    // Stripe fires this a fixed three days before a trial converts and there
    // is no setting for it — measured 22 Sep 2026 across twenty live events,
    // every one at exactly 3.00 days. The owner wants the reminder one day
    // out, so the send moved to our own hourly sweep
    // (app/api/cron/trial-reminders) and this event no longer mails anyone.
    //
    // Kept as an explicit no-op rather than deleted: the live endpoint still
    // subscribes to it, and an unhandled case falling through to the default
    // would read as an event we forgot rather than one we decided about.
    case "customer.subscription.trial_will_end":
      break;

    // Money that arrives after the checkout: a trial converting on day 7, and
    // every renewal after it. Until this existed a subscription produced
    // exactly one order — the $0 one made at the checkout — and every real
    // charge for the life of it reached Stripe and nothing else. No order, no
    // receipt, and no conversion event, so Meta was told a trial started and
    // never told it converted.
    case "invoice.payment_succeeded": {
      const invoice = event.data.object as Stripe.Invoice;
      const paidSub = subscriptionIdOf(invoice);
      await syncSubscriptionQuietly(paidSub ?? undefined);
      const res = await recordRenewal(invoice);
      // The apps hear about the payment too: last paid, next payment. After
      // the sync above, which is where those dates come from.
      if (paidSub) await pushSubscriptionToApps(paidSub);
      // Loud on purpose. This is the one webhook that arrives every month for
      // the life of every subscription, so a reason that turns out to be wrong
      // is a reason worth being able to grep for.
      if (!res.recorded) console.log(`[stripe webhook] invoice ${invoice.id} not recorded: ${res.reason}`);
      break;
    }

    // A refund takes back what the order granted — and says so.
    //
    // It used to only revoke. The sale stayed in Meta and GA4 as revenue for
    // good, so the reported figure drifted from the money in the bank and the
    // platforms kept optimising towards whatever produced a sale that was
    // handed straight back.
    case "charge.refunded": {
      const charge = event.data.object as Stripe.Charge;
      const piId =
        typeof charge.payment_intent === "string"
          ? charge.payment_intent
          : charge.payment_intent?.id;
      if (!piId) break;
      await revokeOwnershipForPaymentIntent(piId);

      let order = await orderForPaymentIntent(piId);
      // A renewal order is keyed on its invoice, so the PaymentIntent finds
      // nothing above: no access revoked, no reversal reported, the sale
      // still counted (seen 1 Oct 2026). Reach it through the invoice.
      if (!order) {
        const renewal = await orderForInvoicePayment(piId).catch(() => null);
        if (renewal) {
          order = renewal;
          await revokeOwnershipForOrder(renewal.id);
          // Stripe shows a refund on an invoice only through a credit note,
          // and a refund made on the charge has none (lib/credit-notes.ts).
          await linkRefundsToInvoice(renewal.invoiceId, charge.id).catch((e) =>
            console.error("[stripe webhook] could not put the refund on its invoice:", e),
          );
        }
      }
      if (order) {
        await reportReversal({
          orderId: order.id,
          // What was actually given back. A partial refund is not the whole
          // order, and reporting the order total would subtract more revenue
          // than ever left.
          amountCents: charge.amount_refunded ?? 0,
          currency: charge.currency ?? order.currency,
          kind: "Refund",
          stripeId: charge.id,
        });
        // This refund's own amount: amount_refunded is the running total, so
        // a second partial refund must not be reported as the sum of both.
        const before = (event.data.previous_attributes as { amount_refunded?: number } | undefined)?.amount_refunded ?? 0;
        await reportAffiliateRefund({
          orderId: order.id,
          eventId: event.id,
          refundedCents: (charge.amount_refunded ?? 0) - before,
        });
      }
      break;
    }

    // The bank reversing a payment over our head.
    //
    // Nothing handled this at all: somebody disputed a charge, won by default
    // because no evidence was filed, and kept their access. The funds go the
    // moment a dispute opens, so access goes with them — and the store finds
    // out, because a dispute has a deadline and one nobody answers is lost.
    case "charge.dispute.created": {
      await handleDispute(event.data.object as Stripe.Dispute, revokeOwnershipForPaymentIntent);
      break;
    }

    case "charge.dispute.closed": {
      const dispute = event.data.object as Stripe.Dispute;
      if (dispute.status === "won") await disputeWon(dispute);
      break;
    }

    default:
      break;
  }

  return Response.json({ received: true });
}
