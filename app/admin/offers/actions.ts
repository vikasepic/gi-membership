"use server";

import { circleFieldsFromForm } from "@/lib/circle";
import { countCircleHolders } from "@/lib/circle-sync";
import { z } from "zod";
import { HOME_STEP_ID } from "@/lib/home-steps-schema";
import { normalizeChannels } from "@/lib/app-channels";
import { appChannels } from "@/lib/apps";
import { pricesField } from "@/lib/prices-field";
import { parseOtoSections } from "@/lib/oto-sections";
import { OTO_TEMPLATES } from "@/lib/oto-template";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createOffer, updateOffer, updateOfferKey, deleteOffer, type OfferInput } from "@/lib/admin";
import { requireAdmin } from "@/lib/admin-guard";
import { altOfferIdFor, bumpSlotError, upsellSlotError } from "@/lib/offers";
import { getOffer } from "@/lib/store";
import { OFFER_KEY, offerKeyProblem } from "@/lib/offer-key";

const emptyToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
const uuidish = z
  .string()
  .regex(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/, "Invalid id");

const schema = z
  .object({
    id: uuidish.optional().or(z.literal("").transform(() => undefined)),
    // Same rule as the link editor on the page builder — see lib/offer-key.ts.
    // Two copies of this would be two definitions of what a public URL may
    // contain, and the looser one would win wherever it was used.
    key: z.string().trim().min(1, "Key required").regex(OFFER_KEY, "lowercase, numbers, hyphens only"),
    name: z.string().trim().min(1, "Name required"),
    grantType: z.enum(["product", "subscription", "course"]),
    // The courses this offer gives (offer_courses, 0095). Any grant type may
    // carry them; a courses-only offer must have at least one.
    courseIds: z.array(uuidish).default([]),
    // Not a form field: set by saveOffer from the Circle section (or from what
    // is stored, when the form had none), for the rule below.
    circleAccessGroupIds: z.array(z.number().int().positive()).default([]),
    grantProductId: z.preprocess(emptyToNull, uuidish.nullable()),
    grantAppId: z.preprocess(emptyToNull, uuidish.nullable()),
    grantEntitlementKey: z.preprocess(emptyToNull, z.string().nullable()),
    // Only channels we know. A tickbox cannot send anything else, but this is
    // a form post — and the CHECK in 0058 would refuse an unknown value with a
    // database error rather than a message anybody can act on.
    grantChannels: z.preprocess(normalizeChannels, z.array(z.string())),
    // The ways to pay, posted as one JSON string the way every other list in
    // this admin is. Every rule here is a rule the database also states as a
    // CHECK — a save that gets past this and fails there arrives as a bare
    // Postgres message about a constraint nobody can find.
    prices: pricesField,
    currency: z.string().trim().min(1).default("usd"),
    headline: z.string().trim().min(1, "Headline required"),
    description: z.preprocess(emptyToNull, z.string().nullable()),
    bullets: z.string().default(""),
    imageUrl: z.preprocess(emptyToNull, z.string().url("Must be a URL").nullable()),
    acceptLabel: z.string().trim().min(1).default("Yes, add this"),
    // Digits only, so a pasted tag NAME fails here rather than silently never
    // matching at purchase time.
    // The second price on this offer's own page. Empty means one price.
    pageAltOfferId: z.string().trim().optional().default(""),
    // An offer shown as a tickbox on THIS offer's own checkout. Empty means
    // no bump. Validated below with bumpSlotError rather than here, because
    // the check needs a database read (does the id resolve, is it active).
    bumpOfferId: z.string().trim().optional().default(""),
    // The one-time-offer page shown after THIS offer's own checkout. Empty
    // means none. Validated below with upsellSlotError, same reason as the
    // bump — and unlike the bump, a recurring offer is fine here.
    upsellOfferId: z.string().trim().optional().default(""),
    // The ads team's own name for this offer's sale event. Bounded because
    // Meta drops a custom event name over 40 characters without saying so, and
    // from inside an ad account that is indistinguishable from broken tracking.
    adEventName: z
      .string()
      .trim()
      .max(40, "Meta ignores a custom event name longer than 40 characters")
      .optional()
      .default(""),
    // What Meta is told this offer is called, when the name buyers see is not
    // the name the ad account uses. Blank keeps the offer name.
    contentName: z
      .string()
      .trim()
      .max(100, "Keep the content name under 100 characters")
      .optional()
      .default(""),
    // Where this offer sits on the storefront. Blank means it is not shown —
    // the default, and the only way to take one off the page. Coerced through
    // a string because a number input posts "" when cleared, and Number("")
    // is 0, which the CHECK would refuse and the page would read as a position.
    homeOrder: z.preprocess(
      (v) => (typeof v === "string" && v.trim() === "" ? null : v),
      z.coerce
        .number()
        .int("Position must be a whole number")
        .min(1, "The first position is 1")
        .max(999, "That is not a position")
        .nullable()
        .default(null),
    ),
    // The home page step, by id. Blank is Everything else, not a step named "".
    homeStep: z.preprocess(
      (v) => (typeof v === "string" && v.trim() === "" ? null : v),
      z.string().trim().regex(HOME_STEP_ID, "That is not a home step").nullable().default(null),
    ),
    activecampaignTagId: z
      .string()
      .trim()
      .regex(/^\d*$/, "Tag ID must be the numeric id from ActiveCampaign")
      .optional()
      .default(""),
    // The lifecycle three. Same rule: a pasted tag NAME has to fail here, not
    // silently never match on the day someone's trial converts.
    activecampaignTrialTagId: z
      .string()
      .trim()
      .regex(/^\d*$/, "Trial tag ID must be the numeric id from ActiveCampaign")
      .optional()
      .default(""),
    activecampaignCancelledTagId: z
      .string()
      .trim()
      .regex(/^\d*$/, "Cancelled tag ID must be the numeric id from ActiveCampaign")
      .optional()
      .default(""),
    // A fixed term running its course (0101). Optional: the field only shows
    // for an offer with such a price.
    activecampaignTermEndedTagId: z
      .string()
      .trim()
      .regex(/^\d*$/, "Term-ended tag ID must be the numeric id from ActiveCampaign")
      .optional()
      .default(""),
    // Derived from OTO_TEMPLATES rather than repeated. Listing the layouts
    // here by hand is what broke saving: `sales` was added to the database
    // constraint, the registry and the dropdown, and this copy was missed, so
    // choosing it failed validation with Zod's bare "Invalid input".
    otoTemplate: z
      .enum([...OTO_TEMPLATES, "custom"] as [string, ...string[]])
      .default("visual"),
    otoBody: z.string().optional().default(""),
    otoVideoUrl: z.string().optional().default(""),
    otoProblem: z.string().optional().default(""),
    otoStats: z.string().optional().default(""),
    otoBenefits: z.string().optional().default(""),
    otoTestimonials: z.string().optional().default(""),
    otoComparison: z.string().optional().default(""),
    otoFaq: z.string().optional().default(""),
    declineLabel: z.string().trim().min(1).default("No thanks"),
    active: z.preprocess((v) => v === "on" || v === "true" || v === true, z.boolean()),
    // An unticked box posts nothing, which is how it says off.
    showRecentBuyers: z.preprocess((v) => v === "on" || v === "true" || v === true, z.boolean()),
  })
  .refine((v) => v.grantType !== "product" || v.grantProductId, {
    message: "Pick the product this offer grants",
    path: ["grantProductId"],
  })
  .refine((v) => v.grantType !== "subscription" || v.grantAppId, {
    message: "Pick the app this subscription grants",
    path: ["grantAppId"],
  })
  // A program that lives in Circle alone gives no course: its group is what
  // the buyer gets.
  .refine((v) => v.grantType !== "course" || v.courseIds.length > 0 || v.circleAccessGroupIds.length > 0, {
    message: "Tick at least one course or one Circle group, or the buyer gets nothing",
    path: ["courseIds"],
  });
// The recurring-needs-an-interval rule moved onto each price, where the
// billing type now lives — see the `prices` schema above.

export type SaveState = { error?: string; saved?: boolean; notice?: string };

export async function saveOffer(_prev: SaveState, formData: FormData): Promise<SaveState> {
  await requireAdmin();
  // getAll for the channels, fromEntries for everything else.
  //
  // Object.fromEntries keeps only the LAST value of a repeated key, and a
  // checkbox list is the one control that posts its name more than once — so
  // ticking Instagram AND LinkedIn would have quietly saved LinkedIn alone,
  // and the offer would have granted half of what the admin ticked with
  // nothing anywhere saying so.
  // The Circle section, when the form had one. Without it (Circle is not
  // connected) what is stored still counts for the rule that an offer must
  // give something, and is left untouched by the save.
  //
  // The stored groups are read only where they decide something: for that
  // rule when a courses-only form posts no course, and to tell a change from
  // a re-save when the section was posted. Every other save makes no read.
  const circle = circleFieldsFromForm(formData);
  const offerId = String(formData.get("id") ?? "");
  const bareCourseOffer = formData.get("grantType") === "course" && formData.getAll("courseIds").filter(Boolean).length === 0;
  const storedGroups = offerId && (circle || bareCourseOffer) ? ((await getOffer(offerId))?.circleAccessGroupIds ?? []) : [];
  const parsed = schema.safeParse({
    ...Object.fromEntries(formData),
    circleAccessGroupIds: circle ? circle.circleAccessGroupIds : storedGroups,
    grantChannels: formData.getAll("grantChannels"),
    // A checkbox list too: every ticked course posts its own entry.
    courseIds: formData.getAll("courseIds"),
  });
  if (!parsed.success) {
    // Prefix each problem with the field it came from. A bare "Invalid input"
    // on a form this long tells the admin nothing about where to look.
    return {
      error: parsed.error.issues
        .map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message))
        .join(", "),
    };
  }
  const v = parsed.data;

  // An offer may only sell what its app says it has.
  //
  // The tickboxes are already the app's own, but a form posts whatever it
  // posts — and a saved offer that grants an app "instagram" when the app has
  // no channels sends a field the app cannot read. Dropping rather than
  // refusing: the admin ticked nothing wrong, the list simply changed under an
  // open tab, and failing a whole save over it would be theatre.
  const declared = v.grantAppId ? await appChannels(v.grantAppId) : [];
  v.grantChannels = v.grantChannels.filter((c) => declared.includes(c));

  // Refuse a bump that could only fail when somebody tries to buy it — but
  // only when this save is actually CHOOSING it. The picker (offer-form.tsx)
  // keeps an already-saved bump visible, labelled, even once it stops
  // qualifying (deactivated, or switched to recurring, by an edit to THAT
  // offer) rather than dropping it — so an unrelated save of THIS offer (a
  // headline tweak) posts that same id back unchanged. Re-running the guard
  // against a no-op re-post would turn that unrelated save into a hard
  // failure over a problem it didn't create; comparing against what is
  // already stored lets the unchanged id through while still refusing any
  // save that actually PICKS a new, invalid bump.
  if (v.bumpOfferId) {
    const current = v.id ? await getOffer(v.id) : null;
    if (v.bumpOfferId !== current?.bumpOfferId) {
      const bump = await getOffer(v.bumpOfferId);
      const problem = bumpSlotError(
        bump ? { id: bump.id, billingType: bump.billingType, active: bump.active, currency: bump.currency } : null,
        v.id ?? "",
        v.currency,
      );
      if (!bump) return { error: "That bump offer no longer exists." };
      if (problem) return { error: problem };
    }
  }

  // Same "only re-validate a CHANGED id" shape as the bump above, and for the
  // same reason: the picker keeps an already-saved upsell visible even once it
  // stops qualifying (deactivated by an edit to THAT offer), so an unrelated
  // save of THIS offer re-posts that same id unchanged. Re-running the guard
  // against a no-op re-post would turn that unrelated save into a hard failure
  // over a problem it did not create.
  if (v.upsellOfferId) {
    const current = v.id ? await getOffer(v.id) : null;
    if (v.upsellOfferId !== current?.upsellOfferId) {
      const upsell = await getOffer(v.upsellOfferId);
      const problem = upsellSlotError(
        upsell ? { id: upsell.id, active: upsell.active, currency: upsell.currency } : null,
        v.id ?? "",
        v.currency,
      );
      if (!upsell) return { error: "That upsell offer no longer exists." };
      if (problem) return { error: problem };
    }
  }

  const input: OfferInput = {
    key: v.key,
    name: v.name,
    grantType: v.grantType,
    grantProductId: v.grantProductId,
    grantAppId: v.grantAppId,
    grantEntitlementKey: v.grantEntitlementKey,
    grantChannels: v.grantChannels,
    courseIds: [...new Set(v.courseIds)],
    ...(circle ?? {}),
    prices: v.prices,
    currency: v.currency,
    headline: v.headline,
    description: v.description,
    bullets: v.bullets
      .split("\n")
      .map((b) => b.trim())
      .filter(Boolean),
    imageUrl: v.imageUrl,
    acceptLabel: v.acceptLabel,
    pageAltOfferId: altOfferIdFor(v.pageAltOfferId, v.id),
    // Self and billing/active are already refused above; nothing left to strip.
    bumpOfferId: v.bumpOfferId || null,
    upsellOfferId: v.upsellOfferId || null,
    adEventName: v.adEventName?.trim() || null,
    contentName: v.contentName?.trim() || null,
    homeOrder: v.homeOrder,
    homeStep: v.homeStep,
    showRecentBuyers: v.showRecentBuyers,
    activecampaignTagId: v.activecampaignTagId?.trim() || null,
    activecampaignTrialTagId: v.activecampaignTrialTagId?.trim() || null,
    activecampaignCancelledTagId: v.activecampaignCancelledTagId?.trim() || null,
    activecampaignTermEndedTagId: v.activecampaignTermEndedTagId?.trim() || null,
    otoTemplate: v.otoTemplate,
    otoBody: v.otoBody,
    otoVideoUrl: v.otoVideoUrl,
    otoSections: parseOtoSections({
      problem: v.otoProblem,
      stats: v.otoStats,
      benefits: v.otoBenefits,
      testimonials: v.otoTestimonials,
      comparison: v.otoComparison,
      faq: v.otoFaq,
    }),
    declineLabel: v.declineLabel,
    active: v.active,
  };

  try {
    if (v.id) await updateOffer(v.id, input);
    else await createOffer(input);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Save failed" };
  }

  revalidatePath("/admin/offers");
  revalidatePath("/admin");

  // A new offer goes to the list; an edit stays where it is. Being thrown back
  // to the list after every save meant re-opening the offer to make the next
  // change, and losing which tab you were on.
  if (!v.id) redirect("/admin/offers");
  revalidatePath(`/admin/offers/${v.id}`);
  // Everyone who already holds the offer gains or loses the groups that
  // changed. The five-minute Circle sweep finds them; this only says so.
  if (circle && v.grantType !== "product" && [...storedGroups].sort((a, b) => a - b).join() !== circle.circleAccessGroupIds.join()) {
    const holders = await countCircleHolders("offer", v.id);
    if (holders > 0) {
      return {
        saved: true,
        notice: `Circle access will be updated for the ${holders} ${holders === 1 ? "member who holds" : "members who hold"} this offer. It starts within five minutes and works through them in batches.`,
      };
    }
  }
  return { saved: true };
}

export async function removeOffer(formData: FormData): Promise<void> {
  await requireAdmin();
  const id = formData.get("id");
  if (typeof id === "string" && id) {
    await deleteOffer(id);
    revalidatePath("/admin/offers");
    revalidatePath("/admin");
  }
  redirect("/admin/offers");
}

export type KeyState = { error?: string; saved?: string };

/**
 * Change an offer's public link, from the page builder.
 *
 * Separate from saveOffer because it is reached from a different screen with
 * one field on it. The offer's whole form is not on that page, so posting
 * through saveOffer would mean sending an offer's pricing and grants as hidden
 * inputs in order to rename a URL.
 *
 * Says plainly what it costs, because it cannot be undone by knowing the old
 * value: nothing redirects from the old address, so every link already
 * published — an ad, an email, a DM — is dead the moment this returns.
 */
export async function saveOfferKey(_prev: KeyState, formData: FormData): Promise<KeyState> {
  await requireAdmin();
  const id = formData.get("id");
  const raw = formData.get("key");
  if (typeof id !== "string" || !id) return { error: "Missing offer." };
  if (typeof raw !== "string") return { error: "Missing link." };

  const problem = offerKeyProblem(raw);
  if (problem) return { error: problem };
  const key = raw.trim();

  try {
    await updateOfferKey(id, key);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Could not change the link." };
  }

  revalidatePath(`/admin/offers/${id}`);
  revalidatePath(`/admin/offers/${id}/page-editor`);
  revalidatePath("/admin/offers");
  revalidatePath(`/o/${key}`);
  return { saved: key };
}
