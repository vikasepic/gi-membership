import { requireAdmin } from "@/lib/admin-guard";
import Link from "next/link";
import { signPreviewToken } from "@/lib/preview-token";
import { notFound } from "next/navigation";
import { OfferForm } from "@/components/admin/offer-form";
import { getOfferById, listProductOptions, listAppOptions, listOfferOptions, priceUsage } from "@/lib/admin";
import { listCourses, coursesForOffer } from "@/lib/courses";
import { hasCustomOtoPage } from "@/components/oto/registry";
import { hasPageSections } from "@/lib/pages";
import { ViewLive } from "@/components/admin/view-live";
import { DuplicateButton } from "@/components/admin/duplicate-button";
import { PostPurchaseSection } from "@/components/admin/post-purchase-section";
import { getSequence } from "@/lib/post-purchase-store";
import { getSettingsOrDefaults } from "@/lib/settings";
import { circleChoices } from "@/lib/circle";
import { communityLinkUrl, communityPath } from "@/lib/community-link";

export default async function EditOfferPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ warning?: string | string[] }>;
}) {
  // Admins only, asked here as well as in the proxy: a read-only person's session passes the gate on some paths (lib/viewer-paths.ts).
  await requireAdmin();
  const { id } = await params;
  const { warning } = await searchParams;
  const warnings = warning ? (Array.isArray(warning) ? warning : [warning]) : [];
  const [offer, products, apps, offers, usage, courses, given] = await Promise.all([
    getOfferById(id),
    listProductOptions(),
    listAppOptions(),
    // Drafts too: the second price is usually built beside the first.
    listOfferOptions(true),
    // Who is on each way to pay. A price with anybody on it can be hidden but
    // never repriced or removed — their subscription holds its own price, so
    // changing it here would only mislead whoever changed it.
    priceUsage(id),
    listCourses(),
    coursesForOffer(id),
  ]);
  if (!offer) notFound();
  // The real sender and access link, so the post-purchase preview shows what buyers get.
  const storeSettings = await getSettingsOrDefaults();
  const postPurchaseMail = storeSettings.postPurchaseEmail;

  // The offer's own sales page needs both: the offer live, and a page actually
  // built. Either missing and /o/<key> is a 404.
  // A page being drafted counts as built in the admin; only visitors need it published.
  const built = await hasPageSections("offer", offer.id, { includeDrafts: true });
  const liveReason = !offer.active
    ? "the offer is switched off"
    : !built
      ? "no sales page built yet"
      : null;

  // Two editors can write an upsell page and only one of them is live at a
  // time. Without saying which, it is possible to spend an afternoon editing a
  // page nobody will see — so the layout is named here rather than left to be
  // inferred from a dropdown further down the form.
  const hasCoded = hasCustomOtoPage(offer.key);
  const liveLayout =
    offer.otoTemplate === "custom" && hasCoded
      ? "coded"
      : offer.otoTemplate === "sections"
        ? "sections"
        : "template";

  const LIVE_LABEL: Record<string, string> = {
    coded: "the coded page written for this offer",
    sections: "the ten-section sales page",
    template: `the “${offer.otoTemplate}” template`,
  };

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-3">
        <Link href="/admin/offers" className="kicker w-fit text-muted hover:text-fg">&larr; Offers</Link>
        <h1 className="text-2xl">{offer.name}</h1>

        <p className="text-sm text-muted">
          The upsell page currently uses <strong className="text-fg">{LIVE_LABEL[liveLayout]}</strong>.
          Change it with <em>Upsell page layout</em> in the form below.
        </p>

        {/* Presentation lives on its own screens. Each is too long to sit inside
            this form, and they are edited on a different rhythm: pricing and
            grants change rarely, copy and design change constantly. */}
        <div className="flex flex-wrap gap-2">
          <EditorLink
            href={`/admin/offers/${id}/page-editor`}
            title="Sales page — ten sections"
            live={liveLayout === "sections"}
            hint={
              liveLayout === "sections"
                ? "Live on the upsell page"
                : "Not in use — set the layout to “Ten sections” to switch to it"
            }
          />
          {hasCoded && (
            <EditorLink
              href={`/admin/offers/${id}/content`}
              title="Coded page — wording only"
              live={liveLayout === "coded"}
              hint={
                liveLayout === "coded"
                  ? "Live on the upsell page"
                  : "Not in use — the layout is set to something else"
              }
            />
          )}
          <EditorLink
            href={`/admin/offers/${id}/bump`}
            title="Order bump"
            live
            hint="How this offer looks on a checkout"
          />
        </div>

        <div className="flex flex-wrap gap-2">
          <ViewLive
            href={`/o/${offer.key}`}
            unavailable={liveReason}
            label="View the sales page"
          />
          {/* The upsell is only ever reached mid-checkout with a signed token,
              so there is no public URL to open — this is the preview that
              renders it with the same code the buyer gets. */}
          <a
            href={`/oto-preview/${offer.id}?t=${encodeURIComponent(signPreviewToken("oto"))}`}
            target="_blank"
            rel="noopener noreferrer"
            className="w-fit rounded-full border border-border px-4 py-2 text-sm transition-colors hover:border-fg"
          >
            Preview the upsell ↗
          </a>
        </div>
      </div>
      {/* Keyed on the row's own updated_at so a save remounts the form against
          what was STORED. Every field inside is uncontrolled, and React ignores
          `defaultValue` on re-render — so saveOffer's own corrections (channels
          the granting app does not declare are dropped; a refused bump) would
          otherwise sit on screen looking saved. Keyed on the row rather than a
          counter, so a FAILED save leaves what they typed alone. */}
      <OfferForm
        key={offer.updatedAt}
        offer={offer}
        products={products}
        apps={apps}
        offers={offers}
        usage={usage}
        homeSteps={storeSettings.homeSteps}
        courses={courses}
        courseIds={given.map((c) => c.id)}
        circle={await circleChoices()}
        communityLink={
          offer.grantType !== "product" && offer.circleAccessGroupIds.length > 0
            ? communityLinkUrl(await communityPath({ kind: "offer", key: offer.key, id: offer.id }))
            : null
        }
      />

      {/* Beside the destructive control at the foot of the form above, not
          the everyday fields inside it — duplicating an offer is rare enough
          that it should not compete with Save for attention. */}
      {warnings.length > 0 && (
        <div
          role="alert"
          className="rounded-xl border border-primary/40 bg-primary/5 px-4 py-3 text-sm text-primary"
        >
          <p className="font-medium">The copy was made, but not everything came across:</p>
          <ul className="mt-1 list-disc pl-4">
            {warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}
      <PostPurchaseSection
        ownerType="offer"
        ownerId={offer.id}
        ownerName={offer.name}
        initial={await getSequence("offer", offer.id)}
        senderName={postPurchaseMail.senderName || postPurchaseMail.senderEmail}
        accessUrl={postPurchaseMail.accessUrl}
      />

      <div className="flex justify-end">
        <DuplicateButton kind="offer" id={offer.id} currentKey={offer.key} />
      </div>
    </div>
  );
}

function EditorLink({
  href,
  title,
  hint,
  live,
}: {
  href: string;
  title: string;
  hint: string;
  live: boolean;
}) {
  return (
    <Link
      href={href}
      className={`flex flex-col gap-0.5 rounded-2xl border px-4 py-3 transition-colors hover:border-fg ${
        live ? "border-navy/40 bg-navy/5" : "border-border"
      }`}
    >
      <span className="flex items-center gap-2 text-sm font-medium">
        {title}
        {live && (
          <span className="rounded-full bg-navy/10 px-2 py-0.5 text-[0.65rem] font-semibold uppercase tracking-wide text-navy">
            Live
          </span>
        )}
      </span>
      <span className="text-xs text-muted">{hint}</span>
    </Link>
  );
}
