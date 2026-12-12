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

describe("the community link in the purchase email", () => {
  const link = "https://grow.example.test/community/founders-2027";
  const withLink = buildPostPurchaseEmail({ firstName: "Ada", products: [{ title: "Founders 2027" }], community: true, communityLink: link });

  it("gives the buyer the link that signs them in and opens the community", () => {
    expect(withLink.text).toContain(`Open it here: ${link}`);
    expect(withLink.html).toContain(`href="${link}"`);
  });

  it("is the plain note without a link", () => {
    expect(mail(true).text).not.toContain("Open it here");
  });
});
