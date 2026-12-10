import "server-only";
import { createServiceClient } from "@/lib/supabase/server";
import { pushOwnershipStateToApps } from "@/lib/app-sync";
import { tagLifecycle } from "@/lib/ac-tags";
import { syncCircleAccessFor } from "@/lib/circle-sync";
import { addMonths } from "@/lib/dates";

/**
 * One payment, access for a set number of months.
 *
 * Founders 2027 paid in full is $3,000 once for 12 months. Nothing in Stripe
 * ends a one-time payment, so the store keeps the date itself: written on the
 * access row at purchase, and acted on here. A refund ends access sooner
 * through the path that already exists.
 *
 * Spec: docs/superpowers/specs/2026-12-09-dated-access-design.md
 */

/** The day access ends for an offer as it is being sold, or null when the buyer keeps it. */
export function accessEndsAtFor(
  offer: { billingType: string; accessMonths?: number | null },
  from: Date = new Date(),
): string | null {
  if (offer.billingType !== "one_time" || !offer.accessMonths || offer.accessMonths < 1) return null;
  return addMonths(from, offer.accessMonths).toISOString();
}

/**
 * End every access whose day has come.
 *
 * The same ending a fixed term gets (markTermEnded): the row is cancelled, the
 * connected apps are told, the offer's term-ended tag goes on and its buyer
 * tag comes off. Nobody cancelled, so the Cancelled tag is not applied. Safe
 * to run twice: a row already cancelled is not picked up again.
 */
export async function endDatedAccess(now: Date = new Date()): Promise<{ ended: number }> {
  const db = createServiceClient();
  const { data: due, error } = await db
    .from("ownership")
    .select("id, user_id, offer_id")
    .lte("access_ends_at", now.toISOString())
    .neq("status", "canceled")
    .order("access_ends_at")
    .limit(500);
  if (error) throw new Error(`endDatedAccess: ${error.message}`);
  const rows = due ?? [];
  if (rows.length === 0) return { ended: 0 };

  // The write asks the same question as the read, and works only from what it
  // changed: a row bought again (a fresh date) or refunded between the two is
  // not this sweep's to end, and is neither pushed nor tagged.
  const { data: ended, error: writeErr } = await db
    .from("ownership")
    .update({ status: "canceled" })
    .in("id", rows.map((r) => r.id as string))
    .lte("access_ends_at", now.toISOString())
    .neq("status", "canceled")
    .select("id");
  if (writeErr) throw new Error(`endDatedAccess: ${writeErr.message}`);
  const done = new Set((ended ?? []).map((r) => r.id as string));
  if (done.size === 0) return { ended: 0 };
  await pushOwnershipStateToApps([...done]);

  for (const row of rows) {
    if (!done.has(row.id as string)) continue;
    if (!row.offer_id) continue;
    try {
      await tagLifecycle({ userId: row.user_id as string, offerIds: [row.offer_id as string], status: "term_ended" });
    } catch (e) {
      console.error("[endDatedAccess] tags failed:", e);
    }
  }
  // Twelve months are up: the community the purchase opened closes with it.
  await syncCircleAccessFor(rows.filter((r) => done.has(r.id as string)).map((r) => r.user_id as string));
  return { ended: done.size };
}
