import { money } from "@/lib/money";
import { cadenceWords, isPlan, planSentence } from "@/lib/payment-plans";

/**
 * One way to buy a thing.
 *
 * Named for offers because they had it first; a product's ways to pay are
 * these, exactly — same columns, same rules, same helpers. Renaming the type
 * would touch forty files to say something this sentence says, so it says it
 * here instead.
 *
 *
 * An offer used to be one price, and a second price meant a second offer —
 * with its own copy, its own bump design, its own OTO page and its own CRM
 * tags, all of it duplicated so that "monthly or yearly" could be asked. This
 * is the answer to that: the offer is the thing, and these are the ways to pay
 * for it.
 *
 * No currency of its own, deliberately. It lives on the offer and every price
 * shares it — a radio group whose options are in different currencies is not a
 * feature, and the placement picker has always filtered by currency for that
 * reason.
 *
 * Nothing here touches Stripe. Subscriptions are created with inline
 * `price_data` and one-time offers are a bare PaymentIntent, so a price is
 * numbers the charge is built from rather than an object that has to exist
 * somewhere first.
 */
export type OfferPrice = {
  id: string;
  /** Optional. Blank means "say it in terms of what it costs". */
  label: string;
  billingType: "one_time" | "recurring";
  interval: "day" | "week" | "month" | "year" | null;
  intervalCount: number;
  trialDays: number | null;
  /** Set: charge this many times, then stop. A payment plan. See lib/payment-plans.ts. */
  installments: number | null;
  priceCents: number;
  /**
   * What the first charge is, in place of `priceCents`. Offer prices only, and
   * only with `installments`: "$1,500 today, then 11 payments of $150".
   * Optional so every fixture written before 0101 still type-checks.
   */
  firstPaymentCents?: number | null;
  /** When the last period of the instalments ends, access ends. Without it a plan keeps what it bought. */
  accessEndsWithTerm?: boolean;
  /**
   * A one-payment price: access lasts this many calendar months from purchase
   * (0102). Null or absent: the buyer keeps it. Offer prices only.
   */
  accessMonths?: number | null;
  compareAtCents: number | null;
  /** Hidden from new buyers. Never deleted while anybody is on it. */
  archived: boolean;
};

/**
 * The old price to strike, and the saving, for a price with a compare-at that
 * is above what is charged today (the first payment, on a plan that has one).
 * Null otherwise: a "was" price that is not higher is not a saving.
 */
export function compareFor(p: Pick<OfferPrice, "compareAtCents" | "priceCents" | "firstPaymentCents">): { wasCents: number; saveCents: number } | null {
  const now = p.firstPaymentCents ?? p.priceCents;
  if (p.compareAtCents == null || p.compareAtCents <= now) return null;
  return { wasCents: p.compareAtCents, saveCents: p.compareAtCents - now };
}

export const INTERVALS = ["day", "week", "month", "year"] as const;

/**
 * The prices of one offer, in the order the editor put them in.
 *
 * `sortOrder` is not on OfferPrice because nothing outside this needs it — the
 * order IS the array order everywhere else. It arrives on the row from the
 * database, so the sort happens once, here, at the point of hydration. Two
 * readers sorting differently is how the checkout ends up charging the option
 * beside the one that was ticked.
 */
export function sortPrices(
  rows: (Partial<OfferPrice> & { sortOrder?: number })[],
): OfferPrice[] {
  return [...rows]
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
    .map(({ sortOrder: _drop, ...price }) => ({
      ...newOfferPrice(price.id ?? ""),
      ...price,
      // `label` is NULLABLE in the database and NOT nullable here, which is a
      // difference the type system cannot see: a null arrives typed as string
      // and the first `.trim()` throws. Every offer backfilled by 0048 has one.
      // Coerced at the single point of hydration rather than defended at each
      // of the six places that read it.
      label: price.label ?? "",
    }));
}

/** A blank price to start from — one-time, so nothing is claimed by default. */
export function newOfferPrice(id: string): OfferPrice {
  return {
    id,
    label: "",
    billingType: "one_time",
    interval: null,
    intervalCount: 1,
    trialDays: null,
    installments: null,
    priceCents: 0,
    firstPaymentCents: null,
    accessEndsWithTerm: false,
    accessMonths: null,
    compareAtCents: null,
    archived: false,
  };
}

/**
 * A price as the row its table holds, minus the owner's id.
 *
 * The first payment and the term are offer columns (0101). A product's table
 * does not have them, so for a product they are not sent at all: a key
 * PostgREST does not know fails the whole save. On an offer they are cleared
 * for anything that is not a recurring price, whatever the form still held.
 */
export function priceRow(p: OfferPrice, sortOrder: number, owner: "offer" | "product"): Record<string, unknown> {
  const recurring = p.billingType === "recurring";
  return {
    label: p.label.trim() || null,
    billing_type: p.billingType,
    interval: recurring ? p.interval : null,
    interval_count: Math.max(1, Math.round(p.intervalCount || 1)),
    trial_days: recurring ? p.trialDays : null,
    installments: recurring ? p.installments : null,
    price_cents: p.priceCents,
    compare_at_cents: p.compareAtCents,
    sort_order: sortOrder,
    archived: p.archived,
    ...(owner === "offer"
      ? {
          first_payment_cents: recurring ? (p.firstPaymentCents ?? null) : null,
          access_ends_with_term: recurring ? p.accessEndsWithTerm === true : false,
          // The mirror image: only a one-payment price has a dated end of
          // its own. A recurring one ends with its subscription.
          access_months: recurring ? null : (p.accessMonths ?? null),
        }
      : {}),
  };
}

/**
 * How often it bills, in words. "every 2 weeks", not "2 week".
 *
 * `intervalCount` is what makes fortnightly possible, and it is the reason
 * this cannot be `per ${interval}` the way `termsOf` gets away with.
 */
export function everyLabel(price: Pick<OfferPrice, "interval" | "intervalCount">): string {
  const unit = price.interval ?? "month";
  const n = Math.max(1, Math.round(price.intervalCount || 1));
  return n === 1 ? unit : `${n} ${unit}s`;
}

/**
 * What it costs, on its own terms. "$29/month", "$58/2 months", "$99".
 *
 * The headline figure, not the charge-today one: through a trial every option
 * is $0 today, and a choice between two $0s is not a choice anyone can make.
 */
export function priceLabel(price: OfferPrice, currency: string): string {
  const amount = money(price.priceCents, currency);
  if (price.billingType !== "recurring") return amount;
  // A plan is a count, not a term: "3 × $199" says what the buyer commits to.
  // With a first payment the count is what follows it: "$1,500 + 11 × $150".
  if (isPlan(price) && price.firstPaymentCents != null) {
    return `${money(price.firstPaymentCents, currency)} + ${price.installments! - 1} × ${amount}`;
  }
  if (isPlan(price)) return `${price.installments} × ${amount}`;
  return `${amount}/${everyLabel(price)}`;
}

/**
 * The small print: what happens today, and what happens after.
 *
 * Null for a one-time price, where the amount has already said everything.
 *
 * `couponTrialDays` is the trial an applied code grants, and it REPLACES the
 * price's own — `coupon.trialDays ?? price.trialDays`, the same expression the
 * subscription hands Stripe, so the sentence states the trial that will
 * actually run. Null (the default) means no code, or a code that says nothing
 * about a trial; zero is a real answer and means a code took the trial away.
 *
 * Without this the line was built from the price alone and could not see a
 * coupon, so a 30-day code on a 7-day price left the checkout promising seven
 * days while Stripe had been told thirty.
 */
export function priceTerms(
  price: OfferPrice,
  currency: string,
  couponTrialDays: number | null = null,
): string | null {
  // A one-payment price normally has nothing to add to its amount. One whose
  // access lasts a set number of months (0102) has exactly that to say.
  if (price.billingType !== "recurring") return accessLength(price.accessMonths);
  if (isPlan(price)) {
    return planSentence(
      { ...price, installments: price.installments! },
      money(price.priceCents, currency),
      couponTrialDays,
      price.firstPaymentCents != null ? money(price.firstPaymentCents, currency) : null,
    );
  }
  const then = `then ${money(price.priceCents, currency)} every ${everyLabel(price)}`;
  const trialDays = couponTrialDays ?? price.trialDays;
  if (trialDays && trialDays > 0) {
    return `${trialDays} days free, ${then}, cancel any time`;
  }
  return `${then}, cancel any time`;
}

/** "12 months of access." for a one-payment price with dated access; null when the buyer keeps it. */
export function accessLength(months: number | null | undefined): string | null {
  if (!months || months < 1) return null;
  return `${months} month${months === 1 ? "" : "s"} of access.`;
}

/** What the card is charged the moment this is bought. */
export function chargeNowCents(price: OfferPrice): number {
  if (price.billingType === "one_time") return price.priceCents;
  if (price.trialDays && price.trialDays > 0) return 0;
  // The same rule as immediateChargeCents (lib/offers.ts), which this mirrors.
  return price.firstPaymentCents ?? price.priceCents;
}

/**
 * The one line the admin reads to know what a row does.
 *
 * Built from the numbers rather than typed, for the same reason the "Save 35%"
 * badge is: a sentence somebody wrote once outlives the next price change and
 * starts lying.
 */
export function priceSummary(price: OfferPrice, currency: string): string {
  const head = price.label.trim() ? `${price.label.trim()} — ` : "";
  // With the total: the admin is the one person who needs to see that
  // 3 × $199 is $597, not $497 spread out.
  // A first payment or a fixed term has more to say than a count and a total:
  // the sentence the buyer reads is the summary.
  if (isPlan(price) && (price.firstPaymentCents != null || price.accessEndsWithTerm)) {
    return `${head}${priceTerms(price, currency)}`;
  }
  if (isPlan(price)) {
    const n = price.installments!;
    const { adverb, every } = cadenceWords(price);
    return `${head}${n} × ${money(price.priceCents, currency)} ${adverb ?? every} (${money(price.priceCents * n, currency)} total)`;
  }
  const terms = priceTerms(price, currency);
  if (!terms) return `${head}${priceLabel(price, currency)}, one-time`;
  if (price.billingType !== "recurring") return `${head}${priceLabel(price, currency)}, one payment. ${terms}`;
  return `${head}${priceLabel(price, currency)}, ${terms}`;
}

/**
 * Which prices a placement shows.
 *
 * An empty selection means the first live one — which is exactly how an
 * unconfigured bump behaves today, a single tickbox at the offer's only price.
 * Order follows the offer's own order, not the order they were ticked in, so a
 * checkout cannot present them in an order the editor never saw.
 */
/**
 * Every price that is on offer.
 *
 * The difference from `shownPrices` is who decided. A PLACEMENT — a bump, an
 * upsell — is opt-in per product: ticking nothing there means the headline
 * price alone, so adding a third price to an offer cannot light up a third
 * radio on somebody else's checkout without them asking.
 *
 * A page selling the offer is the opposite. You put the block there to sell the
 * thing, so it sells all of it — and the way to show fewer is to hide one on
 * the offer, where it is visible, rather than through a selection with no
 * screen behind it. That hidden selection is what made the builder show two
 * prices and the live page show one.
 */
export function livePrices(prices: OfferPrice[] | null | undefined): OfferPrice[] {
  // Tolerates absent, because not every caller has one. A product built by a
  // fixture, or read through a path that predates product_prices, has no list
  // at all — and `undefined.filter` on the checkout is a page that 500s instead
  // of selling something.
  return (prices ?? []).filter((p) => !p.archived);
}

/**
 * The ways to pay a PAGE block shows.
 *
 * Not `shownPrices`, and the difference matters. A placement offers one thing
 * with an alternative, so an empty list there means "the headline price" — one
 * option. A page is a menu, so an empty list here means the whole menu.
 *
 * Getting these two the wrong way round is not theoretical: it already shipped
 * once, as a builder showing two prices above a live page showing one.
 */
export function chosenPrices(prices: OfferPrice[], chosenIds: unknown): OfferPrice[] {
  const live = livePrices(prices);
  const ids = Array.isArray(chosenIds) ? chosenIds.filter((x): x is string => typeof x === "string") : [];
  if (ids.length === 0) return live;
  const picked = live.filter((p) => ids.includes(p.id));
  // Every ticked price archived or deleted since. The menu beats an empty
  // block on the page that takes the money.
  return picked.length > 0 ? picked : live;
}

export function shownPrices(prices: OfferPrice[], chosenIds: string[]): OfferPrice[] {
  const live = prices.filter((p) => !p.archived);
  if (live.length === 0) return [];
  const picked = live.filter((p) => chosenIds.includes(p.id));
  return picked.length > 0 ? picked : [live[0]];
}

/**
 * Which price a click actually buys.
 *
 * The whole point, and the invariant this inherits from `offerForChoice`: the
 * page shows the prices and the form sends an INDEX, never an id. The server
 * rebuilds the same list from the placement and looks the index up in it, so
 * the only thing a tampered request can do is pick something it was already
 * shown.
 *
 * `"none"` is a real answer rather than the absence of one — with more than one
 * option the control is a radio group, and a radio cannot be unticked by
 * clicking it again, so declining has to be something you can select.
 */
export type PriceChoice = "none" | number;

export function priceForChoice(shown: OfferPrice[], choice: PriceChoice): OfferPrice | null {
  if (choice === "none") return null;
  if (!Number.isInteger(choice) || choice < 0 || choice >= shown.length) return null;
  const price = shown[choice];
  return price && !price.archived ? price : null;
}

/**
 * Whether the buyer still owes an answer.
 *
 * Only when there is a choice to make. One option has nothing to answer — an
 * unticked box IS "none" — and holding the pay button over a question nobody
 * was asked is how a checkout loses a sale it had already won.
 */
export function needsAnswer(optionCount: number, choice: PriceChoice | null): boolean {
  return optionCount > 1 && choice === null;
}

/**
 * What a longer term saves against a shorter one, in its own words.
 *
 * Derived, never typed. Generalised from the old month-versus-year rule so it
 * can compare any two recurring prices of the same offer — but it still
 * refuses rather than inventing: a comparison needs both to recur, the longer
 * one to genuinely cost less per day, and the saving to round to at least one
 * per cent.
 */
export function savingAgainst(base: OfferPrice, other: OfferPrice): string | null {
  // A plan spreads the cost; it is not a discount, and a per-day comparison
  // would call it one, or a markup, depending on the arithmetic.
  if (isPlan(base) || isPlan(other)) return null;
  if (base.billingType !== "recurring" || other.billingType !== "recurring") return null;
  const a = perDay(base);
  const b = perDay(other);
  if (a === null || b === null || b >= a) return null;
  const pct = Math.round(((a - b) / a) * 100);
  return pct >= 1 ? `save ${pct}%` : null;
}

/**
 * Days per interval — and a month is 365/12, not 30.
 *
 * Thirty makes a year of months 360 days, so twelve monthlies come out cheaper
 * per day than they are and every yearly price overstates what it saves. The
 * old month-versus-year rule got this right by comparing 12 × monthly against
 * the year; this keeps that arithmetic while working for weeks and fortnights
 * too. A store cannot advertise a saving larger than the one it gives.
 */
const DAYS: Record<string, number> = { day: 1, week: 7, month: 365 / 12, year: 365 };

function perDay(price: OfferPrice): number | null {
  const unit = DAYS[price.interval ?? ""] ?? null;
  if (unit === null) return null;
  const days = unit * Math.max(1, Math.round(price.intervalCount || 1));
  return price.priceCents / days;
}
