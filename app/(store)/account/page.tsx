import Link from "next/link";
import { redirect } from "next/navigation";
import { viewer } from "@/lib/view-as";
import { logout, openBillingPortal } from "./actions";
import { purchaseDocsForUser, subscriptionInvoicesForUser, subscriptionsForUser } from "@/lib/receipts";
import { memberSubscriptionLine } from "@/lib/account-subscription";
import { accessForMember } from "@/lib/members";
import { datedAccessNote } from "@/lib/dated-access-words";
import { hasBillingAccount } from "@/lib/members";
import { money } from "@/lib/money";
import { NOINDEX } from "@/lib/seo";
import { YourDetails } from "@/components/account/your-details";
import { getProfile } from "@/lib/profile";
import { getLegal } from "@/lib/legal";
import { dateWithYear } from "@/lib/dates";

export const metadata = NOINDEX;

// Purchases carry an ISO string; Stripe invoices carry unix seconds.
const when = (iso: string | number) => dateWithYear(typeof iso === "number" ? new Date(iso * 1000) : iso);

export default async function AccountPage({
  searchParams,
}: {
  searchParams: Promise<{ billing?: string; invoice?: string }>;
}) {
  const { billing, invoice } = await searchParams;
  const user = await viewer();

  // Straight to the login, the way the library already does it.
  //
  // This was a page saying "log in to reach your account" above a button that
  // went to the login — a step that asked somebody to read a sentence and press
  // a thing to be told what they had already asked for. Pressing Account IS the
  // request.
  //
  // `next` so they land back here rather than on the library: they pressed
  // Account, and the login already refuses anything that is not a path of ours.
  if (!user) redirect("/login?next=/account");

  const [purchases, invoices, profile, legal, canBill] = await Promise.all([
    purchaseDocsForUser(user.id),
    subscriptionInvoicesForUser(user.id),
    getProfile(user.id),
    getLegal(),
    hasBillingAccount(user.id),
  ]);
  // One payment for a set number of months (0102): the day each such access
  // ends, in the words the admin's member page uses for the same row.
  const dated = (await accessForMember(user.id))
    .map((a) => ({ id: a.id, label: a.label, note: datedAccessNote(a) }))
    .filter((a): a is { id: string; label: string; note: string } => a.note !== null);
  // Whitelisted: anything else off the URL shows nothing.
  const invoiceNotice = invoice === "unavailable" ? "That invoice isn\u2019t available right now. Try again in a moment." : null;
  const subs = await subscriptionsForUser(
    user.id,
    purchases.map((p) => p.subscriptionId).filter((id): id is string => !!id),
  );

  return (
    <div className="mx-auto flex max-w-xl flex-col gap-6 py-10">
      <h1 className="text-2xl">Your account</h1>
      <YourDetails
        email={profile?.email ?? user.email ?? ""}
        fullName={profile?.fullName ?? ""}
        supportEmail={legal.contactEmail}
      />
      <section className="flex flex-col gap-3 rounded-2xl border border-border bg-surface p-5">
        <span className="kicker text-muted">Billing</span>
        {/* Connected apps send their store-billed members straight here, so
            this is the page that has to be honest about whether there is
            anything to manage. A button that bounces back with an excuse is
            worse than no button: it reads as a broken account. */}
        {billing === "none" || !canBill ? (
          <p className="text-sm text-muted">
            There&rsquo;s no card or subscription on file for this account, so there&rsquo;s nothing
            to manage here. If your access was given to you directly, that&rsquo;s expected.
            Anything else, email{" "}
            <a href={`mailto:${legal.contactEmail}`} className="text-primary hover:underline">
              {legal.contactEmail}
            </a>
            .
          </p>
        ) : (
          <>
            <p className="text-sm text-muted">
              Update your card, change or cancel a subscription, and download invoices.
              Handled securely by Stripe.
            </p>
            <form action={openBillingPortal}>
              <button className="w-fit rounded-full border border-border px-5 py-2.5 text-sm hover:border-primary">
                Manage billing &rarr;
              </button>
            </form>
          </>
        )}
      </section>

      {/* Access that runs for a set time. Said here because the purchase line
          below can only say what was paid, and somebody who paid for twelve
          months needs to be able to see when they end. */}
      {dated.length > 0 && (
        <section className="flex flex-col gap-3 rounded-2xl border border-border bg-surface p-5">
          <span className="kicker text-muted">Your access</span>
          <ul className="flex flex-col divide-y divide-border">
            {dated.map((a) => (
              <li key={a.id} className="flex items-baseline justify-between gap-x-4 py-3 text-sm first:pt-0 last:pb-0">
                <span className="min-w-0 truncate">{a.label}</span>
                <span className="shrink-0 text-xs text-muted">Access {a.note}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Purchases, each with Stripe's receipt and Stripe's invoice. A one-off
          payment's invoice is made on the first click (lib/order-invoice), so
          the hint about billing details comes before that click, not after:
          Stripe freezes an invoice once it is made. */}
      {purchases.length > 0 && (
        <section className="flex flex-col gap-3 rounded-2xl border border-border bg-surface p-5">
          <span className="kicker text-muted">Your purchases</span>
          {invoiceNotice && <p className="text-sm font-medium text-primary">{invoiceNotice}</p>}
          {canBill && purchases.some((p) => p.canMakeInvoice) && (
            <p className="text-xs text-muted">
              Need your company name or address on an invoice? Update it under Manage billing first. An
              invoice can&rsquo;t be changed once it&rsquo;s made.
            </p>
          )}
          <ul className="flex flex-col divide-y divide-border">
            {purchases.map((p) => (
              <li key={p.orderId} className="flex items-start justify-between gap-x-4 py-3 first:pt-0 last:pb-0">
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm">{p.description}</span>
                  <span className="text-xs text-muted">
                    {when(p.createdAt)} · {money(p.totalCents, p.currency)}
                  </span>
                  {p.status === "refunded" && (
                    <span className="mt-1 text-xs font-medium text-primary">
                      Refunded {money(p.refundedCents || p.totalCents, p.currency)}
                      {p.refundedAt ? ` on ${when(p.refundedAt)}` : ""}
                    </span>
                  )}
                  {(() => {
                    const sub = p.subscriptionId ? subs.get(p.subscriptionId) : undefined;
                    if (!sub) return null;
                    const line = memberSubscriptionLine(sub);
                    return (
                      // One run of text, so a narrow screen wraps it between
                      // words like a sentence rather than orphaning the date.
                      <span className="mt-1 text-xs">
                        <span
                          aria-hidden
                          className={`mr-1.5 inline-block size-1.5 rounded-full align-middle ${
                            line.tone === "ok" ? "bg-emerald-600" : line.tone === "warn" ? "bg-primary" : "bg-muted"
                          }`}
                        />
                        <span className={line.tone === "ended" ? "text-muted" : "font-medium"}>{line.state}</span>
                        {line.detail && <span className="text-muted"> · {line.detail}</span>}
                      </span>
                    );
                  })()}
                </div>
                {(() => {
                  const invoiceHref = p.invoiceUrl ?? (p.canMakeInvoice ? `/account/invoice/${p.orderId}` : null);
                  if (!p.receiptUrl && !invoiceHref) return <span className="shrink-0 text-xs text-muted">No receipt</span>;
                  // Plain links in a new tab: the Invoice one makes the invoice on
                  // the click, so it must never be a prefetching <Link>.
                  return (
                    <span className="flex shrink-0 flex-col items-end gap-1 text-sm">
                      {p.receiptUrl && (
                        <a href={p.receiptUrl} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
                          Receipt &rarr;
                        </a>
                      )}
                      {invoiceHref && (
                        <a href={invoiceHref} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
                          Invoice &rarr;
                        </a>
                      )}
                    </span>
                  );
                })()}
              </li>
            ))}
          </ul>
        </section>
      )}

      {invoices.length > 0 && (
        <section className="flex flex-col gap-3 rounded-2xl border border-border bg-surface p-5">
          <span className="kicker text-muted">Subscription invoices</span>
          <ul className="flex flex-col divide-y divide-border">
            {invoices.map((inv) => (
              <li key={inv.number} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3 first:pt-0 last:pb-0">
                <div className="flex min-w-0 flex-col">
                  <span className="truncate text-sm">{inv.number}</span>
                  <span className="text-xs text-muted">
                    {when(inv.createdAt)} · {money(inv.totalCents, inv.currency)}
                  </span>
                  {inv.refundedCents > 0 && (
                    <span className="mt-1 text-xs font-medium text-primary">
                      Refunded {money(inv.refundedCents, inv.currency)}
                    </span>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-4">
                  {inv.pdfUrl && (
                    <a href={inv.pdfUrl} className="text-sm text-primary hover:underline">
                      PDF &darr;
                    </a>
                  )}
                  {inv.creditNotePdfUrl && (
                    <a href={inv.creditNotePdfUrl} className="text-sm text-primary hover:underline">
                      Credit note &darr;
                    </a>
                  )}
                  {inv.hostedUrl && (
                    <a
                      href={inv.hostedUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-sm text-muted hover:text-fg"
                    >
                      View
                    </a>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="flex items-center justify-between">
        <Link href="/library" className="text-primary hover:underline">Go to your library</Link>
        <form action={logout}>
          <button type="submit" className="text-sm text-muted hover:text-primary">Log out</button>
        </form>
      </div>
    </div>
  );
}
