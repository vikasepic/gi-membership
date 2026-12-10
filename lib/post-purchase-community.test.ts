import { describe, expect, it } from "vitest";
import { buildPostPurchaseEmail, COMMUNITY_NOTE } from "@/lib/post-purchase-email";

/** The purchase email's lines about the community: there when the purchase opens one, and only then. */
const mail = (community?: boolean) => buildPostPurchaseEmail({ firstName: "Ada", products: [{ title: "Founders 2027" }], community });

describe("the purchase email and the community", () => {
  it("says nothing about a community for an ordinary purchase", () => {
    for (const m of [mail(), mail(false)]) {
      expect(m.html).not.toContain("Circle");
      expect(m.text).not.toContain("Circle");
    }
    expect(mail()).toEqual(mail(false));
  });

  it("tells a buyer how to get in, in both the HTML and the plain text", () => {
    const m = mail(true);
    expect(m.text).toContain(COMMUNITY_NOTE);
    expect(m.html).toContain("Open it from your library and you are signed in");
    expect(m.html).toContain("a separate email from Circle");
  });
});
