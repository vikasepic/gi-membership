import "server-only";
import { createServiceClient } from "@/lib/supabase/server";
import { getOffer, getOfferByKey, getProductById, getProductBySlug, getStoreId } from "@/lib/store";
import { siteUrl } from "@/lib/env";

// The readable community link: /community/{offer key or product slug}, for
// emails. It resolves to the offer or product, then opens the community as
// /community does (lib/community-open.ts).

/** What a community link names. `key` is the offer's key or the product's slug. */
export type CommunityRef = { kind: "product" | "offer"; id: string; name: string; key: string };

/** A key read off a URL is a whitelist, never a parse. */
const KEY = /^[a-z0-9][a-z0-9-]{0,99}$/;

const hasGroups = (v: unknown) => Array.isArray(v) && v.length > 0;

/**
 * The offer or product a key names, if it opens a community. An offer wins a
 * word it shares with a product. An offer that gives a product opens nothing
 * of its own (its product does), so it does not resolve.
 */
export async function resolveCommunityKey(key: string): Promise<CommunityRef | null> {
  if (!KEY.test(key)) return null;
  // A store that cannot be read resolves nothing: the link goes to the
  // library and the login page shows its ordinary heading, never an error.
  try {
    const offer = await getOfferByKey(key);
    if (offer) {
      return offer.grantType !== "product" && hasGroups(offer.circleAccessGroupIds) ? { kind: "offer", id: offer.id, name: offer.name, key } : null;
    }
    const product = await getProductBySlug(key);
    return product && hasGroups(product.circleAccessGroupIds) ? { kind: "product", id: product.id, name: product.title, key } : null;
  } catch (e) {
    console.error("[community-link] could not resolve a community key:", e instanceof Error ? e.message : e);
    return null;
  }
}

/**
 * The path that opens this offer or product's community. A product whose slug
 * an offer also uses as its key gets the id link instead: the readable one
 * would open the offer.
 */
export async function communityPath(ref: Pick<CommunityRef, "kind" | "key" | "id">): Promise<string> {
  if (ref.kind === "offer") return `/community/${ref.key}`;
  const { data } = await createServiceClient().from("offers").select("id").eq("store_id", await getStoreId()).eq("key", ref.key).maybeSingle();
  return data ? `/community?p=${ref.id}` : `/community/${ref.key}`;
}

/** The same, as an address to paste into an email. */
export function communityLinkUrl(path: string): string {
  return `${siteUrl()}${path}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The login page's heading when the sign-in returns to a community link:
 * "Sign in to open the {name} community". Null for any other address, and
 * for a community link that names nothing that opens one.
 */
export async function communityLoginHeading(next: string | null): Promise<string | null> {
  if (!next?.startsWith("/community")) return null;
  let url: URL;
  try {
    url = new URL(next, "https://x.invalid");
  } catch {
    return null;
  }
  let name: string | null = null;
  const key = /^\/community\/([^/]+)$/.exec(url.pathname)?.[1];
  if (key) name = (await resolveCommunityKey(key))?.name ?? null;
  else if (url.pathname === "/community") {
    const o = url.searchParams.get("o");
    const p = url.searchParams.get("p");
    try {
      if (o && UUID.test(o)) {
        const offer = await getOffer(o);
        name = offer && offer.grantType !== "product" && hasGroups(offer.circleAccessGroupIds) ? offer.name : null;
      } else if (p && UUID.test(p)) {
        const product = await getProductById(p);
        name = product && hasGroups(product.circleAccessGroupIds) ? product.title : null;
      }
    } catch {
      name = null;
    }
  }
  return name ? `Sign in to open the ${name} community` : null;
}

