import { circleChoices } from "@/lib/circle";
import { requireAdmin } from "@/lib/admin-guard";
import Link from "next/link";
import { getSettings } from "@/lib/settings";
import { OfferForm } from "@/components/admin/offer-form";
import { listProductOptions, listAppOptions, listOfferOptions } from "@/lib/admin";
import { listCourses } from "@/lib/courses";

export default async function NewOfferPage() {
  // Admins only, asked here as well as in the proxy: a read-only person's session passes the gate on some paths (lib/viewer-paths.ts).
  await requireAdmin();
  const [products, apps, offers, settings, courses] = await Promise.all([
    listProductOptions(),
    listAppOptions(),
    listOfferOptions(true),
    getSettings(),
    listCourses(),
  ]);
  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Link href="/admin/offers" className="kicker w-fit text-muted hover:text-fg">&larr; Offers</Link>
        <h1 className="text-2xl">New offer</h1>
      </div>
      <OfferForm products={products} apps={apps} offers={offers} defaultCurrency={settings.currency} homeSteps={settings.homeSteps} courses={courses} circle={await circleChoices()} />
    </div>
  );
}
