/**
 * A payment plan: a recurring price that charges a fixed number of times and
 * then stops, the buyer keeping what they bought.
 *
 * Pure. The Stripe half lives in lib/payment-plans-stripe.ts, the webhook
 * half in lib/subscription-sync.ts; this is the part both can be tested
 * against without either.
 */

export function isPlan(p: { billingType: string; installments?: number | null }): boolean {
  return p.billingType === "recurring" && typeof p.installments === "number" && p.installments >= 2;
}

/**
 * A plan that takes access away when it ends: a fixed term. Founders 2027 is
 * twelve payments and twelve months of access. A plan without the flag is the
 * older kind, where the last payment makes it the buyer's to keep.
 */
export function endsWithTerm(p: {
  billingType: string;
  installments?: number | null;
  accessEndsWithTerm?: boolean | null;
}): boolean {
  return isPlan(p) && p.accessEndsWithTerm === true;
}

/** "monthly" and "every month", or null and "every 2 months" when there is no one word for it. */
export function cadenceWords(p: { interval: string | null; intervalCount: number }): {
  adverb: string | null;
  every: string;
} {
  const unit = p.interval ?? "month";
  const n = Math.max(1, Math.round(p.intervalCount || 1));
  const adverbs: Record<string, string> = { day: "daily", week: "weekly", month: "monthly", year: "yearly" };
  if (n === 1 && adverbs[unit]) return { adverb: adverbs[unit], every: `every ${unit}` };
  return { adverb: null, every: `every ${n} ${unit}s` };
}

/**
 * The whole arrangement in one line. `couponTrialDays` replaces the price's
 * own trial the way priceTerms does: null means no code, zero means a code
 * took the trial away.
 */
export function planSentence(
  p: {
    installments: number;
    interval: string | null;
    intervalCount: number;
    trialDays: number | null;
    accessEndsWithTerm?: boolean | null;
  },
  amount: string,
  couponTrialDays: number | null = null,
  /** The first payment, formatted, when it differs from the rest: "$1,500". */
  first: string | null = null,
): string {
  const { adverb, every } = cadenceWords(p);
  // With a first payment said on its own, the count is what follows it.
  const n = first ? p.installments - 1 : p.installments;
  const payments = n === 1 ? "payment" : "payments";
  const counted = adverb ? `${n} ${adverb} ${payments} of ${amount}` : `${n} ${payments} of ${amount} ${every}`;
  const opening = first ? `${first} today, then ${counted}` : counted;
  // How it ends is the difference between the two kinds. A fixed term says
  // how long access lasts; anything else is the buyer's to keep.
  let body = `${opening}, then it's yours`;
  if (p.accessEndsWithTerm) {
    const { count, unit } = termLength(p);
    body = `${opening}. ${count} ${unit}${count === 1 ? "" : "s"} of access.`;
  }
  const trial = couponTrialDays ?? p.trialDays;
  return trial && trial > 0 ? `${trial} days free, then ${body}` : body;
}

/**
 * How long a term lasts: the number of payments times how often they come.
 * A length, never a date: the day access ends is Stripe's to say.
 */
export function termLength(p: {
  installments: number;
  interval: string | null;
  intervalCount?: number | null;
}): { count: number; unit: string } {
  const every = Math.max(1, Math.round(p.intervalCount || 1));
  return { count: p.installments * every, unit: p.interval ?? "month" };
}

const LIVE = new Set(["active", "trialing", "past_due"]);

/**
 * A plan running its course, as opposed to somebody leaving.
 *
 * Stripe has no "after N payments". The schedule ends the subscription on a
 * date, which arrives on the subscription as a dated `cancel_at`, with
 * `canceled_at` stamped the moment the schedule set it. Read plainly, every
 * plan is "cancelling" from the day it is sold and was "cancelled" that same
 * day, which is what the member page, the Subscriptions page and the buyer's
 * own account page all said about the first plan sold (7 Dec 2026).
 *
 * A person stopping a plan early does not look like this: lib/members.ts
 * releases the schedule and sets `cancel_at_period_end`. Once the
 * subscription has ended the dates say nothing either way; `planPaidOff`
 * counts the payments instead.
 *
 * ponytail: an end date somebody typed into the Stripe dashboard by hand, with
 * the flag left off, reads as the plan's own. `planOutcome` still counts the
 * invoices when it ends, so access is never decided by this.
 */
export function planRunsItsCourse(s: {
  installments: number | null | undefined;
  status: string;
  cancelAt: unknown;
  cancelAtPeriodEnd: boolean;
}): boolean {
  return s.installments != null && LIVE.has(s.status) && !!s.cancelAt && !s.cancelAtPeriodEnd;
}

/** Every instalment is in: the buyer owns it, whatever Stripe now calls the subscription. */
export function planPaidOff(s: { installments: number | null | undefined; paidInvoices: number }): boolean {
  return s.installments != null && s.paidInvoices >= s.installments;
}

/**
 * What a subscription Stripe has ended was, of the three things it can be.
 *
 * Stripe sends one event for all of them. `paidOff` is the count of paid
 * invoices against the instalments (endedPlanIsPaidOff); the metadata says
 * which kind of plan it was. A fixed term with every payment in has run its
 * course: access ends and nobody cancelled. A plan without the mark is the
 * buyer's to keep. Anything short of every payment is a cancellation.
 */
export function endedAs(
  paidOff: boolean,
  metadata: Record<string, string> | null | undefined,
): "paid_off" | "term_ended" | "canceled" {
  if (!paidOff) return "canceled";
  return metadata?.term === "ends" ? "term_ended" : "paid_off";
}

/**
 * What a subscription ending means for a plan.
 *
 * Counted, not trusted: a schedule Stripe ended early after failed retries
 * emits the same deleted event as one that ran its course.
 */
export function planOutcome(installments: number, paidInvoices: number): "paid_off" | "canceled" {
  return paidInvoices >= installments ? "paid_off" : "canceled";
}
