// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * Where the sign-in email's link lands: a page with one button.
 *
 * The link is one-time. If opening it were enough, whatever opened it first
 * would spend it: a mail scanner checking the link, a preview, a second tab.
 * The page spends nothing; pressing the button does (a form post to
 * /auth/callback), and a scanner does not press buttons.
 */
const who = vi.hoisted(() => ({ user: null as null | { id: string; email: string } }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: who.user } }) } }),
}));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));

const { default: Page } = await import("@/app/(store)/auth/confirm/page");
const draw = async (sp: Record<string, string>) => renderToStaticMarkup(await Page({ searchParams: Promise.resolve(sp) }));

beforeEach(() => {
  who.user = null;
});

describe("the sign-in page behind the email's link", () => {
  it("is a form that posts the link's token to the callback, and nothing else", async () => {
    const html = await draw({ token_hash: "pkce_abc", type: "magiclink", next: "/library/book-to-bestseller" });
    expect(html).toMatch(/<form[^>]*method="post"[^>]*action="\/auth\/callback"|<form[^>]*action="\/auth\/callback"[^>]*method="post"/);
    expect(html).toContain('<input type="hidden" name="token_hash" value="pkce_abc"/>');
    expect(html).toContain('<input type="hidden" name="type" value="magiclink"/>');
    expect(html).toContain('<input type="hidden" name="next" value="/library/book-to-bestseller"/>');
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>Sign in<\/button>/);
    // Nothing that presses it for them: a script would be run by a scanner too.
    expect(html).not.toContain("<script");
  });

  it("says where the button leads when it is a password reset", async () => {
    const html = await draw({ token_hash: "pkce_abc", type: "magiclink", next: "/reset/update" });
    expect(html).toMatch(/<button[^>]*>Continue to choose a new password<\/button>/);
  });

  it("carries no address off the site", async () => {
    const html = await draw({ token_hash: "pkce_abc", type: "magiclink", next: "https://evil.example" });
    expect(html).not.toContain("evil.example");
    expect(html).not.toContain('name="next"');
  });

  it("without a token says the link is incomplete and offers a new one", async () => {
    const html = await draw({ next: "/library" });
    expect(html).not.toContain("<form");
    expect(html).toContain("This link is incomplete");
    expect(html).toContain('href="/login?next=%2Flibrary"');
  });

  it("tells someone who is already signed in, and lets them straight through", async () => {
    who.user = { id: "u1", email: "member@example.test" };
    const html = await draw({ token_hash: "pkce_abc", type: "magiclink", next: "/library/book-to-bestseller" });
    expect(html).toContain("You are already signed in as member@example.test");
    expect(html).toContain('href="/library/book-to-bestseller"');
  });
});
