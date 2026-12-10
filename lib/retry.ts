import "server-only";
import { createServiceClient } from "@/lib/supabase/server";
import { tagContact } from "@/lib/activecampaign";
import { notifyAppEntitlement, getAppById } from "@/lib/apps";
import { tellApp, SETTLED } from "@/lib/email-change";
import { postToTracker, type TrackerBody } from "@/lib/affiliate-tracker";
import { sendCrmEvent, type CrmEvent } from "@/lib/crm";
import { fulfilBump } from "@/lib/checkout";
import { trackPurchase, type PurchaseEvent } from "@/lib/tracking";
import { messageOf, nextAttemptAt, MAX_ATTEMPTS, type JobKind } from "@/lib/errors";
import { syncCircleAccess } from "@/lib/circle-sync";

// Replaying failed side effects.
//
// A typed job kind plus a JSON payload, rather than a general-purpose queue: the
// set of things worth retrying here is small and known, and a dispatcher that
// only understands three shapes cannot be handed a payload it will misread.
//
// Every job must be safe to run twice. Tagging a contact that is already tagged
// is a no-op in ActiveCampaign, entitlement pushes are declarative state rather
// than increments, and CRM events carry their own ids — so a job that actually
// succeeded but failed to record that is harmless when it runs again.

type Runner = (payload: Record<string, unknown>) => Promise<void>;

export const RUNNERS: Record<JobKind, Runner> = {
  ac_tag: async (p) => {
    const { ok } = await tagContact({
      email: String(p.email),
      fullName: (p.fullName as string) ?? null,
      tagIds: (p.tagIds as string[]) ?? [],
      removeTagIds: (p.removeTagIds as string[]) ?? [],
    });
    // tagContact reports failure by return value rather than by throwing — it
    // is built never to throw, because it runs after a card is charged. Without
    // this the sweep would mark a still-broken job resolved and the retry queue
    // would quietly empty itself of work it never did.
    if (!ok) throw new Error("ActiveCampaign still failing");
  },
  app_entitlement: async (p) => {
    const res = await notifyAppEntitlement({
      appId: String(p.appId),
      email: String(p.email),
      entitlementKey: (p.entitlementKey as string) ?? null,
      // Replayed from the payload the failed attempt was queued with, so a
      // retry grants exactly what the original push was going to — not what
      // the offer happens to say by the time the app comes back up.
      channels: Array.isArray(p.channels) ? (p.channels as string[]) : null,
      status: p.status as "active" | "trialing" | "canceled" | "past_due",
      stripeCustomerId: (p.stripeCustomerId as string) ?? null,
      stripeSubscriptionId: (p.stripeSubscriptionId as string) ?? null,
      fullName: (p.fullName as string) ?? null,
      // Replayed, never re-taken. Re-stamping here is what let a stale retry
      // land looking newer than the message that superseded it.
      occurredAt: typeof p.occurredAt === "number" ? p.occurredAt : undefined,
    },
    // This IS the retry. Queueing from here would add a job per sweep.
    { queueOnFailure: false });
    // notifyAppEntitlement reports failure by return value rather than by
    // throwing, so without this the sweep would mark a still-broken push done.
    if (!res.ok) throw new Error(res.error ?? `app returned ${res.status}`);
  },
  // An app that did not take an admin's email change. Safe twice: the app
  // answers already_changed once it has it.
  //
  // Always toward the member's email NOW, not the one queued: a later change
  // or a revert supersedes it, and replaying the queued address would move the
  // app somewhere Grow no longer is.
  app_email_change: async (p) => {
    const app = await getAppById(String(p.appId));
    if (!app || !app.active) return;
    const { data: user } = await createServiceClient().from("users").select("email").eq("id", String(p.userId)).maybeSingle();
    const current = (user?.email as string | undefined)?.toLowerCase();
    if (!current || current === String(p.oldEmail)) return;
    const answer = await tellApp(app, String(p.oldEmail), current, false);
    if (!SETTLED.has(answer)) throw new Error(`${app.name} answered ${answer}`);
  },
  // A member's Circle groups, worked out again from what they own NOW: the
  // payload is only whose. Throws on failure rather than queueing a second job.
  circle_sync: async (p) => {
    await syncCircleAccess(String(p.userId), { queueOnFailure: false });
  },
  // One sale or refund for the affiliate tracker, replayed as queued. Its
  // event_id makes a replay of one that did land a `duplicate`, not a second
  // commission. postToTracker throws only on a network error or a 5xx.
  affiliate_event: async (p) => {
    await postToTracker(p as unknown as TrackerBody);
  },
  bump_charge: async (p) => {
    // The same steps the purchase runs, not a second copy of them — charge,
    // grant, record — so a replay cannot grant access it did not charge for.
    // Throws on failure, which is how the sweep records the attempt and backs
    // off; the charge is idempotent on order+offer, so the run that eventually
    // succeeds cannot bill twice for the ones before it.
    await fulfilBump({
      orderId: String(p.orderId),
      storeId: String(p.storeId),
      userId: String(p.userId),
      email: String(p.email),
      stripeCustomerId: String(p.stripeCustomerId),
      offerId: String(p.offerId),
      paymentMethodId: String(p.paymentMethodId),
      // Replayed as it was queued: a bump whose money was already taken with
      // the order must not be charged by the retry that grants it.
      prepaid: p.prepaid === true,
      paidByIntentId: (p.paidByIntentId as string) ?? null,
      // Replayed as queued, not re-derived — the offer's headline may not be
      // what this bump was placed at, and the figure queued here is what the
      // ledger already booked.
      amountCents: typeof p.amountCents === "number" ? p.amountCents : undefined,
    });
  },
  crm_event: async (p) => {
    // This IS the retry: no second job, and a failure throws so the sweep
    // records the attempt and backs off. It used to always "succeed".
    if (!(await sendCrmEvent(p as unknown as CrmEvent, { queueOnFailure: false }))) {
      throw new Error("CRM still failing");
    }
  },
  // A conversion whose one send timed out. Safe twice: Meta deduplicates on
  // the event id, which is derived from the order, so a replay landing beside
  // a copy the browser already sent is one sale either way.
  tracking_event: async (p) => {
    const only = (p.only as ("meta" | "ga4")[] | null) ?? undefined;
    await trackPurchase(p.event as unknown as PurchaseEvent, { ...(only ? { only } : {}), rethrow: true });
  },
};

export type SweepResult = { attempted: number; succeeded: number; failed: number; exhausted: number };

/**
 * Run every job that is due. Called by the cron route.
 *
 * Claims each row before running it, so two overlapping sweeps cannot both
 * perform the same job — the cron firing while a slow sweep is still going is
 * a matter of when, not if.
 */
export async function runDueJobs(limit = 50): Promise<SweepResult> {
  const db = createServiceClient();
  const result: SweepResult = { attempted: 0, succeeded: 0, failed: 0, exhausted: 0 };

  const { data: due } = await db
    .from("error_events")
    .select("id, job_kind, job_payload, attempts")
    .is("resolved_at", null)
    .not("job_kind", "is", null)
    .lte("next_attempt_at", new Date().toISOString())
    .order("next_attempt_at", { ascending: true })
    .limit(limit);

  for (const row of due ?? []) {
    const attempts = (row.attempts as number) ?? 0;
    // Claim: push next_attempt_at out before running, and only if it is still
    // where we found it. A concurrent sweep that already claimed this row
    // updates zero rows here and skips it.
    const { data: claimed } = await db
      .from("error_events")
      .update({ attempts: attempts + 1, next_attempt_at: nextAttemptAt(attempts + 1) })
      .eq("id", row.id)
      .eq("attempts", attempts)
      .select("id");
    if (!claimed || claimed.length === 0) continue;

    result.attempted++;
    const runner = RUNNERS[row.job_kind as JobKind];
    if (!runner) {
      // An unknown kind is a bug, not a transient failure — retrying it forever
      // would bury the queue under something that can never succeed.
      await db
        .from("error_events")
        .update({ resolved_at: new Date().toISOString() })
        .eq("id", row.id);
      result.exhausted++;
      continue;
    }

    try {
      await runner((row.job_payload as Record<string, unknown>) ?? {});
      await db
        .from("error_events")
        .update({ resolved_at: new Date().toISOString() })
        .eq("id", row.id);
      result.succeeded++;
    } catch (e) {
      const spent = attempts + 1 >= MAX_ATTEMPTS;
      await db
        .from("error_events")
        .update({
          message: messageOf(e).slice(0, 2000),
          // Out of attempts: stop retrying but leave it UNRESOLVED, so it stays
          // in the admin list as something a human still has to deal with.
          next_attempt_at: spent ? null : nextAttemptAt(attempts + 1),
        })
        .eq("id", row.id);
      if (spent) result.exhausted++;
      else result.failed++;
    }
  }

  return result;
}
