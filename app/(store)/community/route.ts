import { openCommunity } from "@/lib/community-open";

/**
 * "Open the community", from a library banner: `?p=` a product id or `?o=` an
 * offer id. See lib/community-open.ts. The readable link for emails is
 * /community/{key} (the route beside this one).
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(req: Request) {
  const query = new URL(req.url).searchParams;
  const id = (name: string) => {
    const v = query.get(name);
    return v && UUID.test(v) ? v : null;
  };
  const productId = id("p");
  const offerId = productId ? null : id("o");
  const back = productId ? `/community?p=${productId}` : offerId ? `/community?o=${offerId}` : "/community";
  return openCommunity(req, { productId, offerId }, back);
}
