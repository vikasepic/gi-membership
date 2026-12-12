import { resolveCommunityKey } from "@/lib/community-link";
import { isPrefetch, openCommunity } from "@/lib/community-open";

/**
 * The readable community link, for emails: /community/{offer key or product
 * slug}. Clicked signed out, the sign-in returns here, so the readable address
 * is what rides through the magic link. An unknown key goes to the library.
 */
export async function GET(req: Request, ctx: { params: Promise<{ key: string }> }) {
  if (isPrefetch(req)) return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  const { key } = await ctx.params;
  const ref = await resolveCommunityKey(key);
  if (!ref) return new Response(null, { status: 303, headers: { Location: "/library", "Cache-Control": "no-store" } });
  return openCommunity(req, ref.kind === "offer" ? { offerId: ref.id } : { productId: ref.id }, `/community/${ref.key}`);
}
