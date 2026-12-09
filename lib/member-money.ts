import { planPaidOff } from "@/lib/payment-plans";
import { dateWithYear } from "@/lib/dates";
import type { MoneyData, OrderRowLite } from "@/lib/money-data";
import type { SubscriptionRow } from "@/lib/subscriptions";
import type { Labels } from "@/lib/attribution";

/**
 * A member, as the money screens see them. Pure over MoneyData.
 *
 * One journey per person, the strongest current state; "converted" and
 * "cancelling" are facts beside it rather than states of their own, so a
 * converted member who later cancels still counts as converted for the month
 * they converted. Total paid is every paid live order (renewals included)
 * less refunds — the same ledger the Transactions page sums.
 */

export type Journey = "paying" | "on trial" | "free access" | "trial cancelled" | "cancelling" | "lapsed" | "one-off buyer" | "granted" | "no access";
export const JOURNEYS: Journey[] = ["paying", "on trial", "free access", "trial cancelled", "cancelling", "lapsed", "one-off buyer", "granted", "no access"];

export type SubView = {
  stripeSubscriptionId: string;
  name: string;
  offerId: string | null;
  state:
    | "on trial"
    | "paying"
    | "free access"
    | "cancelling"
    | "past due"
    | "trial cancelled"
    | "trial ended"
    | "cancelled"
    | "paid off"
    /** A fixed term that ran its course. Not a cancellation, and nothing kept. */
    | "term ended";
  amountCents: number;
  currency: string;
  interval: string | null;
  intervalCount: number | null;
  installments: number | null;
  startedAt: string;
  trialEnd: string | null;
  nextChargeAt: string | null;
  /** What that charge will be, from Stripe's preview. Null: unknown, never "free". */
  nextChargeCents: number | null;
  /** Why it differs from the price: the discount, in the coupon's terms. */
  nextChargeNote: string | null;
  cancelsAt: string | null;
  canceledAt: string | null;
  /** A fixed term: the day access ends, or ended. Null for anything else. */
  accessEndsAt?: string | null;
  /** A fixed term (0101), whatever state it is in. */
  term?: boolean;
  paidInvoices: number;
  paidTotalCents: number;
  firstPaidAt: string | null;
  lastPaidAt: string | null;
};

/**
 * What happens when the payments stop, in a few words for the member page.
 * Null for an ordinary subscription, where nothing does: it renews.
 */
export function afterThat(s: SubView): string | null {
  if (!s.installments) return null;
  // A fixed term never keeps anything, in any state: running, cancelled
  // early or finished, the only thing to say is when access ends or ended.
  if (s.term) {
    if (!s.accessEndsAt) return null;
    const over = s.state === "term ended" || s.state === "cancelled" || s.state === "trial cancelled" || s.state === "trial ended";
    return `${over ? "access ended" : "access ends"} ${dateWithYear(s.accessEndsAt)}`;
  }
  if (s.state === "paid off") return "paid in full, keeps access";
  // Only while the plan is running its course. One somebody stopped early is
  // a cancellation, and the lines above this one already say so.
  return s.state === "paying" || s.state === "past due" || s.state === "on trial" || s.state === "free access"
    ? "keeps access; nothing to cancel"
    : null;
}

export type NextEvent = { what: "trial ends" | "renews" | "next payment" | "cancels"; at: string; name: string; amountCents?: number | null; currency?: string };

export type MemberMoney = {
  id: string;
  email: string;
  name: string | null;
  isAdmin: boolean;
  joinedAt: string;
  source: string;
  /** Every coupon code on their orders, oldest first. */
  coupons: string[];
  journey: Journey;
  converted: boolean;
  cancelling: boolean;
  mrrCents: number;
  payments: number;
  refunds: number;
  totalPaidCents: number;
  refundedCents: number;
  lastPaidAt: string | null;
  nextEvent: NextEvent | null;
  holds: string[];
  /** The offer and product ids behind `holds`, for the filter. */
  holdIds: string[];
  subs: SubView[];
  currency: string;
};

const ms = (s: string | null | undefined) => (s ? new Date(s).getTime() : NaN);

/** "meta / Micro Product Builder | LAL" from labels, the referrer's host, or "direct". */
export function sourceOf(utm: Labels, referrer: string | null): string {
  const src = utm.utm_source?.trim();
  const camp = utm.utm_campaign?.trim();
  if (src) return camp ? `${src} / ${camp}` : src;
  if (referrer) {
    try {
      return new URL(referrer).hostname.replace(/^www\./, "");
    } catch {
      return referrer;
    }
  }
  return "direct";
}

/** Recurring amount per month, whatever the interval. */
export function monthlyCents(s: Pick<SubscriptionRow, "amountCents" | "interval" | "intervalCount">): number {
  const n = Math.max(1, s.intervalCount ?? 1);
  const per = { day: 30, week: 30 / 7, month: 1, year: 1 / 12 }[s.interval ?? "month"] ?? 1;
  return Math.round((s.amountCents * per) / n);
}

/**
 * What a subscription is called on every money screen.
 *
 * Its offer or product; failing that, the app a member holds through it,
 * marked as the app's own signup. A subscription with no Grow offer or
 * product was not sold by this store: on 30 Sep 2026 all sixteen of them were
 * the Funnel App's own signup (Stripe metadata app: gi-funnel), fifteen on a
 * 100% coupon, and "Subscription" left the owner asking whether they were
 * Grow's. One namer so the member card, the Trials page and the ledger say
 * the same thing.
 */
export function subscriptionNamer(d: MoneyData): (s: Pick<SubscriptionRow, "offerId" | "productId" | "stripeSubscriptionId">) => string {
  const appBySub = new Map(
    d.ownership
      .filter((o) => o.stripeSubscriptionId && o.appId)
      .map((o) => [o.stripeSubscriptionId as string, d.names.apps.get(o.appId as string) ?? null]),
  );
  return (s) =>
    (s.offerId && d.names.offers.get(s.offerId)?.name) ||
    (s.productId && d.names.products.get(s.productId)?.name) ||
    (appBySub.get(s.stripeSubscriptionId) ? `${appBySub.get(s.stripeSubscriptionId)} (own signup)` : null) ||
    "Subscription";
}

export function subView(s: SubscriptionRow, name: string): SubView {
  const paid = s.paidInvoices > 0;
  const trialing = s.status === "trialing";
  const live = s.status === "active" || s.status === "past_due" || s.status === "trialing";
  let state: SubView["state"];
  // Stripe ends a subscription two ways: `cancel_at_period_end`, or a dated
  // `cancel_at` with that flag left false. Reading only the flag calls a
  // subscription that stops next month "paying", and promises the owner a
  // renewal that will never be charged.
  const ending = live && (s.cancelAtPeriodEnd || !!s.cancelAt);
  // A payment plan with every instalment in. Stripe keeps it open for the
  // last period and then ends it; either way nothing more is owed and the
  // buyer keeps what they bought (markPlanPaidOff), so it is neither paying
  // nor cancelled. A plan still running reaches this function with no cancel
  // dates at all (rowOf), and falls through to "paying" like any other.
  //
  // A fixed term is the exception to "paid off": with every payment in it is
  // still running out its last period ("paying", nothing more to charge), and
  // when it ends nothing is kept. It has ended when markTermEnded said so, or
  // (in the moment before that webhook lands) when every payment is in and
  // Stripe no longer has it open.
  const term = s.accessEndsWithTerm === true;
  if (term && (s.endedReason === "term" || (planPaidOff(s) && !live))) state = "term ended";
  else if (planPaidOff(s) && !term) state = "paid off";
  else if (trialing && !ending) state = "on trial";
  else if (s.status === "past_due") state = "past due";
  else if (ending) state = trialing ? "trial cancelled" : "cancelling";
  // Active with nothing ever paid: Stripe only keeps a subscription active
  // when its invoices are paid, so these were invoiced $0 — a 100% discount.
  // Calling them "paying" put $29 a month into the figures for accounts that
  // will never be charged (the Funnel App's comped signups, 30 Sep 2026).
  else if (live && s.status === "active" && !paid) state = "free access";
  else if (live) state = "paying";
  else if (!paid && (s.canceledAt || s.endedAt)) state = "trial cancelled";
  else if (!paid) state = "trial ended";
  else state = "cancelled";
  const cancelsAt = ending ? (s.cancelAt ?? s.currentPeriodEnd) : null;
  // A term in its last paid month is "paying" with nothing left to charge.
  const allIn = term && planPaidOff(s);
  const nextChargeAt =
    state === "on trial"
      ? s.trialEnd
      : (state === "paying" || state === "past due") && !allIn
        ? s.currentPeriodEnd
        : null;
  return {
    stripeSubscriptionId: s.stripeSubscriptionId,
    name,
    offerId: s.offerId,
    state,
    amountCents: s.amountCents,
    currency: s.currency,
    interval: s.interval,
    intervalCount: s.intervalCount,
    installments: s.installments,
    startedAt: s.startedAt,
    trialEnd: s.trialEnd,
    nextChargeAt,
    nextChargeCents: nextChargeAt ? s.nextChargeCents : null,
    nextChargeNote: nextChargeAt ? s.nextChargeNote : null,
    cancelsAt,
    canceledAt: s.canceledAt,
    // The term's own end; or, when the member cancelled early, the day that
    // takes effect (cancel-at-period-end clears the term's own date, rowOf).
    accessEndsAt: term ? (s.planEndsAt ?? cancelsAt ?? s.endedAt ?? null) : null,
    term,
    paidInvoices: s.paidInvoices,
    paidTotalCents: s.paidTotalCents,
    firstPaidAt: s.firstPaidAt,
    lastPaidAt: s.lastPaidAt,
  };
}

export function deriveMembers(d: MoneyData): MemberMoney[] {
  const ordersByUser = new Map<string, OrderRowLite[]>();
  for (const o of d.orders) {
    if (!o.userId || !o.livemode) continue;
    ordersByUser.set(o.userId, [...(ordersByUser.get(o.userId) ?? []), o]);
  }
  const subsByUser = new Map<string, SubscriptionRow[]>();
  for (const s of d.subscriptions) {
    if (!s.userId || !s.livemode) continue;
    subsByUser.set(s.userId, [...(subsByUser.get(s.userId) ?? []), s]);
  }
  const ownByUser = new Map<string, MoneyData["ownership"]>();
  for (const o of d.ownership) ownByUser.set(o.userId, [...(ownByUser.get(o.userId) ?? []), o]);
  // Courses added by hand on a course's Access tab (course_access). Nothing
  // above sees them, so a member whose only access is one read as "no access".
  const grantsByUser = new Map<string, string[]>();
  for (const g of d.courseGrants ?? []) grantsByUser.set(g.userId, [...(grantsByUser.get(g.userId) ?? []), g.courseTitle]);

  const nameOf = subscriptionNamer(d);

  // What an order took is the sum of its lines, as Transactions reads it. An
  // upsell accepted afterwards is charged on its own and written as one more
  // line; orders.total_cents is never raised (lib/checkout.ts, acceptOto). On
  // 18 Nov 2026 that hid $246 across two live orders, one of them a $0 trial
  // order that was not counted as a payment at all. The order's own total is
  // only for an order with nothing written beside it.
  const linesCents = new Map<string, number>();
  for (const it of d.items) linesCents.set(it.orderId, (linesCents.get(it.orderId) ?? 0) + it.amountCents);
  const paidCents = (o: OrderRowLite) => linesCents.get(o.id) ?? o.totalCents;

  return d.users.map((u) => {
    const orders = (ordersByUser.get(u.id) ?? []).sort((a, b) => ms(a.createdAt) - ms(b.createdAt));
    const paidOrders = orders.filter((o) => o.status === "paid" && paidCents(o) > 0);
    const refunded = orders.filter((o) => o.status === "refunded");
    const subs = (subsByUser.get(u.id) ?? [])
      .map((s) => subView(s, nameOf(s)))
      .sort((a, b) => ms(b.startedAt) - ms(a.startedAt));
    const owns = ownByUser.get(u.id) ?? [];
    const activeHolds = owns.filter((o) => o.status === "active" || o.status === "trialing" || o.status === "past_due");
    const holds = [
      ...new Set(
        activeHolds.map(
          (o) =>
            (o.productId && d.names.products.get(o.productId)?.name) ||
            (o.offerId && d.names.offers.get(o.offerId)?.name) ||
            (o.appId && d.names.apps.get(o.appId)) ||
            "Access",
        ),
      ),
    ];
    const granted = grantsByUser.get(u.id) ?? [];
    const has = (st: SubView["state"]) => subs.some((s) => s.state === st);
    const cancelling = has("cancelling");
    let journey: Journey;
    if (has("paying") || has("past due")) journey = "paying";
    else if (cancelling) journey = "cancelling";
    else if (has("on trial")) journey = "on trial";
    else if (has("free access")) journey = "free access";
    else if (has("trial cancelled") || has("trial ended")) journey = "trial cancelled";
    else if (has("cancelled")) journey = "lapsed";
    else if (holds.length > 0) journey = "one-off buyer";
    else if (granted.length > 0) journey = "granted";
    else journey = "no access";
    const converted = subs.some((s) => s.trialEnd && s.paidInvoices > 0);
    const events: NextEvent[] = [];
    for (const s of subs) {
      if (s.state === "on trial" && s.trialEnd) events.push({ what: "trial ends", at: s.trialEnd, name: s.name, amountCents: s.nextChargeCents, currency: s.currency });
      else if (s.state === "cancelling" && s.cancelsAt) events.push({ what: "cancels", at: s.cancelsAt, name: s.name });
      else if ((s.state === "paying" || s.state === "past due") && s.nextChargeAt) events.push({ what: s.installments ? "next payment" : "renews", at: s.nextChargeAt, name: s.name, amountCents: s.nextChargeCents, currency: s.currency });
    }
    events.sort((a, b) => ms(a.at) - ms(b.at));
    const first = orders[0];
    return {
      id: u.id,
      email: u.email,
      name: u.name,
      isAdmin: u.isAdmin,
      // The user row is created the first time this store sees them, which
      // for a subscription a connected app started is the day the sync ran,
      // not the day they joined. Their oldest money is the better answer.
      joinedAt: [u.createdAt, orders[0]?.createdAt, ...subs.map((s) => s.startedAt)]
        .filter((x): x is string => !!x)
        .reduce((a, b) => (ms(b) < ms(a) ? b : a)),
      source: first ? sourceOf(first.utmFirst, first.referrer) : "direct",
      coupons: [...new Set(orders.map((o) => o.couponCode).filter((c): c is string => !!c))],
      journey,
      converted,
      cancelling,
      mrrCents: subs.filter((s) => s.state === "paying" || s.state === "past due" || s.state === "cancelling").reduce((n, s) => n + monthlyCents(s), 0),
      payments: paidOrders.length,
      refunds: refunded.length,
      // Gross: a refunded order was paid before it went back, so it is here
      // and in refundedCents, and every screen shows the difference. Leaving
      // it out took each refund off money that was never added, so a member
      // whose only order was refunded read as owing the store (18 Nov 2026).
      totalPaidCents: [...paidOrders, ...refunded].reduce((n, o) => n + paidCents(o), 0),
      // Deliberately the order's own total, not its lines: refunding an order
      // returns the order's own payment (lib/orders.ts, refundOrder) and never
      // an upsell charged separately, and the ledger's refund row says the same.
      refundedCents: refunded.reduce((n, o) => n + o.totalCents, 0),
      lastPaidAt: paidOrders.length ? paidOrders[paidOrders.length - 1].createdAt : null,
      nextEvent: events[0] ?? null,
      holds: [...new Set([...holds, ...granted])],
      holdIds: [...new Set(activeHolds.flatMap((o) => [o.offerId, o.productId].filter((x): x is string => !!x)))],
      subs,
      currency: paidOrders[0]?.currency ?? subs[0]?.currency ?? "usd",
    };
  });
}

// ---------- filter, sort, tiles ----------

export type MemberFilter = {
  journey: "all" | Journey | "converted" | "admins";
  offer: string; // offer or product id, "" for any
  soon: boolean; // next event within 7 days
  q: string;
  sort: "newest" | "next" | "total" | "last" | "seen";
};
export const DEFAULT_MEMBER_FILTER: MemberFilter = { journey: "all", offer: "", soon: false, q: "", sort: "newest" };

export function memberFilterFrom(sp: Record<string, string | string[] | undefined>): MemberFilter {
  const one = (k: string) => (Array.isArray(sp[k]) ? sp[k]?.[0] : sp[k]) ?? "";
  const journey = one("journey");
  const sort = one("sort");
  return {
    journey: ([...JOURNEYS, "all", "converted", "admins"] as string[]).includes(journey) ? (journey as MemberFilter["journey"]) : "all",
    offer: one("offer").slice(0, 80),
    soon: one("soon") === "1",
    q: one("q").slice(0, 120),
    sort: (["newest", "next", "total", "last", "seen"] as string[]).includes(sort) ? (sort as MemberFilter["sort"]) : "newest",
  };
}

export function memberHref(f: MemberFilter, patch: Partial<MemberFilter>): string {
  const n = { ...f, ...patch };
  const p = new URLSearchParams();
  if (n.journey !== "all") p.set("journey", n.journey);
  if (n.offer) p.set("offer", n.offer);
  if (n.soon) p.set("soon", "1");
  if (n.q) p.set("q", n.q);
  if (n.sort !== "newest") p.set("sort", n.sort);
  const s = p.toString();
  return `/admin/members${s ? `?${s}` : ""}`;
}

const within = (at: string | null | undefined, now: Date, days: number) =>
  !!at && ms(at) >= now.getTime() - 864e5 && ms(at) <= now.getTime() + days * 864e5;

/**
 * `seen` is when each member was last anywhere near the store, which is the
 * one thing on these screens that is not money and so is not in MoneyData.
 * It arrives as a parameter rather than being loaded here, so this stays a
 * pure function over rows it was given.
 */
export function applyMemberFilter(
  rows: MemberMoney[],
  f: MemberFilter,
  now: Date,
  envAdmins: string[] = [],
  seen: Map<string, string> = new Map(),
): MemberMoney[] {
  const admin = (m: MemberMoney) => m.isAdmin || envAdmins.includes(m.email.toLowerCase());
  let out = rows.filter((m) => {
    if (f.journey === "all") return true;
    if (f.journey === "converted") return m.converted;
    if (f.journey === "admins") return admin(m);
    return m.journey === f.journey;
  });
  if (f.offer) out = out.filter((m) => m.subs.some((s) => s.offerId === f.offer) || m.holdIds.includes(f.offer));
  if (f.soon) out = out.filter((m) => m.nextEvent && within(m.nextEvent.at, now, 7));
  if (f.q) {
    const q = f.q.toLowerCase();
    out = out.filter((m) => m.email.toLowerCase().includes(q) || (m.name ?? "").toLowerCase().includes(q));
  }
  const by: Record<MemberFilter["sort"], (a: MemberMoney, b: MemberMoney) => number> = {
    newest: (a, b) => ms(b.joinedAt) - ms(a.joinedAt),
    next: (a, b) => (a.nextEvent ? ms(a.nextEvent.at) : Infinity) - (b.nextEvent ? ms(b.nextEvent.at) : Infinity),
    // The figure the column shows, so the order matches what is read down it.
    total: (a, b) => b.totalPaidCents - b.refundedCents - (a.totalPaidCents - a.refundedCents),
    last: (a, b) => (b.lastPaidAt ? ms(b.lastPaidAt) : 0) - (a.lastPaidAt ? ms(a.lastPaidAt) : 0),
    // Never-seen sorts last rather than first: the question this sort asks is
    // "who was here recently", and an answer led by people who have never
    // arrived answers a different one.
    seen: (a, b) => (seen.get(b.id) ? ms(seen.get(b.id) as string) : 0) - (seen.get(a.id) ? ms(seen.get(a.id) as string) : 0),
  };
  return [...out].sort(by[f.sort]);
}
export type MemberTiles = {
  members: number;
  paying: number;
  mrrCents: number;
  onTrial: number;
  endingThisWeek: number;
  convertedThisMonth: number;
  cancelledThisMonth: number;
  collectedCents: number;
  currency: string;
};

const sameMonth = (at: string | null, now: Date) =>
  !!at && new Date(at).getUTCFullYear() === now.getUTCFullYear() && new Date(at).getUTCMonth() === now.getUTCMonth();

export function memberTiles(rows: MemberMoney[], now: Date): MemberTiles {
  return {
    members: rows.length,
    paying: rows.filter((m) => m.journey === "paying" || m.journey === "cancelling").length,
    mrrCents: rows.reduce((n, m) => n + m.mrrCents, 0),
    onTrial: rows.filter((m) => m.journey === "on trial").length,
    endingThisWeek: rows.filter((m) => m.journey === "on trial" && m.nextEvent && within(m.nextEvent.at, now, 7)).length,
    convertedThisMonth: rows.filter((m) => m.subs.some((s) => s.trialEnd && s.paidInvoices > 0 && sameMonth(s.firstPaidAt, now))).length,
    cancelledThisMonth: rows.filter((m) => m.subs.some((s) => sameMonth(s.canceledAt, now))).length,
    collectedCents: rows.reduce((n, m) => n + m.totalPaidCents - m.refundedCents, 0),
    currency: rows[0]?.currency ?? "usd",
  };
}

export function memberChipCounts(rows: MemberMoney[], envAdmins: string[] = []): Record<string, number> {
  const out: Record<string, number> = { all: rows.length, converted: rows.filter((m) => m.converted).length, admins: rows.filter((m) => m.isAdmin || envAdmins.includes(m.email.toLowerCase())).length };
  for (const j of JOURNEYS) out[j] = rows.filter((m) => m.journey === j).length;
  return out;
}
