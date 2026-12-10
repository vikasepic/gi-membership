import "server-only";
import { cache } from "react";
import { createServiceClient } from "@/lib/supabase/server";
import { camelize } from "@/lib/case";
import type { Product, Offer } from "@/lib/types";
import { sortPrices, type OfferPrice } from "@/lib/offer-prices";

// Server-side catalog reads. Uses the service-role client: all reads are in
// RSC/route handlers, and tenant RLS is deferred until a second store exists
// (per plan). One store is seeded; we resolve it by its stable slug.

import { STORE_SLUG } from "@/lib/store-slug";

/**
 * Every column a Product is built from — in ONE place, for the reason the
 * offers list gives below: this one was three hand-written copies too, and a
 * test exists precisely because they had already drifted.
 */
export const PRODUCT_COLUMNS =
  "id, slug, title, tagline, description, type, price_cents, compare_at_cents, currency, media_mode, media_path, media_embed_url, cover_image_url, cover_path, activecampaign_tag_id, activecampaign_abandoned_tag_id, status, bump_offer_id, upsell_offer_id, bump_alt_offer_id, upsell_alt_offer_id, bump_price_ids, upsell_price_ids, is_placeholder, sort_order, home_step, show_recent_buyers, checkout_note, circle_access_group_ids, circle_landing_space, checkout_bullets, ad_event_name, content_name, stripe_product_id_test, stripe_product_id_live, " +
  // The ways to buy, embedded rather than fetched one product at a time —
  // every reader of a product is a reader of its prices, and a second round
  // trip per product on a storefront that lists them all is a query nobody
  // would write on purpose.
  "product_prices(id, label, billing_type, interval, interval_count, trial_days, installments, price_cents, compare_at_cents, sort_order, archived)";

/**
 * A row from `products` with its prices, as a Product.
 *
 * One place, because the prices arrive under `product_prices` and have to be
 * put in order — two readers sorting differently is how a checkout charges the
 * option beside the one that was ticked.
 */
/**
 * One product by id, with its ways to pay.
 *
 * The admin has had this for ever; the money path needs it too — finalizeOrder
 * knows a product id from the intent's metadata and nothing else. Kept here
 * rather than imported from lib/admin.ts, which is a screen's module and pulls
 * in half the editor.
 */
export async function getProductById(id: string): Promise<Product | null> {
  const db = createServiceClient();
  const { data } = await db.from("products").select(PRODUCT_COLUMNS).eq("id", id).maybeSingle();
  return data ? hydrateProduct(data) : null;
}

export function hydrateProduct(row: unknown): Product {
  const p = camelize<Product & { productPrices?: (OfferPrice & { sortOrder?: number })[] }>(row);
  return { ...p, prices: sortPrices(p.productPrices ?? []) };
}

/**
 * Every column an Offer is built from — in ONE place.
 *
 * It was three: here, in lib/admin.ts and in lib/library.ts. They had already
 * drifted — the library's copy was missing page_alt_offer_id and two of the
 * lifecycle tag ids, so an offer loaded for a member was quietly a different
 * shape from the same offer loaded for the storefront. Three hand-written lists
 * of thirty-eight columns cannot stay equal, and the one that falls behind is
 * the one nobody reads.
 */
export const OFFER_COLUMNS =
  "id, key, name, updated_at, ad_event_name, content_name, home_order, home_step, show_recent_buyers, grant_type, grant_product_id, grant_app_id, grant_entitlement_key, grant_channels, circle_access_group_ids, circle_landing_space, page_alt_offer_id, page_price_ids, bump_offer_id, bump_price_ids, upsell_offer_id, upsell_price_ids, billing_type, interval, interval_count, trial_days, price_cents, compare_at_cents, currency, headline, description, bullets, image_url, accept_label, decline_label, active, activecampaign_tag_id, activecampaign_trial_tag_id, activecampaign_cancelled_tag_id, activecampaign_term_ended_tag_id, bump_headline, bump_description, bump_banner, bump_bullets, bump_note, bump_accent, oto_template, oto_body, oto_video_url, oto_sections, oto_page, stripe_product_id_test, stripe_product_id_live, " +
  // The ways to pay, embedded rather than fetched one offer at a time: every
  // reader of an offer is a reader of its prices, and a second round trip per
  // offer on a storefront that lists them all is a query nobody would write on
  // purpose. camelize already recurses into nested arrays.
  "offer_prices(id, label, billing_type, interval, interval_count, trial_days, installments, price_cents, first_payment_cents, access_ends_with_term, access_months, compare_at_cents, sort_order, archived)";

/**
 * A row from `offers` with its prices, as an Offer.
 *
 * One place, because the prices arrive under `offer_prices` and have to be put
 * in order — and two readers sorting differently is how a checkout charges the
 * option beside the one that was ticked.
 */
export function hydrateOffer(row: unknown): Offer {
  const o = camelize<Offer & { offerPrices?: (OfferPrice & { sortOrder?: number })[] }>(row);
  // Never undefined downstream. A row read before 0058 ran, or through a
  // select that did not ask for the column, would otherwise hand `undefined`
  // to code that maps over it — on the provision call, which is the one that
  // decides what somebody who has paid can actually open.
  const prices = sortPrices(o.offerPrices ?? []);
  // The offer's own price columns mirror its headline price through a
  // trigger; `installments` has no column, so it is mirrored here. Without
  // this a plan bought with no explicit choice (the library's one-tap, a
  // bump) would bill as an open-ended subscription.
  const headline = prices.find((p) => !p.archived) ?? prices[0];
  return {
    ...o,
    grantChannels: o.grantChannels ?? [],
    prices,
    installments: headline?.installments ?? null,
    // The same mirror, for the same reason: a term bought with no explicit
    // choice must still take its first payment and still end.
    firstPaymentCents: headline?.firstPaymentCents ?? null,
    accessEndsWithTerm: headline?.accessEndsWithTerm === true,
    accessMonths: headline?.accessMonths ?? null,
  };
}

// Memoised per request: nearly every read in the app resolves the store first,
// so a single page render was asking for the same row a dozen times.
export const getStoreId = cache(async (): Promise<string> => {
  const db = createServiceClient();
  const { data, error } = await db
    .from("stores")
    .select("id")
    .eq("slug", STORE_SLUG)
    .single();
  if (error || !data) throw new Error(`store '${STORE_SLUG}' not found: ${error?.message}`);
  return data.id as string;
});

/**
 * The trading name, for anywhere a human reads it outside our own pages —
 * chiefly the Stripe charge description, which is what shows up on a card
 * statement. Read rather than hardcoded so renaming the store in settings
 * cannot leave old wording on new charges.
 */
export async function getStoreName(): Promise<string> {
  const db = createServiceClient();
  const { data } = await db.from("stores").select("name").eq("slug", STORE_SLUG).single();
  return (data?.name as string) || "Greater Inside";
}

export async function listPublishedProducts(): Promise<Product[]> {
  const db = createServiceClient();
  const { data, error } = await db
    .from("products")
    .select(PRODUCT_COLUMNS)
    .eq("store_id", await getStoreId())
    .eq("status", "published")
    .order("sort_order", { ascending: true })
    .order("created_at", { ascending: true });
  if (error) throw new Error(`listPublishedProducts: ${error.message}`);
  return (data ?? []).map(hydrateProduct);
}

export async function getProductBySlug(slug: string): Promise<Product | null> {
  const db = createServiceClient();
  const { data, error } = await db
    .from("products")
    .select(PRODUCT_COLUMNS)
    .eq("store_id", await getStoreId())
    .eq("slug", slug)
    .maybeSingle();
  if (error) throw new Error(`getProductBySlug: ${error.message}`);
  return data ? hydrateProduct(data) : null;
}

export async function getOffer(id: string): Promise<Offer | null> {
  const db = createServiceClient();
  const { data, error } = await db.from("offers").select(OFFER_COLUMNS).eq("id", id).maybeSingle();
  if (error) throw new Error(`getOffer: ${error.message}`);
  return data ? hydrateOffer(data) : null;
}

/** By its slug, for the offer's own public sales page at /o/[key]. */
/**
 * The active offer that grants an app, if any.
 *
 * An internal app's page sends a member who does not own it here — to the
 * page that sells it. That page is a row to look up, not a URL to build from
 * the app's key: in production the Micro-Product Builder is sold at
 * /o/the-micro-product-builder, and guessing /o/micro-product-builder landed
 * every non-owner on the 404 page. Earliest first when several sell it, the
 * same rule getStandingOffer settled on so two reads cannot disagree.
 */
export async function offerSellingApp(appId: string): Promise<{ key: string } | null> {
  const db = createServiceClient();
  const { data, error } = await db
    .from("offers")
    .select("key")
    .eq("store_id", await getStoreId())
    .eq("grant_app_id", appId)
    .eq("active", true)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(1);
  if (error) throw new Error(`offerSellingApp: ${error.message}`);
  const row = data?.[0];
  return row ? { key: row.key as string } : null;
}

export async function getOfferByKey(key: string): Promise<Offer | null> {
  const db = createServiceClient();
  const { data, error } = await db
    .from("offers")
    .select(OFFER_COLUMNS)
    .eq("store_id", await getStoreId())
    .eq("key", key)
    .maybeSingle();
  if (error) throw new Error(`getOfferByKey: ${error.message}`);
  return data ? hydrateOffer(data) : null;
}

/**
 * Active recurring offers, for the storefront to present in their own right
 * rather than only as a checkout bump. A subscription is the most valuable
 * thing this store sells and was previously invisible until someone was already
 * buying something else.
 */
/**
 * The offers the storefront shows, in the order the admin put them.
 *
 * It used to be every active RECURRING offer, cheapest first — a rule nothing
 * could change. Splitting Content Engine into three channel offers put all
 * three on the storefront the day they went active, and a one-time offer could
 * never appear however much it belonged there. Placement is `home_order` now:
 * null means not shown, and billing type decides nothing.
 *
 * Ordered by id as well as by the number, so two offers sharing a position
 * cannot swap places between two reads of the same page.
 */
/** Every offer that can be bought, by name. For the sitemap and llms.txt. */
export async function listActiveOffers(): Promise<Offer[]> {
  const db = createServiceClient();
  const { data, error } = await db
    .from("offers")
    .select(OFFER_COLUMNS)
    .eq("active", true)
    .order("name", { ascending: true })
    .order("id", { ascending: true });
  if (error) throw new Error(`listActiveOffers: ${error.message}`);
  return (data ?? []).map(hydrateOffer);
}

export async function listHomeOffers(): Promise<Offer[]> {
  const db = createServiceClient();
  const { data, error } = await db
    .from("offers")
    .select(OFFER_COLUMNS)
    .eq("active", true)
    .not("home_order", "is", null)
    .order("home_order", { ascending: true })
    .order("id", { ascending: true });
  if (error) throw new Error(`listHomeOffers: ${error.message}`);
  return (data ?? []).map(hydrateOffer);
}
