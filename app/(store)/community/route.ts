import { viewer } from "@/lib/view-as";
import { communityTarget } from "@/lib/circle-sync";
import { communityUrl, memberToken } from "@/lib/circle";
import { messageOf, recordError } from "@/lib/errors";

/**
 * "Open the community", from a product's library card.
 *
 * The store asks Circle for a one-hour ticket for this member and sends the
 * browser to Circle's cookie address, which signs them in. The ticket rides
 * in the address because that is the method Circle documents; it is made on
 * the click, spent within the second and never stored or logged, and the
 * response says not to cache it. (It also asks for no referrer; the site's
 * own header replaces that with origin-only, which carries no ticket either:
 * the ticket is in where the browser is going, not where it came from.)
 *
 * `p` (a product) or `o` (an offer) only picks among what the member holds.
 * Where the link lands is read from that row, never from the address. A relative Location for our own
 * pages: behind the proxy `req.url` is the container's.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(req: Request) {
  const go = (location: string) =>
    new Response(null, { status: 303, headers: { Location: location, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });

  // A browser or framework fetching ahead of a click gets nothing: a ticket
  // is only made for a press.
  const h = req.headers;
  if (h.has("next-router-prefetch") || /prefetch/i.test(`${h.get("purpose") ?? ""} ${h.get("sec-purpose") ?? ""}`)) return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });

  const query = new URL(req.url).searchParams;
  const id = (name: string) => {
    const v = query.get(name);
    return v && UUID.test(v) ? v : null;
  };
  const productId = id("p");
  const offerId = productId ? null : id("o");
  const back = productId ? `/community?p=${productId}` : offerId ? `/community?o=${offerId}` : "/community";

  const user = await viewer();
  if (!user) return go(`/login?next=${encodeURIComponent(back)}`);
  // An admin standing in for a member is never signed into Circle as them.
  if (user.viewingAs) return go("/library?offer=viewing_as");

  const target = await communityTarget(user.id, { productId, offerId });
  const base = communityUrl();
  if (!target || !base) return go("/library");

  try {
    const ticket = await memberToken(target.memberId);
    const landing = target.landing ? `&redirect_path=${encodeURIComponent(`/c/${target.landing}`)}` : "";
    return go(`${base}/session/cookies?access_token=${encodeURIComponent(ticket)}${landing}`);
  } catch (e) {
    // Circle's own login takes over. The member still gets in, with their
    // Circle password; the failure is on the Errors page, without the ticket.
    await recordError({ source: "circle", message: `Could not sign the member into the community: ${messageOf(e)}`, context: { userId: user.id } });
    return go(base);
  }
}
