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
 * response says not to cache it or pass it on as a referrer.
 *
 * `p` only picks which owned product. Where the link lands is read from that
 * product's row, never from the address. A relative Location for our own
 * pages: behind the proxy `req.url` is the container's.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(req: Request) {
  const go = (location: string) =>
    new Response(null, { status: 303, headers: { Location: location, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });

  const asked = new URL(req.url).searchParams.get("p");
  const productId = asked && UUID.test(asked) ? asked : null;

  const user = await viewer();
  if (!user) return go(`/login?next=${encodeURIComponent(productId ? `/community?p=${productId}` : "/community")}`);
  // An admin standing in for a member is never signed into Circle as them.
  if (user.viewingAs) return go("/library?offer=viewing_as");

  const target = await communityTarget(user.id, productId);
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
