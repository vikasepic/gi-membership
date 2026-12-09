import type { BillingType, Interval } from "@/lib/types";
import { isPlan, planSentence } from "@/lib/payment-plans";
import { money } from "@/lib/money";
import { accessLength } from "@/lib/offer-prices";

/**
 * The line under a membership price that says the charge out loud.
 *
 * It assumed every offer on the storefront was a subscription, because every
 * one was: "Billed every month. Cancel any time." An app sold once at a fixed
 * price has no interval, and the line came out as "Billed every null." — on
 * the card that sells it. One-time is its own sentence now.
 */
export function membershipTerms(
  offer: {
    billingType: BillingType;
    interval: Interval | null;
    intervalCount?: number | null;
    trialDays: number | null;
    installments?: number | null;
    /** With `currency`, a first payment larger than the rest (0101). */
    firstPaymentCents?: number | null;
    accessEndsWithTerm?: boolean | null;
    /** A one-payment price whose access lasts this many months (0102). */
    accessMonths?: number | null;
    currency?: string;
  },
  price: string,
): { suffix: string | null; terms: string } {
  // A plan: the count where the interval would go, and the whole arrangement
  // as the terms. "3 monthly payments" is the sentence; "/month" would lie.
  if (isPlan(offer)) {
    const first = offer.firstPaymentCents != null ? money(offer.firstPaymentCents, offer.currency ?? "usd") : null;
    return {
      // "$150 × 12" beside a $1,500 first payment would be a wrong sum, so a
      // first payment drops the suffix and lets the sentence carry it.
      suffix: first ? null : ` × ${offer.installments}`,
      terms: planSentence(
        {
          installments: offer.installments!,
          interval: offer.interval,
          intervalCount: offer.intervalCount ?? 1,
          trialDays: offer.trialDays,
          accessEndsWithTerm: offer.accessEndsWithTerm,
        },
        price,
        null,
        first,
      ),
    };
  }
  if (offer.billingType === "one_time" || !offer.interval) {
    // Dated access is not theirs to keep, and this line must never say so.
    const length = accessLength(offer.accessMonths);
    return { suffix: null, terms: length ? `One payment. ${length}` : "One-time payment. Yours to keep." };
  }
  const trial = offer.trialDays ?? 0;
  return {
    suffix: `/${offer.interval}`,
    terms:
      trial > 0
        ? `Free for ${trial} days, then ${price} each ${offer.interval}. Cancel any time before then and you pay nothing.`
        : `Billed every ${offer.interval}. Cancel any time.`,
  };
}
