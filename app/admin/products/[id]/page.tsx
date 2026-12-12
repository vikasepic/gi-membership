import { requireAdmin } from "@/lib/admin-guard";
import { notFound } from "next/navigation";
import { ProductForm } from "@/components/admin/product-form";
import { publicCoverUrl } from "@/lib/media";
import { AssetUpload } from "@/components/admin/asset-upload";
import { DuplicateButton } from "@/components/admin/duplicate-button";
import { PostPurchaseSection } from "@/components/admin/post-purchase-section";
import { getSequence } from "@/lib/post-purchase-store";
import { getSettingsOrDefaults } from "@/lib/settings";
import { getProductById, listOfferOptions, priceUsage } from "@/lib/admin";
import { listCourses, coursesForProduct } from "@/lib/courses";
import { hasPageSections } from "@/lib/pages";
import { circleChoices } from "@/lib/circle";
import { communityLinkUrl, communityPath } from "@/lib/community-link";

export default async function EditProductPage({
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
  const [product, offers, allCourses, assigned, hasSalesPage, usage] = await Promise.all([
    getProductById(id),
    listOfferOptions(),
    listCourses(),
    coursesForProduct(id),
    // A page being drafted counts as built in the admin; only visitors need it published.
    hasPageSections("product", id, { includeDrafts: true }),
    // How many people are on each price. A price somebody is on may be hidden
    // but never repriced — the editor says so on the row rather than letting
    // the save fail with a message about a row nobody can see.
    priceUsage(id, "product"),
  ]);
  if (!product) notFound();
  // The real sender and access link, so the post-purchase preview shows what buyers get.
  const storeSettings = await getSettingsOrDefaults();
  const postPurchaseMail = storeSettings.postPurchaseEmail;

  return (
    <div className="flex flex-col gap-5">
      {/* No heading block and no cover card. Both are in the form's own header
          row now — the heading was a sentence read once on the first day, and
          the cover card was five hundred pixels for one picture. */}
      <ProductForm
        product={product}
        circle={await circleChoices()}
        communityLink={
          product.circleAccessGroupIds.length > 0
            ? communityLinkUrl(await communityPath({ kind: "product", key: product.slug, id: product.id }))
            : null
        }
        priceUsage={usage}
        offers={offers}
        allCourses={allCourses}
        assignedCourseIds={assigned.map((c) => c.id)}
        coverUrl={publicCoverUrl(product.coverPath)}
        inheritedCoverUrl={publicCoverUrl(assigned.find((c) => c.coverPath)?.coverPath ?? null)}
        hasSalesPage={hasSalesPage}
        salesPageHref={`/admin/products/${id}/page-editor`}
        // Offered whatever the status. A draft's public address is where you
        // go to SEE that it 404s; hiding the way there is how somebody decides
        // the page is broken rather than unpublished.
        liveHref={`/p/${product.slug}`}
        homeSteps={storeSettings.homeSteps}
      />

      {/* Legacy single-file delivery, only for a product with no course yet.
          Course-backed products deliver through their course, so this uploader
          would be dead weight there. */}
      {assigned.length === 0 && (
        <AssetUpload productId={product.id} currentPath={product.mediaPath} />
      )}

      {/* Beside the destructive control at the foot of the form above, not
          the everyday fields inside it — duplicating a product is rare enough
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
        ownerType="product"
        ownerId={product.id}
        ownerName={product.title}
        initial={await getSequence("product", product.id)}
        senderName={postPurchaseMail.senderName || postPurchaseMail.senderEmail}
        accessUrl={postPurchaseMail.accessUrl}
      />

      <div className="flex justify-end">
        <DuplicateButton kind="product" id={product.id} currentKey={product.slug} />
      </div>
    </div>
  );
}
