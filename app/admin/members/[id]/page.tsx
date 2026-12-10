import { CircleTools } from "@/components/admin/circle-tools";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireViewer, adminEmails } from "@/lib/admin-guard";
import { listProductOptions, listOfferOptions } from "@/lib/admin";
import { accessForMember } from "@/lib/members";
import { datedAccessNote } from "@/lib/dated-access-words";
import { activityFor } from "@/lib/member-activity";
import { shortDateTime } from "@/lib/dates";
import { loadMoneyData } from "@/lib/money-data";
import { coursesForUser } from "@/lib/courses";
import { progressForCourses, lastLessonFor, lastSignInForAll } from "@/lib/learning";
import { afterThat, deriveMembers } from "@/lib/member-money";
import { deriveLedger } from "@/lib/ledger";
import { money } from "@/lib/money";
import { cancelSubscriptionAction, extendTrialAction, revokeAccessAction, toggleAdminAction, toggleRecentBuyersHiddenAction, toggleViewerAction, viewAsMemberAction } from "@/app/admin/members/actions";
import { createServiceClient } from "@/lib/supabase/server";
import { DeleteMember } from "@/components/admin/delete-member";
import { ChangeEmail } from "@/components/admin/change-email";
import { GrantMore } from "@/components/admin/grant-more";
import { LearningPanel } from "@/components/admin/learning-panel";
import { RefundButton } from "@/components/admin/refund-button";
import { Tile, Pill, journeyTone, kindTone, KIND_LABEL, fmtDate, relative, Soon } from "@/components/admin/money-ui";

/**
 * One person: what they have paid, what recurs, what happens next, every
 * money movement in order, each subscription with its dates, and the levers.
 */
export default async function MemberPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [{ user: me, role }, data, access, products, offers, courses, signIns, clicks] = await Promise.all([
    requireViewer(),
    loadMoneyData(),
    accessForMember(id),
    listProductOptions(),
    listOfferOptions(),
    coursesForUser(id),
    lastSignInForAll(),
    activityFor(id),
  ]);
  const [progress, lastLesson] = await Promise.all([
    progressForCourses(id, courses),
    lastLessonFor(id, courses),
  ]);
  // A read-only person sees everything about the member and none of the levers.
  const canEdit = role === "admin";
  const m = deriveMembers(data).find((x) => x.id === id);
  const { data: rb } = await createServiceClient()
    .from("users")
    .select("hide_from_recent_buyers")
    .eq("id", id)
    .maybeSingle();
  const hiddenFromBuyers = Boolean(rb?.hide_from_recent_buyers);
  // What this store holds for the person in Circle: the member they are tied
  // to and the groups the store itself added. Read-only.
  const [{ data: circleMember }, { data: circleGrants }] = await Promise.all([
    createServiceClient().from("circle_members").select("community_member_id").eq("user_id", id).maybeSingle(),
    createServiceClient().from("circle_grants").select("access_group_id, ours").eq("user_id", id).order("access_group_id"),
  ]);
  if (!m) notFound();
  const rows = deriveLedger(data).filter((r) => r.userId === id);
  const envAdmins = adminEmails();
  const isOwner = envAdmins.includes(m.email.toLowerCase());
  // Read-only access to the report pages. Means nothing on an admin, who sees everything.
  const isViewer = !m.isAdmin && !isOwner && Boolean(data.users.find((u) => u.id === id)?.isViewer);
  const customer = data.subscriptions.find((s) => s.userId === id && s.stripeCustomerId)?.stripeCustomerId ?? null;
  const grants = [
    ...products.map((p) => ({ value: `product:${p.id}`, label: `Product — ${p.title}` })),
    ...offers.map((o) => ({ value: `offer:${o.id}`, label: `Offer — ${o.name}` })),
  ];
  const held = access.filter((a) => a.status !== "canceled").map((a) => a.grantValue).filter((v): v is string => v !== null);
  const per = (s: (typeof m.subs)[number]) => `${money(s.amountCents, s.currency)} ${s.interval ? `every ${s.intervalCount && s.intervalCount > 1 ? `${s.intervalCount} ${s.interval}s` : s.interval}` : ""}`;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <Link href="/admin/members" className="text-xs text-muted hover:text-fg">← Members</Link>
        <h1 className="text-2xl">{m.name || m.email}</h1>
        <p className="text-sm text-muted">
          {m.email} · joined {fmtDate(m.joinedAt)} · came from {m.source}
          {" · "}<Pill tone={journeyTone(m.journey)}>{m.journey}</Pill>
          {m.converted && <> <Pill tone="good">converted</Pill></>}
          {canEdit && m.coupons.map((c) => <span key={c}> <Pill tone="quiet">coupon {c}</Pill></span>)}
          {(m.isAdmin || isOwner) && <> <Pill tone="quiet">{isOwner ? "owner" : "admin"}</Pill></>}
          {isViewer && <> <Pill tone="quiet">read-only access</Pill></>}
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(18rem,1fr)]">
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap gap-2.5">
            <Tile label="Total paid" value={money(m.totalPaidCents - m.refundedCents, m.currency)} hint={`${m.payments} payment${m.payments === 1 ? "" : "s"}${m.refundedCents ? `, ${money(m.refundedCents, m.currency)} refunded` : ""}`} />
            <Tile label="A month" value={money(m.mrrCents, m.currency)} hint={m.mrrCents ? "recurring right now" : "nothing recurring"} />
            <Tile label="Next event" value={m.nextEvent ? `${m.nextEvent.what} ${relative(m.nextEvent.at, data.now)}` : "—"} hint={m.nextEvent ? `${fmtDate(m.nextEvent.at)} · ${m.nextEvent.name}${m.nextEvent.amountCents != null ? ` · ${money(m.nextEvent.amountCents, m.nextEvent.currency)}` : ""}` : "nothing scheduled"} />
          </div>

          <section className="rounded-2xl border border-border bg-surface">
            <h2 className="border-b border-border px-4 py-3 text-sm font-medium">Money timeline</h2>
            {rows.length === 0 ? (
              <p className="px-4 py-6 text-sm text-muted">Nothing yet.</p>
            ) : (
              <ul>
                {rows.map((r) => (
                  <li key={r.id} className="grid grid-cols-[7rem_1fr_auto] items-baseline gap-3 border-t border-border px-4 py-3 text-sm first:border-t-0">
                    <span className="whitespace-nowrap text-muted">{fmtDate(r.at)}</span>
                    <span>
                      <Pill tone={kindTone(r.kind)}>{KIND_LABEL[r.kind]}</Pill> {r.what}
                      {r.trial && (
                        <span className="text-muted"> · {money(r.trial.thenCents, r.currency)} a {r.trial.interval ?? "month"} after · {r.trial.outcome === "on trial" && r.trial.endsAt ? <>ends <Soon iso={r.trial.endsAt} now={data.now} /></> : r.trial.outcome}{r.trial.outcome !== "on trial" && r.trial.outcomeAt ? ` ${fmtDate(r.trial.outcomeAt)}` : ""}</span>
                      )}
                      {!r.livemode && <> <Pill tone="quiet">test mode</Pill></>}
                      {canEdit && r.couponCode && <> <Pill tone="quiet">coupon {r.couponCode}</Pill></>}
                      {canEdit && r.kind === "purchase" && r.orderId && !r.refunded && r.amountCents > 0 && (
                        <span className="ml-2 inline-block"><RefundButton orderId={r.orderId} email={r.email} amount={money(r.amountCents, r.currency)} /></span>
                      )}
                    </span>
                    <span className={`whitespace-nowrap text-right font-display tabular-nums ${r.amountCents < 0 ? "text-primary" : r.amountCents === 0 ? "text-muted" : ""}`}>
                      {r.amountCents === 0 ? "$0" : money(r.amountCents, r.currency)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <div className="flex flex-col gap-4">
          <section className="rounded-2xl border border-border bg-surface p-4">
            <h2 className="text-sm font-medium">Subscriptions</h2>
            {m.subs.length === 0 ? (
              <p className="mt-2 text-sm text-muted">None.</p>
            ) : (
              m.subs.map((s) => (
                <div key={s.stripeSubscriptionId} className="mt-3 rounded-xl border border-border p-3 text-sm">
                  <div className="flex items-center justify-between gap-2 font-medium">
                    <span>{s.name}</span>
                    <Pill tone={s.state === "paying" || s.state === "paid off" ? "good" : s.state === "on trial" ? "warn" : s.state === "past due" || s.state === "cancelling" || s.state === "cancelled" || s.state === "trial cancelled" ? "bad" : "quiet"}>{s.state}</Pill>
                  </div>
                  <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                    <dt className="text-muted">Price</dt><dd>{per(s)}{s.installments ? ` × ${s.installments}` : ""}</dd>
                    <dt className="text-muted">Started</dt><dd>{fmtDate(s.startedAt)}</dd>
                    {s.trialEnd && <><dt className="text-muted">Trial {new Date(s.trialEnd) > data.now ? "ends" : "ended"}</dt><dd>{fmtDate(s.trialEnd)}{s.state === "on trial" && s.nextChargeCents != null ? `, then ${money(s.nextChargeCents, s.currency)}` : ""}</dd></>}
                    {s.nextChargeAt && s.state !== "on trial" && <><dt className="text-muted">{s.installments ? "Next payment" : "Next charge"}</dt><dd>{fmtDate(s.nextChargeAt)}{s.nextChargeCents != null ? `, ${money(s.nextChargeCents, s.currency)}` : ""}</dd></>}
                    {s.nextChargeNote && <><dt className="text-muted">Discount</dt><dd>{s.nextChargeNote}</dd></>}
                    {s.state === "free access" && <><dt className="text-muted">Charged</dt><dd>$0, fully discounted</dd></>}
                    {s.cancelsAt && <><dt className="text-muted">Cancels</dt><dd>{fmtDate(s.cancelsAt)}</dd></>}
                    {s.canceledAt && <><dt className="text-muted">Cancelled</dt><dd>{fmtDate(s.canceledAt)}</dd></>}
                    <dt className="text-muted">Paid so far</dt><dd>{s.installments ? `${s.paidInvoices} of ${s.installments} payments` : `${s.paidInvoices} payment${s.paidInvoices === 1 ? "" : "s"}`}, {money(s.paidTotalCents, s.currency)}</dd>
                    {/* A plan is a purchase paid in parts. Stripe gives it an end
                        date, which read here as "Cancels" and "Cancelled" on the
                        day it was sold; what happens at the end is this. */}
                    {afterThat(s) && <><dt className="text-muted">After that</dt><dd>{afterThat(s)}</dd></>}
                  </dl>
                  {canEdit && s.state === "on trial" && (
                    <form action={extendTrialAction} className="mt-2 flex flex-wrap items-center gap-2">
                      <input type="hidden" name="subscriptionId" value={s.stripeSubscriptionId} />
                      <label className="text-xs text-muted" htmlFor={`days-${s.stripeSubscriptionId}`}>Extend trial by</label>
                      <select id={`days-${s.stripeSubscriptionId}`} name="days" defaultValue="7" className="rounded-full border border-border bg-surface px-2 py-1 text-xs">
                        {[3, 7, 14, 30].map((d) => <option key={d} value={d}>{d} days</option>)}
                      </select>
                      <button type="submit" className="rounded-full border border-border px-3 py-1 text-xs hover:border-primary hover:text-primary">Extend trial</button>
                      <span className="w-full text-[0.7rem] text-muted">Moves the charge date in Stripe. No charge for the extra days; the 1-day reminder goes out before the new date.</span>
                    </form>
                  )}
                  {canEdit && (s.state === "paying" || s.state === "on trial" || s.state === "past due") && (
                    <form action={cancelSubscriptionAction} className="mt-2">
                      <input type="hidden" name="subscriptionId" value={s.stripeSubscriptionId} />
                      <button type="submit" className="rounded-full border border-border px-3 py-1 text-xs hover:border-primary hover:text-primary">Cancel at period end</button>
                    </form>
                  )}
                </div>
              ))
            )}
          </section>

          <LearningPanel
            lastSignIn={signIns.get(id) ?? null}
            last={lastLesson}
            courses={courses.map((c) => ({ id: c.id, title: c.title, slug: c.slug }))}
            progress={progress}
            now={data.now}
          />

          <section className="rounded-2xl border border-border bg-surface p-4">
            <h2 className="text-sm font-medium">Access</h2>
            {access.length === 0 ? (
              <p className="mt-2 text-sm text-muted">Holds nothing.</p>
            ) : (
              <ul className="mt-2 flex flex-col gap-1.5 text-sm">
                {access.map((a) => (
                  <li key={a.id} className="flex items-center justify-between gap-2">
                    <span>{a.label} <span className="text-xs text-muted">{a.status}{a.granted ? " · granted" : ""}{datedAccessNote(a, data.now) ? ` · ${datedAccessNote(a, data.now)}` : ""}</span></span>
                    {canEdit && a.status !== "canceled" && (
                      <form action={revokeAccessAction}>
                        <input type="hidden" name="ownershipId" value={a.id} />
                        <button type="submit" className="text-xs text-muted hover:text-primary">Revoke</button>
                      </form>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {canEdit && (
              <details className="mt-3">
                <summary className="cursor-pointer text-sm text-primary hover:underline">Grant access</summary>
                <div className="mt-2"><GrantMore userId={m.id} held={held} grants={grants} /></div>
              </details>
            )}
          </section>

          {(circleMember || (circleGrants ?? []).length > 0) && (
            <section className="rounded-2xl border border-border bg-surface p-4">
              <h2 className="text-sm font-medium">Circle</h2>
              <p className="mt-2 text-sm text-muted">
                {circleMember ? `Tied to Circle member ${circleMember.community_member_id}.` : "Not tied to a Circle member."}
              </p>
              {(circleGrants ?? []).length === 0 ? (
                <p className="mt-1 text-sm text-muted">This store holds no Circle group for them.</p>
              ) : (
                <ul className="mt-2 flex flex-col gap-1.5 text-sm">
                  {(circleGrants ?? []).map((g) => (
                    <li key={g.access_group_id as number}>
                      Access group {g.access_group_id as number}{" "}
                      <span className="text-xs text-muted">{g.ours === false ? "already theirs in Circle, never removed by this store" : "added by this store"}</span>
                    </li>
                  ))}
                </ul>
              )}
              {canEdit && <CircleTools userId={m.id} />}
            </section>
          )}

          <section className="rounded-2xl border border-border bg-surface p-4">
            <h2 className="text-sm font-medium">Activity</h2>
            <p className="mt-1 text-xs text-muted">Every store page they opened while signed in, and the library’s “Still available” card when they clicked it. Logged since 1 Oct 2026.</p>
            {clicks.length === 0 ? (
              <p className="mt-2 text-sm text-muted">Nothing yet.</p>
            ) : (
              <ul className="mt-2 flex max-h-96 flex-col gap-1.5 overflow-y-auto text-sm">
                {clicks.map((c, i) => (
                  <li key={i} className="flex flex-wrap items-baseline gap-x-2">
                    <span className="whitespace-nowrap text-xs text-muted">{shortDateTime(c.at)}</span>
                    {c.kind === "view" ? (
                      <span className="break-all">{c.path}</span>
                    ) : (
                      <span>
                        <Pill tone="warn">library card</Pill> {c.offerName ?? "an offer since removed"}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Every control in here changes something or opens Stripe, so a
              read-only person gets none of the section. */}
          {canEdit && (
          <section className="rounded-2xl border border-border bg-surface p-4 text-sm">
            <h2 className="text-sm font-medium">Account</h2>
            <div className="mt-2 flex flex-wrap items-center gap-3">
              {customer && (
                <a href={`https://dashboard.stripe.com/customers/${customer}`} target="_blank" rel="noreferrer" className="text-xs text-primary hover:underline">Open in Stripe ↗</a>
              )}
              {/* An environment admin cannot be toggled off: the guard reads the
                  environment first and would let them straight back in, so a
                  toggle here would claim to remove access it cannot remove. */}
              {isOwner ? (
                <span className="text-xs text-muted">Admin through the environment</span>
              ) : (
                <form action={toggleAdminAction}>
                  <input type="hidden" name="userId" value={m.id} />
                  <input type="hidden" name="email" value={m.email} />
                  <input type="hidden" name="makeAdmin" value={m.isAdmin ? "false" : "true"} />
                  <button type="submit" className="text-xs text-muted hover:text-fg">{m.isAdmin ? "Remove admin" : "Make admin"}</button>
                </form>
              )}
              {/* The ads team's login: Journeys, Transactions, Members, Traffic
                  and Attribution, and nothing they can change. Not offered on
                  an admin, who already sees everything. */}
              {!isOwner && !m.isAdmin && (
                <form action={toggleViewerAction}>
                  <input type="hidden" name="userId" value={m.id} />
                  <input type="hidden" name="email" value={m.email} />
                  <input type="hidden" name="makeViewer" value={isViewer ? "false" : "true"} />
                  <button type="submit" className="text-xs text-muted hover:text-fg">{isViewer ? "Remove read-only access" : "Give read-only access"}</button>
                </form>
              )}
              <form action={toggleRecentBuyersHiddenAction} className="flex items-center gap-2">
                <input type="hidden" name="userId" value={m.id} />
                <input type="hidden" name="hidden" value={hiddenFromBuyers ? "false" : "true"} />
                {hiddenFromBuyers && <span className="text-xs text-muted">Hidden from recent buyers</span>}
                <button type="submit" className="text-xs text-muted hover:text-fg">
                  {hiddenFromBuyers ? "Show in recent buyers" : "Hide from recent buyers"}
                </button>
              </form>
              {/* Opens the store as them. Not a login — see lib/view-as.ts. */}
            <form action={viewAsMemberAction}>
              <input type="hidden" name="userId" value={m.id} />
              <button type="submit" className="text-xs text-muted hover:text-primary">Open the store as them &rarr;</button>
            </form>
            <DeleteMember userId={m.id} email={m.email} orders={m.payments} isOwner={isOwner} isSelf={me.email?.toLowerCase() === m.email.toLowerCase()} />
            {!isOwner && <ChangeEmail userId={m.id} email={m.email} />}
            </div>
          </section>
          )}
        </div>
      </div>
    </div>
  );
}
