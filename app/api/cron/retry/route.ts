import { NextResponse } from "next/server";
import { endDatedAccess } from "@/lib/dated-access";
import { runDueJobs } from "@/lib/retry";
import { reconcileCircle } from "@/lib/circle-sync";
import { flushDueLeads } from "@/lib/leads";
import { repairSubscriptionDrift } from "@/lib/subscription-reconcile";
import { sweepPostPurchaseEmails } from "@/lib/post-purchase-send";
import { requeueMissedSequences, sendDueSequenceEmails } from "@/lib/post-purchase-sequences";

export const dynamic = "force-dynamic";

// Retry sweep. Called by cron; not something a visitor should be able to
// trigger, so it needs the shared secret.
//
// Bearer rather than a query string: a secret in a URL ends up in access logs,
// proxy logs and browser history, which is the whole reason not to put one there.
export async function POST(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "cron not configured" }, { status: 503 });
  }
  const auth = request.headers.get("authorization") ?? "";
  if (auth !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  try {
    // Leads first: a lead that fails to forward becomes a retry job, and
    // running the retries afterwards gives it its first attempt immediately
    // rather than five minutes later.
    const leads = await flushDueLeads();
    const jobs = await runDueJobs();
    // Our records against Stripe's. Someone being billed with no access does
    // not report it — they churn — so this cannot wait for an admin to open
    // the errors page and notice.
    const drift = await repairSubscriptionDrift();
    // One-payment prices whose access lasts a set number of months (0102):
    // end what is due today. Here rather than on a job of its own because
    // this sweep is already scheduled, and the first of these falls due a
    // year after it was sold: long enough for a new schedule to be forgotten.
    // In its own try: the welcome emails and sequences below go out on this
    // same sweep, and a fault here must not hold them back. It is tried again
    // in five minutes either way.
    let dated = { ended: 0 };
    try {
      dated = await endDatedAccess();
    } catch (e) {
      console.error("[retry] ending dated access failed:", e);
    }
    // Circle, brought into step with whatever changed above or since the
    // last run: access that just ended, a sync lost to a restart, the holders
    // of a product whose groups were edited. After the dated sweep on
    // purpose. In its own try for the same reason as that one.
    let circle = { due: 0, synced: 0, failed: 0 };
    try {
      circle = await reconcileCircle();
    } catch (e) {
      console.error("[retry] Circle sweep failed:", e);
    }
    // The buyers who closed the tab on the upsell and never reached the
    // thank-you page. They have paid, they own what they bought, and nothing
    // has told them so — without this they simply never get the email.
    const welcome = await sweepPostPurchaseEmails();
    // Post-purchase sequences: first any the checkout-over step missed, then
    // each due email, stop rules checked first.
    const requeued = await requeueMissedSequences();
    const sequences = await sendDueSequenceEmails();
    return NextResponse.json({
      ok: true,
      leads,
      jobs,
      driftRepaired: drift.repaired.length,
      driftSkipped: drift.skipped.length,
      datedAccessEnded: dated.ended,
      circleDue: circle.due,
      circleSynced: circle.synced,
      circleFailed: circle.failed,
      welcomeSent: welcome.sent,
      sequenceRequeued: requeued,
      sequenceSent: sequences.sent,
      sequenceSkipped: sequences.skipped,
      sequenceFailed: sequences.failed,
    });
  } catch (e) {
    // The sweep itself failing must be visible to whatever called it, but it
    // must not take the route down — cron will come back in five minutes.
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : "sweep failed" },
      { status: 500 },
    );
  }
}
