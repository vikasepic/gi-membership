import type { OfferPrice } from "@/lib/offer-prices";
// Offer eligibility — correctness, not polish (plan): an offer is NEVER shown
// to a buyer who already owns or subscribes to what it grants.

export type Ownership = {
  productIds: Set<string>;
  appIds: Set<string>;
  /**
   * App id -> the channels already held under it.
   *
   * Needed because three Content Engine offers share ONE grant_app_id, so the
   * app id alone cannot tell Instagram from LinkedIn — and collapsing them to
   * a set of app ids made one active subscription block the other two offers
   * entirely. Empty for an app whose held rows grant no channels (the Funnel
   * App, and any row an app reported itself), which is exactly the case the
   * app-id rule still answers.
   */
  appChannels: Map<string, Set<string>>;
  /** Offers held live. Decides a courses-only offer, which has no product or app to compare. */
  offerIds?: Set<string>;
};

type GrantTarget = {
  id?: string;
  grantType: "product" | "subscription" | "course";
  grantProductId: string | null;
  grantAppId: string | null;
  /** What this offer unlocks inside the app. Absent/empty = the whole app. */
  grantChannels?: string[] | null;
};

/**
 * Whether this offer may be sold to this buyer.
 *
 * Channel-aware since one app is sold as three subscriptions. The rule:
 *
 * - An offer granting NO channels is ineligible to anyone holding that app —
 *   byte-for-byte today's behaviour, which is what keeps the Funnel App and
 *   every product offer unchanged.
 * - An offer granting channels needs its channel set to be disjoint from what
 *   the buyer already holds in that app. So an Instagram subscriber may buy
 *   LinkedIn, but not the bundle: the bundle is priced as the sum of the two
 *   singles, and selling it to a half-holder charges for access they have.
 * - Holding the app through a row we cannot attribute channels to blocks it
 *   too. "They hold this app and we don't know which parts" is not a licence
 *   to sell them the parts again.
 */
export function isOfferEligible(offer: GrantTarget, owned: Ownership): boolean {
  // Courses alone: sold unless this very offer is already held.
  if (offer.grantType === "course") return !!offer.id && !owned.offerIds?.has(offer.id);
  if (offer.grantType === "product") {
    if (!offer.grantProductId) return false; // misconfigured — skip
    return !owned.productIds.has(offer.grantProductId);
  }
  if (!offer.grantAppId) return false; // misconfigured — skip
  if (!owned.appIds.has(offer.grantAppId)) return true; // holds none of this app
  const wanted = offer.grantChannels ?? [];
  if (wanted.length === 0) return false;
  const held = owned.appChannels.get(offer.grantAppId);
  if (!held || held.size === 0) return false;
  return wanted.every((c) => !held.has(c));
}

// Whether an offer may be SHOWN at all — the display-side counterpart to
// isOfferEligible, used for the checkout bump and any other surface that
// presents an offer.
//
// Two independent reasons to hide one: it has been deactivated, or the buyer
// already has what it grants. The second only became reachable once checkout
// supported signed-in members; before that every buyer was brand new and owned
// nothing, which is why the bump was rendered unconditionally.
//
// Fulfilment calls this same helper (createCheckoutIntent) and finalizeOrder
// re-checks `active` before charging, so display and fulfilment cannot drift.
// An earlier version of this comment claimed a two-sided guard while the
// fulfilment side checked only eligibility, leaving a withdrawn offer
// chargeable from a stale page.
export function shouldShowOffer(
  offer: (GrantTarget & { active: boolean }) | null | undefined,
  owned: Ownership,
): boolean {
  if (!offer || !offer.active) return false;
  return isOfferEligible(offer, owned);
}

/**
 * The offer as the coupon actually sells it — its trial, not the price's.
 *
 * A promotion code may carry `trial_days`, and Stripe is handed that number.
 * Everything else read the price's own value, so a code granting 30 days on a
 * no-trial yearly wrote ownership `status: "active"` for a subscription that
 * was trialing and recorded no trial history — leaving the buyer free to take
 * the monthly's 7 days as well. `trial_days=0` against a 7-day price is the
 * same bug pointing the other way.
 *
 * `??`, not a truthiness test: 0 is a coupon saying "no trial", not silence.
 */
export function offerWithCouponTrial<T extends { trialDays: number | null }>(
  offer: T,
  coupon: { trialDays?: number | null } | null | undefined,
): T {
  const trialDays = coupon?.trialDays ?? offer.trialDays;
  return trialDays === offer.trialDays ? offer : { ...offer, trialDays };
}

// What fulfilling this offer charges the saved card RIGHT NOW. A trial
// subscription is $0 today (charged after the trial) — one-time + trial can
// never be a single charge. A recurring offer without a trial bills its first
// period immediately, and that first charge is the first payment when the
// price names one (0101): "$1,500 today, then 11 payments of $150".
export function immediateChargeCents(offer: {
  billingType: "one_time" | "recurring";
  priceCents: number;
  trialDays: number | null;
  firstPaymentCents?: number | null;
}): number {
  if (offer.billingType === "one_time") return offer.priceCents;
  if (offer.trialDays && offer.trialDays > 0) return 0;
  return offer.firstPaymentCents ?? offer.priceCents;
}

/**
 * The price this offer quotes when nobody has chosen one.
 *
 * The first that is showing, by the order the editor put them in. There is no
 * `is_default` column on purpose: it would be a second key describing what the
 * order already says, and hiding the top price SHOULD promote the next one
 * rather than leave the storefront quoting a price nobody can buy.
 */
export function defaultPriceOf(prices: OfferPrice[]): OfferPrice | null {
  return prices.filter((p) => !p.archived)[0] ?? null;
}

/**
 * The offer, as sold at one of its prices.
 *
 * The whole reason the sixty existing readers did not have to change. They
 * were never reading "the offer's price" — they were reading "the price of the
 * thing being sold", and this hands them exactly that with one fact swapped.
 * Same trick as `offerAsSoldTo`, which strips a trial the buyer has used and
 * lets every reader move together.
 *
 * Anything on the money path must be handed the PROJECTED offer. A raw one
 * type-checks perfectly and charges the headline price to somebody who picked
 * the yearly — `immediateChargeCents` takes a structural
 * `{billingType, priceCents, trialDays}`, so nothing catches it.
 */
export function offerAtPrice<T extends PriceFields>(offer: T, price: OfferPrice | null): T {
  if (!price) return offer;
  return {
    ...offer,
    billingType: price.billingType,
    interval: price.interval,
    intervalCount: price.intervalCount,
    trialDays: price.trialDays,
    installments: price.installments,
    priceCents: price.priceCents,
    // Cleared as well as set: an offer whose headline price is a term must
    // not keep its first payment when a buyer picks the monthly price beside it.
    firstPaymentCents: price.firstPaymentCents ?? null,
    accessEndsWithTerm: price.accessEndsWithTerm === true,
    accessMonths: price.accessMonths ?? null,
    compareAtCents: price.compareAtCents,
  };
}

type PriceFields = {
  billingType: "one_time" | "recurring";
  interval: string | null;
  intervalCount: number | null;
  trialDays: number | null;
  installments?: number | null;
  priceCents: number;
  firstPaymentCents?: number | null;
  accessEndsWithTerm?: boolean;
  accessMonths?: number | null;
  compareAtCents: number | null;
};

/**
 * Which offer a click on the upsell actually buys.
 *
 * The page shows two prices; the form sends a side, never an id. So the only
 * thing a tampered request can do is pick the alternative it was already
 * shown — and only if the offer declares one, and only if that one is live.
 *
 * Pure and separate from acceptOto because this is the rule that decides what
 * money moves, and a rule that only exists inside a Stripe call is a rule
 * nobody can check.
 */
export function offerForChoice(
  shown: { id: string },
  alt: { id: string; active: boolean } | null,
  choice: "alt" | undefined,
): string | null {
  if (choice !== "alt") return shown.id;
  // `alt` is resolved server-side from the placement — the product's
  // bump_alt_offer_id or upsell_alt_offer_id — and never from the request.
  if (!alt || !alt.active || alt.id === shown.id) return null;
  return alt.id;
}

/**
 * The second billing option an offer is saved with.
 *
 * Empty means one price. Its own id means somebody picked the offer they are
 * editing — the database refuses that row, and dropping it here turns a
 * mis-click into nothing rather than into a failed save with a constraint
 * error in the message.
 */
export function altOfferIdFor(chosen: string | undefined | null, selfId?: string | null): string | null {
  const id = (chosen ?? "").trim();
  if (!id || id === selfId) return null;
  return id;
}

/**
 * What the second price saves, in its own terms.
 *
 * Derived from the two prices rather than typed: "5 months free" is a fact
 * about $199 against 12 × $29, and a number someone typed once outlives the
 * next price change and starts lying. Null unless the pair is genuinely a
 * monthly and a yearly of the same thing — anything else is a comparison the
 * page should not be making up.
 */
export function altSaving(
  main: { interval: string | null; priceCents: number },
  alt: { interval: string | null; priceCents: number },
): string | null {
  if (main.interval !== "month" || alt.interval !== "year") return null;
  const full = main.priceCents * 12;
  if (alt.priceCents >= full) return null;
  const months = Math.floor((full - alt.priceCents) / main.priceCents);
  if (months < 1) return null;
  return `${months} month${months === 1 ? "" : "s"} free`;
}

/**
 * Whether an offer may sit in another offer's bump slot.
 *
 * Checked when the admin saves rather than when a buyer pays. A slot that can
 * only fail is a slot that fails in front of a customer with a card in their
 * hand, and the message they would see explains nothing.
 */
export function bumpSlotError(
  bump: { id: string; billingType: string; active: boolean; currency: string } | null,
  hostId: string,
  hostCurrency: string,
): string | null {
  if (!bump) return null;
  if (bump.id === hostId) return "An offer cannot bump itself.";
  if (!bump.active) return "That offer is not active, so it cannot be offered as a bump.";
  // The bump's cents are added straight into an amount charged in the HOST's
  // currency (startOfferCheckout: gross - discount + bumpNowCents, one single
  // PaymentIntent) — nothing downstream converts between currencies, so a
  // mismatch would charge, say, 2900 JPY-cents worth of USD cents tacked onto
  // a USD price. Checked here, not just left to the picker, because the
  // picker is convenience and this is the only enforcement saveOffer has.
  if (bump.currency !== hostCurrency) {
    return "A bump must be priced in the same currency as this offer.";
  }
  return null;
}

/**
 * Whether an offer may sit in another offer's UPSELL slot.
 *
 * Deliberately NOT bumpSlotError with a flag: a bump rides the host's own
 * single PaymentIntent (its cents are added straight into that amount), so a
 * recurring one would need a subscription created off-session right after —
 * which Stripe refuses on an India-issued card with no e-mandate. An upsell is
 * never folded into another payment: acceptOto charges or subscribes the saved
 * card on its own, the same as buying that offer any other way, so there is no
 * off-session-at-checkout failure mode for a recurring one to create here. If
 * a future edit "harmonises" these two functions by sharing the billing-type
 * check, it will refuse the exact case this feature exists to allow.
 *
 * Currency is still checked, even though the mechanism differs from a bump's:
 * an upsell is its own separate Stripe object in its own currency, so nothing
 * downstream would fail on a mismatch. It is refused anyway because every
 * placement in this store assumes one currency across a single buyer's
 * checkout, and a buyer charged in USD who is then upsold in EUR moments later
 * is a confusing storefront, not a technical one.
 */
export function upsellSlotError(
  upsell: { id: string; active: boolean; currency: string } | null,
  hostId: string,
  hostCurrency: string,
): string | null {
  if (!upsell) return null;
  if (upsell.id === hostId) return "An offer cannot upsell itself.";
  if (!upsell.active) return "That offer is not active, so it cannot be offered as an upsell.";
  if (upsell.currency !== hostCurrency) {
    return "An upsell must be priced in the same currency as this offer.";
  }
  return null;
}
