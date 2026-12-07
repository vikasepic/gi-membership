import "server-only";
import { stripe } from "@/lib/stripe";
import { planOutcome } from "@/lib/payment-plans";

/**
 * The Stripe half of a payment plan.
 *
 * A plan is an ordinary subscription plus a schedule that ends it after N
 * invoices. The schedule is what makes "3 payments" mean three: iterations
 * count billing periods, where a cancel_at date is arithmetic a delayed
 * retry can land on the wrong side of.
 */

type SubLike = {
  id: string;
  trial_end: number | null;
  items: { data: { price: { id: string; recurring?: { interval: string; interval_count: number } | null } }[] };
};

/**
 * Wrap a just-created subscription in a schedule of exactly N invoices.
 *
 * The billing phase is a duration, not a count: this API version says
 * "three months of a monthly price", which Stripe bills as three invoices.
 * A trial gets its own phase ahead of it, or it would eat into those months
 * and "7 days free then 3 payments" would bill twice. Idempotent on the
 * subscription: the thank-you page and the webhook race to fulfil, and one
 * schedule is the right number.
 */
export async function scheduleInstalments(sub: SubLike, installments: number): Promise<string> {
  const s = stripe();
  const schedule = await s.subscriptionSchedules.create(
    { from_subscription: sub.id },
    { idempotencyKey: `plan_${sub.id}` },
  );
  const price = sub.items.data[0].price;
  const items = [{ price: price.id, quantity: 1 }];
  const recurring = price.recurring ?? { interval: "month", interval_count: 1 };
  const billing = {
    items,
    duration: {
      interval: recurring.interval as "day" | "week" | "month" | "year",
      interval_count: (recurring.interval_count || 1) * installments,
    },
  };
  // The first phase has to be anchored where the subscription already
  // started; the schedule Stripe built from it knows when that was.
  const start_date = schedule.phases[0]?.start_date;
  const phases = sub.trial_end
    ? [{ items, trial: true, start_date, end_date: sub.trial_end }, billing]
    : [{ ...billing, start_date }];
  await s.subscriptionSchedules.update(schedule.id, { end_behavior: "cancel", phases });
  return schedule.id;
}

/**
 * A subscription Stripe has ended: was it a plan with every instalment paid?
 *
 * Stripe ends a plan after its last instalment and calls that "canceled",
 * the same word and the same event as somebody leaving. The invoices know
 * which: only a paid one with money on it is an instalment, so a trial's $0
 * opener is not. Asked by the webhook and by the repair job, so neither can
 * take away what somebody finished paying for.
 */
export async function endedPlanIsPaidOff(sub: { id: string; metadata?: Record<string, string> | null }): Promise<boolean> {
  const installments = Number(sub.metadata?.installments ?? 0);
  if (installments < 2) return false;
  const invoices = await stripe().invoices.list({ subscription: sub.id, status: "paid", limit: 100 });
  const paid = invoices.data.filter((i) => (i.amount_paid ?? 0) > 0).length;
  return planOutcome(installments, paid) === "paid_off";
}

/** The schedule managing a subscription, or null. */
async function scheduleOf(subscriptionId: string): Promise<string | null> {
  const sub = await stripe().subscriptions.retrieve(subscriptionId);
  const sched = (sub as { schedule?: string | { id: string } | null }).schedule;
  return typeof sched === "string" ? sched : (sched?.id ?? null);
}

/**
 * End it now. Stripe refuses to cancel a subscription a schedule manages,
 * so the schedule is what gets cancelled, and the subscription goes with it.
 */
export async function endSubscription(subscriptionId: string): Promise<void> {
  const sched = await scheduleOf(subscriptionId);
  if (sched) await stripe().subscriptionSchedules.cancel(sched);
  else await stripe().subscriptions.cancel(subscriptionId);
}

/**
 * Hand the subscription back to itself so cancel_at_period_end can be set.
 * Releasing keeps the subscription running; it only stops the schedule
 * driving it, so the member's own cancel behaves as it does for any
 * subscription: they keep what they paid for until the period ends.
 */
export async function releaseSchedule(subscriptionId: string): Promise<void> {
  const sched = await scheduleOf(subscriptionId);
  if (sched) await stripe().subscriptionSchedules.release(sched);
}
