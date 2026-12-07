import "server-only";
import type Stripe from "stripe";
import { createServiceClient } from "@/lib/supabase/server";
import { trackServerEvent } from "@/lib/tracking";
import { eventIdFor } from "@/lib/analytics/events";
import { buyerContextFor } from "@/lib/checkout";
import { sendEmail, buildReceiptEmail } from "@/lib/email";
import { getSettingsOrDefaults } from "@/lib/settings";
import { firstNameOf } from "@/lib/post-purchase-email";
import { buildRenewalEmail, planNameOf } from "@/lib/renewal-email";

/**
 * The money that arrives after the checkout.
 *
 * A subscription used to produce exactly one order: the one made at the
 * checkout, which on a 7-day trial is $0. The real charge on day 7, and every
 * renewal after it, reached Stripe and nothing else — no order row, no
 * receipt, no conversion event.
 *
 * The bookkeeping was the smaller half. Meta was told StartTrial at signup and
 * never told the trial converted, so the only purchase signal it had to
 * optimise towards was people who take free trials — the exact failure the
 * comment in track-purchase.tsx was written to avoid.
 *
 * A renewal is an order. Same table, same items, same receipt, and a Purchase
 * keyed on the invoice.
 */

/** Invoices that are NOT the checkout that has already been reported. */
const RENEWAL_REASONS = new Set(["subscription_cycle", "subscription_update", "subscription_threshold"]);

/**
 * When the money actually moved, in unix seconds.
 *
 * `created` is when Stripe RAISED the invoice, which is not the same day it
 * was paid: a card that declines is retried for up to about two weeks, and the
 * charge lands whenever one of those attempts finally works.
 *
 * Both the order's date and the conversion event's timestamp read this, and
 * they must agree. They did not until 19 Oct 2026: the order used `paid_at`
 * while the Meta event used `created`, four lines apart. A Content Engine
 * invoice raised 30 Sep and collected 13 Oct was therefore reported to Meta as
 * a 30 Sep sale, thirteen days old, and Meta refuses anything over seven days
 * (`error_subcode` 2804003, `is_transient: false`). Not transient means no
 * retry, so the sale was never reported at all and nothing failed loudly
 * enough to notice. Every dunned renewal would have been lost the same way.
 */
export function paidAtSecondsOf(invoice: Stripe.Invoice): number {
  return (invoice.status_transitions?.paid_at ?? invoice.created) || Math.floor(Date.now() / 1000);
}

export type RenewalResult =
  | { recorded: false; reason: string }
  | { recorded: true; orderId: string; amountCents: number };

export async function recordRenewal(
  invoice: Stripe.Invoice,
  opts?: {
    /**
     * Email the buyer. Off for the backfill: a receipt for a charge from three
     * months ago is not a receipt, it is a support ticket.
     */
    receipt?: boolean;
    /**
     * Report the conversion. Off for anything outside Meta's seven-day window,
     * which would be refused anyway — and a months-old sale reported as though
     * it were fresh would train delivery on the wrong week.
     */
    track?: boolean;
  },
): Promise<RenewalResult> {
  // `subscription_create` is the invoice raised by the checkout itself. That
  // sale is already an order and already a Purchase; recording it here would
  // bill the buyer nothing twice and count the conversion twice.
  const reason = invoice.billing_reason ?? "";
  const firstCharge = reason === "subscription_create";
  if (!RENEWAL_REASONS.has(reason) && !firstCharge) return { recorded: false, reason: `billing_reason ${reason || "none"}` };

  // A $0 invoice is a trial period rolling over, or a credit covering the
  // whole amount. Nothing moved, so there is nothing to receipt or report.
  const amountCents = invoice.amount_paid ?? 0;
  if (amountCents <= 0) return { recorded: false, reason: "nothing charged" };

  // Stripe moved tax off the invoice root between API versions. Read it
  // defensively rather than pinning a shape that changes under us — a wrong
  // tax figure on a receipt is worse than none.
  const taxCents = taxOf(invoice);

  const sub = subscriptionIdOf(invoice);
  if (!sub) return { recorded: false, reason: "no subscription" };

  const db = createServiceClient();

  // Dated when Stripe took the money, not when this ran. A backfill months
  // later that stamps today puts every renewal on one day.
  const paidAt = new Date(paidAtSecondsOf(invoice) * 1000).toISOString();

  // Who this is, found through the subscription rather than the customer: one
  // Stripe customer can hold several subscriptions, and the renewal belongs to
  // exactly one of them.
  const origin = await originOrderFor(sub);
  if (!origin) return { recorded: false, reason: "no order for subscription" };
  // The checkout's own invoice is already an order — unless nothing on our
  // side ever wrote one, which is a subscription an app started. Seen 21 Sep
  // 2026: a member with two paid months and a Total paid of $0.
  //
  // Asked of the invoice as well as of our own rows, because the rows can be
  // late: on 6 Dec 2026 this webhook ran two seconds before the checkout
  // wrote the order line that ties the subscription to its order, found only
  // the access row, took the sale for an app's, and booked its $900 a second
  // time as a renewal. The mark the checkout leaves on the subscription is
  // there from the instant Stripe creates it.
  if (firstCharge && (origin.fromOrder || firstChargeIsTheCheckouts(invoice))) return { recorded: false, reason: `billing_reason ${reason}` };

  const { data: created, error } = await db
    .from("orders")
    .insert({
      store_id: origin.storeId,
      user_id: origin.userId,
      email: origin.email,
      status: "paid",
      currency: (invoice.currency ?? origin.currency) || "usd",
      subtotal_cents: invoice.subtotal ?? amountCents,
      total_cents: amountCents,
      tax_cents: taxCents,
      stripe_customer_id: origin.stripeCustomerId,
      stripe_invoice_id: invoice.id,
      // Dated when Stripe took the money, not when this ran. A backfill
      // months later that stamps today puts every renewal on one day.
      created_at: paidAt,
      // Straight from the invoice — Stripe stamps every object with its own
      // mode, which is a better answer than the key we happen to be holding.
      livemode: invoice.livemode !== false,
      // Carried so the renewal is attributable to the campaign that won the
      // original sale — a conversion with no match data is a conversion Meta
      // can count but not learn from.
      visitor_id: origin.visitorId,
      // NOT NULL with a default of false; an explicit null overrides the
      // default and fails the insert. Nobody consented to what nobody asked.
      tracking_consent: origin.trackingConsent ?? false,
      buyer_country: origin.buyerCountry,
      // The campaign that won the sale owns its renewals too.
      utm_first: origin.utmFirst,
      utm_last: origin.utmLast,
      referrer: origin.referrer,
      // The request that bought the subscription. A webhook has none of its
      // own, and `buyerContextFor` reads these off the row it is handed — so
      // without them every renewal reached Meta with no client_ip_address and
      // no client_user_agent, which is most of why Purchase match quality sat
      // at 6.7 with both keys at 16.7% on 20 Oct 2026.
      client_ip: origin.clientIp,
      client_user_agent: origin.userAgent,
      source_url: origin.sourceUrl,
    })
    .select("id")
    .single();

  // The unique index on stripe_invoice_id is the idempotency guard. Stripe
  // redelivers on any non-2xx and on its own schedule, and two deliveries
  // racing would otherwise both read "no order yet" and both write one.
  if (error) {
    if (error.code === "23505") {
      // Already recorded — but a row written before this function dated its
      // orders by the invoice carries the day the backfill ran. Correct it
      // in place: the money is right, only its date was wrong.
      const { data: fixed } = await db
        .from("orders")
        .update({ created_at: paidAt })
        .eq("stripe_invoice_id", invoice.id)
        .neq("created_at", paidAt)
        .select("id");
      return { recorded: false, reason: fixed?.length ? "already recorded, date corrected" : "already recorded" };
    }
    throw new Error(`recordRenewal order: ${error.message}`);
  }
  const orderId = created.id as string;

  const description = descriptionOf(invoice) ?? origin.description ?? "Subscription";
  const { error: itemErr } = await db.from("order_items").insert({
    store_id: origin.storeId,
    order_id: orderId,
    kind: "renewal",
    product_id: origin.productId,
    offer_id: origin.offerId,
    description,
    amount_cents: amountCents,
    stripe_subscription_id: sub,
  });
  if (itemErr) throw new Error(`recordRenewal item: ${itemErr.message}`);

  // Neither of the two below may fail the webhook: the money is taken and the
  // order is written, and a 500 here has Stripe redeliver an invoice we have
  // already recorded — which the unique index then rejects, turning a missing
  // receipt into an endlessly retried delivery.
  if (opts?.receipt !== false) try {
    const currency = (invoice.currency ?? origin.currency) || "usd";
    const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "https://grow.greaterinside.com";
    // A plan that renewed gets the thank-you with the receipt inside it, in
    // the welcome email's look and from its sender. Anything else (a plan
    // change, an instalment, the thank-you switched off) gets the plain receipt.
    const period = renewedPeriodOf(invoice);
    const settings = period ? await getSettingsOrDefaults() : null;
    if (period && settings?.renewalEmail.enabled) {
      const look = settings.postPurchaseEmail;
      const { data: profile } = await db.from("users").select("username").eq("email", origin.email).maybeSingle();
      await sendEmail(
        origin.email,
        buildRenewalEmail({
          firstName: firstNameOf(profile?.username as string | null),
          plan: planNameOf(description),
          amountCents,
          taxCents,
          currency,
          paidAt: new Date(paidAt),
          periodStart: period.start,
          nextDate: period.end,
          orderId,
          siteUrl,
          settings: settings.renewalEmail,
          look,
        }),
        { from: look.senderName ? `${look.senderName} <${look.senderEmail}>` : look.senderEmail, replyTo: look.replyTo },
      );
    } else {
      await sendEmail(
        origin.email,
        buildReceiptEmail({
          email: origin.email,
          orderId,
          lines: [{ description, amountCents }],
          totalCents: amountCents,
          taxCents,
          currency,
          siteUrl,
        }),
      );
    }
  } catch (e) {
    console.error("[recordRenewal] receipt failed (the order is recorded):", e);
  }

  if (opts?.track !== false) try {
    // Every renewal reports. This used to be gated on the ORIGINATING order's
    // stored consent flag, which after the banner's removal would have meant a
    // subscription sold before 11 Sep 2026 could never report a renewal —
    // a permanent silence keyed on a column nothing writes any more.
    const who = await buyerContextFor(orderId);
    if (who) {
      await trackServerEvent({
        ...who,
        // Keyed on the INVOICE. The order's own id would work too, but the
        // invoice is the thing Stripe will redeliver, so it is the id both
        // sides of a retry agree on.
        eventId: eventIdFor("Purchase", invoice.id ?? orderId),
        eventName: "Purchase",
        valueCents: amountCents,
        currency: (invoice.currency ?? origin.currency) || "usd",
        orderId,
        // The same instant the order is dated by. Not `created`: see
        // paidAtSecondsOf for the seven-day refusal that cost.
        occurredAt: paidAtSecondsOf(invoice),
      });
    }
  } catch (e) {
    console.error("[recordRenewal] tracking failed (the order is recorded):", e);
  }

  return { recorded: true, orderId, amountCents };
}

/**
 * The period a plan renewed for, or null when "your plan has renewed" would be
 * untrue: a plan change, an instalment of a payment plan (it ends after N
 * payments, so there may be no next one), or a line with no period.
 */
function renewedPeriodOf(invoice: Stripe.Invoice): { start: Date; end: Date } | null {
  if (invoice.billing_reason !== "subscription_cycle") return null;
  // Checkout writes `installments` there for a payment plan.
  if (subscriptionMetaOf(invoice).installments) return null;
  const p = invoice.lines?.data?.[0]?.period;
  if (!p?.end) return null;
  return { start: new Date(p.start * 1000), end: new Date(p.end * 1000) };
}

/**
 * The subscription's metadata as Stripe copied it onto the invoice: under
 * `parent` now, on the root in older API versions.
 */
function subscriptionMetaOf(invoice: Stripe.Invoice): Record<string, string> {
  const i = invoice as unknown as {
    parent?: { subscription_details?: { metadata?: Record<string, string> | null } | null } | null;
    subscription_details?: { metadata?: Record<string, string> | null } | null;
  };
  return i.parent?.subscription_details?.metadata ?? i.subscription_details?.metadata ?? {};
}

/**
 * Whether this invoice belongs to a subscription this store's checkout made.
 * Every checkout path stamps `store_created` on the subscription as it
 * creates it; one a connected app started has no such mark.
 */
export function firstChargeIsTheCheckouts(invoice: Stripe.Invoice): boolean {
  return subscriptionMetaOf(invoice).store_created === "true";
}

/** Total tax on the invoice, across the API versions that moved it. */
function taxOf(invoice: Stripe.Invoice): number {
  const i = invoice as unknown as {
    tax?: number | null;
    total_taxes?: { amount?: number | null }[] | null;
  };
  if (typeof i.tax === "number") return i.tax;
  return (i.total_taxes ?? []).reduce((n, t) => n + (t.amount ?? 0), 0);
}

/** Stripe moved this off the invoice root; read it from either shape. */
export function subscriptionIdOf(invoice: Stripe.Invoice): string | null {
  // Current API: the id lives under `parent`. Older shapes carried it on the
  // invoice and on each line. Seen 21 Sep 2026: every real renewal read as
  // "no subscription" because only the older shapes were checked.
  const parent = (invoice as unknown as { parent?: { subscription_details?: { subscription?: string | { id: string } | null } | null } | null }).parent;
  const fromParent = parent?.subscription_details?.subscription;
  if (typeof fromParent === "string") return fromParent;
  if (fromParent && typeof fromParent === "object") return fromParent.id;
  const legacy = (invoice as unknown as { subscription?: string | { id: string } | null }).subscription;
  if (typeof legacy === "string") return legacy;
  if (legacy && typeof legacy === "object") return legacy.id;
  for (const line of invoice.lines?.data ?? []) {
    const l = line as unknown as { subscription?: string | null; parent?: { subscription_item_details?: { subscription?: string | null } | null } | null };
    const s = l.parent?.subscription_item_details?.subscription ?? l.subscription;
    if (typeof s === "string") return s;
  }
  return null;
}

/** "Content Engine — monthly", from the invoice's own line rather than ours. */
function descriptionOf(invoice: Stripe.Invoice): string | null {
  const line = invoice.lines?.data?.[0];
  return line?.description?.trim() || null;
}

type Origin = {
  storeId: string;
  userId: string | null;
  email: string;
  currency: string;
  stripeCustomerId: string | null;
  visitorId: string | null;
  trackingConsent: boolean | null;
  buyerCountry: string | null;
  utmFirst: Record<string, string>;
  utmLast: Record<string, string>;
  referrer: string | null;
  /**
   * The request the sale was made from.
   *
   * A renewal is written from a webhook, so there is no request of its own and
   * these are the only true ones its conversion event can carry. Same reason
   * the day-7 Subscribe in lib/tracking-receipt.ts reads them off the order
   * that bought the trial.
   */
  clientIp: string | null;
  userAgent: string | null;
  sourceUrl: string | null;
  productId: string | null;
  offerId: string | null;
  description: string | null;
  /**
   * False when the subscription has no order line — one started from a
   * connected app rather than the store's checkout. Its first invoice was
   * never an order, so that one is recorded here too.
   */
  fromOrder: boolean;
};

/**
 * The checkout this subscription came from.
 *
 * Through order_items, which is where the subscription id is written for both
 * a product bought on a recurring plan and an offer. The oldest matching line
 * wins: a renewal recorded by this function also carries the subscription id,
 * and pointing a renewal at the previous renewal would walk the chain instead
 * of reaching the sale.
 */
async function originOrderFor(subscriptionId: string): Promise<Origin | null> {
  const db = createServiceClient();
  const { data: item } = await db
    .from("order_items")
    .select("order_id, product_id, offer_id, description")
    .eq("stripe_subscription_id", subscriptionId)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (!item) return originFromOwnership(db, subscriptionId);

  const { data: order } = await db
    .from("orders")
    .select(
      "store_id, user_id, email, currency, stripe_customer_id, visitor_id, tracking_consent, buyer_country, utm_first, utm_last, referrer, client_ip, client_user_agent, source_url",
    )
    .eq("id", item.order_id as string)
    .maybeSingle();
  if (!order) return null;

  return {
    storeId: order.store_id as string,
    userId: (order.user_id as string | null) ?? null,
    email: order.email as string,
    currency: (order.currency as string) ?? "usd",
    stripeCustomerId: (order.stripe_customer_id as string | null) ?? null,
    visitorId: (order.visitor_id as string | null) ?? null,
    trackingConsent: (order.tracking_consent as boolean | null) ?? null,
    buyerCountry: (order.buyer_country as string | null) ?? null,
    utmFirst: (order.utm_first as Record<string, string> | null) ?? {},
    utmLast: (order.utm_last as Record<string, string> | null) ?? {},
    referrer: (order.referrer as string | null) ?? null,
    clientIp: (order.client_ip as string | null) ?? null,
    userAgent: (order.client_user_agent as string | null) ?? null,
    sourceUrl: (order.source_url as string | null) ?? null,
    productId: (item.product_id as string | null) ?? null,
    offerId: (item.offer_id as string | null) ?? null,
    description: (item.description as string | null) ?? null,
    fromOrder: true,
  };
}

/**
 * A subscription with no order line, found through the member's access row.
 *
 * Recorded only when that row names a Grow offer or product. A connected app
 * that bills its own signups (the Funnel App's gi-funnel subscriptions) also
 * reports them on access rows; those charges are the app's, not Grow's, and
 * are not booked here (decided 30 Sep 2026, see lib/app-billed).
 */
async function originFromOwnership(
  db: ReturnType<typeof createServiceClient>,
  subscriptionId: string,
): Promise<Origin | null> {
  const { data: own } = await db
    .from("ownership")
    .select("store_id, user_id, product_id, offer_id, app_id, users(email), apps(name), offers(name), products(title)")
    .eq("stripe_subscription_id", subscriptionId)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (!own?.user_id) return null;
  // No Grow offer or product: the app billed this itself. Its charges are the
  // app's to report, not Grow's (decided 30 Sep 2026; see lib/app-billed).
  if (!own.offer_id && !own.product_id) return null;
  const one = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? (v[0] ?? null) : (v ?? null));
  const user = one(own.users as { email?: string } | { email?: string }[] | null);
  if (!user?.email) return null;
  const description =
    one(own.offers as { name?: string } | { name?: string }[] | null)?.name ??
    one(own.products as { title?: string } | { title?: string }[] | null)?.title ??
    one(own.apps as { name?: string } | { name?: string }[] | null)?.name ??
    null;
  return {
    storeId: own.store_id as string,
    userId: own.user_id as string,
    email: user.email,
    currency: "usd",
    stripeCustomerId: null,
    visitorId: null,
    trackingConsent: null,
    buyerCountry: null,
    utmFirst: {},
    utmLast: {},
    referrer: null,
    // An app's own signup never passed through a checkout of ours, so there is
    // no request to carry. Inventing one is worse than sending none: Meta
    // matches on the address.
    clientIp: null,
    userAgent: null,
    sourceUrl: null,
    productId: (own.product_id as string | null) ?? null,
    offerId: (own.offer_id as string | null) ?? null,
    description,
    fromOrder: false,
  };
}

/**
 * Every renewal Stripe has already collected, written into the books.
 *
 * The handler only sees what arrives from now on, and this store has been
 * selling subscriptions since before it existed — so without this the first
 * months of recurring revenue stay in Stripe alone.
 *
 * Walks OUR subscriptions and asks Stripe for each one's invoices, rather than
 * listing the account's invoices and filtering. The first version did the
 * latter and scanned 500 invoices belonging to Beam, Flux, Ledger and the
 * other apps on this shared Stripe account without reaching a single one of
 * ours — 142 of them were not even subscription invoices. Asking per
 * subscription is exact, is a fraction of the calls, and does not read another
 * app's customers at all.
 *
 * Deliberately quiet. No receipts: an email about a charge from three months
 * ago is not a receipt, it is a support ticket. And no conversion event beyond
 * Meta's seven-day window, which would be refused anyway — a months-old sale
 * reported as though it were fresh would train delivery on the wrong week.
 *
 * Safe to run twice: every write goes through recordRenewal, and the unique
 * index on the invoice id is what makes the second run a no-op.
 */
export async function backfillRenewals(): Promise<{
  subscriptions: number;
  scanned: number;
  recorded: number;
  skipped: Record<string, number>;
  totalCents: number;
}> {
  const { stripe } = await import("@/lib/stripe");
  const db = createServiceClient();
  const freshAfter = Math.floor(Date.now() / 1000) - 7 * 24 * 60 * 60;

  // Ours, from our own records. Deduplicated: one subscription can appear on
  // several lines once its renewals are booked.
  const [{ data: lines }, { data: owns }] = await Promise.all([
    db.from("order_items").select("stripe_subscription_id").not("stripe_subscription_id", "is", null),
    // And the access rows: a subscription an app started has no order line
    // and would otherwise never be walked.
    db.from("ownership").select("stripe_subscription_id").not("stripe_subscription_id", "is", null),
  ]);
  const subs = [...new Set([...(lines ?? []), ...(owns ?? [])].map((l) => l.stripe_subscription_id as string).filter(Boolean))];

  const out = {
    subscriptions: subs.length,
    scanned: 0,
    recorded: 0,
    skipped: {} as Record<string, number>,
    totalCents: 0,
  };
  const note = (reason: string) => {
    out.skipped[reason] = (out.skipped[reason] ?? 0) + 1;
  };

  for (const sub of subs) {
    try {
      for await (const invoice of stripe().invoices.list({ subscription: sub, status: "paid", limit: 100 })) {
        out.scanned += 1;
        try {
          const res = await recordRenewal(invoice, {
            receipt: false,
            track: (invoice.created ?? 0) >= freshAfter,
          });
          if (res.recorded) {
            out.recorded += 1;
            out.totalCents += res.amountCents;
          } else {
            note(res.reason);
          }
        } catch (e) {
          // One unrecordable invoice must not end the sweep — the rest are
          // still revenue nobody has booked.
          note(`error: ${e instanceof Error ? e.message : String(e)}`.slice(0, 120));
        }
      }
    } catch (e) {
      // A subscription Stripe no longer knows, most likely. Counted, not fatal.
      note(`subscription ${sub}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 120));
    }
  }
  return out;
}
