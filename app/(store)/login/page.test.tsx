// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * The login page for someone who is already signed in.
 *
 * It used to show the form regardless. On 18 Nov 2026 a member who was signed
 * in the whole time asked for three links in a row, because each one brought
 * them back to this form with "That link has expired". Now it says they are
 * in and where to go. It does not redirect them by itself: a page that sends
 * people here could then loop.
 */
const who = vi.hoisted(() => ({ user: null as null | { id: string; email: string } }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: who.user } }) } }),
}));
vi.mock("@/app/(store)/login/login-form", () => ({ LoginForm: ({ heading }: { heading?: string | null }) => <form data-login-form="">{heading ?? "Welcome back"}</form> }));
const names = vi.hoisted(() => ({ heading: vi.fn(async (next: string | null) => (next === "/community/founders-2027" ? "Sign in to open the Founders 2027 community" : null)) }));
vi.mock("@/lib/community-link", () => ({ communityLoginHeading: names.heading }));
vi.mock("@/app/(store)/account/actions", () => ({ logout: async () => {} }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));

const { default: Page } = await import("@/app/(store)/login/page");
const draw = async (sp: Record<string, string> = {}) => renderToStaticMarkup(await Page({ searchParams: Promise.resolve(sp) }));

beforeEach(() => {
  who.user = null;
});

describe("the login page", () => {
  it("shows the form to someone who is signed out", async () => {
    const html = await draw();
    expect(html).toContain("data-login-form");
    expect(html).not.toContain("already signed in");
  });

  it("tells someone who is signed in, with the way on, and no form to send them round again", async () => {
    who.user = { id: "u1", email: "member@example.test" };
    const html = await draw({ error: "link_expired", next: "/library/book-to-bestseller" });
    expect(html).toContain("You are already signed in as member@example.test");
    expect(html).toContain('href="/library/book-to-bestseller"');
    expect(html).not.toContain("data-login-form");
    // Not the scare: they are in, whatever happened to the link.
    expect(html).not.toContain("expired");
    expect(html).toContain("Sign out");
  });

  it("sends a signed-in person to the library when there is nowhere else, never off the site", async () => {
    who.user = { id: "u1", email: "member@example.test" };
    expect(await draw()).toContain('href="/library"');
    const html = await draw({ next: "//evil.example" });
    expect(html).toContain('href="/library"');
    expect(html).not.toContain("evil.example");
  });
});

describe("arriving from a community link", () => {
  it("names the community the sign-in will open", async () => {
    const html = await draw({ next: "/community/founders-2027" });
    expect(html).toContain("Sign in to open the Founders 2027 community");
    expect(names.heading).toHaveBeenCalledWith("/community/founders-2027");
  });

  it("is the ordinary login for a link it cannot resolve, and for no link", async () => {
    expect(await draw({ next: "/community/nope" })).toContain("Welcome back");
    expect(await draw()).toContain("Welcome back");
    expect(await draw({ next: "/community/nope" })).not.toContain("undefined");
  });
});
