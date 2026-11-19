import { describe, it, expect, vi } from "vitest";

/**
 * Where a magic link lands. The destination rides on the link as `next`, and
 * it has to survive a failed attempt too: a link opened in another browser,
 * or an expired one, bounces back to log in, and the second link asked for
 * from there should still bring the person to the page they were sent.
 */

const auth = vi.hoisted(() => ({ error: null as { message: string } | null, verified: 0, signedIn: false }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      exchangeCodeForSession: async () => ({ error: auth.error }),
      verifyOtp: async () => (auth.verified++, { error: auth.error }),
      getUser: async () => ({ data: { user: auth.signedIn ? { id: "u1", email: "m@x.test" } : null } }),
    },
  }),
}));

const { GET, POST } = await import("@/app/auth/callback/route");
const land = async (query: string) => (await GET(new Request(`https://x.test/auth/callback${query}`))).headers.get("location");
// The button on /auth/confirm: an ordinary form post.
const press = async (fields: Record<string, string>) => {
  const res = await POST(new Request("https://x.test/auth/callback", { method: "POST", body: new URLSearchParams(fields) }));
  return { status: res.status, to: res.headers.get("location") };
};
const NEXT = "next=%2Flibrary%2Fbook-to-bestseller";

describe("the magic link callback", () => {
  it("lands on the page the link was asked for from", async () => {
    auth.error = null;
    expect(await land(`?code=abc&${NEXT}`)).toBe("/library/book-to-bestseller");
  });

  it("falls back to the library, and never leaves the site", async () => {
    auth.error = null;
    expect(await land("?code=abc")).toBe("/library");
    expect(await land("?code=abc&next=%2F%2Fevil.example")).toBe("/library");
    expect(await land("?code=abc&next=https%3A%2F%2Fevil.example")).toBe("/library");
  });

  it("keeps where to go when it bounces back with an error", async () => {
    auth.error = { message: "invalid request: both auth code and code verifier should be non-empty" };
    expect(await land(`?code=abc&${NEXT}`)).toBe(`/login?error=wrong_device&${NEXT}`);
    expect(await land(`?error_code=otp_expired&${NEXT}`)).toBe(`/login?error=link_expired&${NEXT}`);
    expect(await land(`?${NEXT}`)).toBe(`/login?error=missing_link&${NEXT}`);
  });

  describe("the sign-in email's link (token_hash)", () => {
    // What GoTrue was given as the address to come back to: this callback, with `next` on it.
    const cameFrom = (next: string) => encodeURIComponent(`https://x.test/auth/callback?next=${encodeURIComponent(next)}`);

    it("opening it spends nothing: it goes to a page with a button", async () => {
      // A one-time link that signs in on a plain GET is spent by whatever
      // fetches it first, and that is often not the member. On 18 Nov 2026
      // one member's Outlook mail checked each link a second before their
      // browser got there, three times running, and each time they were told
      // it had expired. A scanner does not press a button.
      auth.error = null;
      auth.verified = 0;
      expect(await land(`?token_hash=h&type=magiclink&redirect_to=${cameFrom("/library/book-to-bestseller")}`)).toBe(
        `/auth/confirm?token_hash=h&type=magiclink&${NEXT}`,
      );
      expect(await land("?token_hash=h&type=magiclink")).toBe("/auth/confirm?token_hash=h&type=magiclink");
      expect(auth.verified).toBe(0);
    });

    it("carries where they were going to that page, read off the address GoTrue was given", async () => {
      expect(await land("?token_hash=h&type=magiclink&redirect_to=https://x.test/auth/callback?next=%2Flibrary%2Fbook-to-bestseller")).toBe(
        `/auth/confirm?token_hash=h&type=magiclink&${NEXT}`,
      );
      // A `next` of its own wins.
      expect(await land(`?token_hash=h&type=recovery&next=%2Freset%2Fupdate&redirect_to=${cameFrom("/library")}`)).toBe(
        "/auth/confirm?token_hash=h&type=recovery&next=%2Freset%2Fupdate",
      );
    });

    it("never carries an address off the site", async () => {
      expect(await land(`?token_hash=h&type=magiclink&redirect_to=${cameFrom("//evil.example")}`)).toBe("/auth/confirm?token_hash=h&type=magiclink");
      expect(await land("?token_hash=h&type=magiclink&next=https%3A%2F%2Fevil.example")).toBe("/auth/confirm?token_hash=h&type=magiclink");
      expect(await land("?token_hash=h&type=magiclink&redirect_to=not-a-url")).toBe("/auth/confirm?token_hash=h&type=magiclink");
    });
  });

  describe("pressing the button on that page", () => {
    it("verifies the link once and lands where they were going", async () => {
      auth.error = null;
      auth.verified = 0;
      auth.signedIn = false;
      expect(await press({ token_hash: "h", type: "magiclink", next: "/library/book-to-bestseller" })).toEqual({ status: 303, to: "/library/book-to-bestseller" });
      expect(auth.verified).toBe(1);
    });

    it("falls back to the library, and never leaves the site", async () => {
      auth.error = null;
      expect((await press({ token_hash: "h", type: "magiclink" })).to).toBe("/library");
      expect((await press({ token_hash: "h", type: "magiclink", next: "//evil.example" })).to).toBe("/library");
      expect((await press({ token_hash: "h", type: "magiclink", next: "https://evil.example" })).to).toBe("/library");
    });

    it("a link already used sends them back to ask again, still knowing where they were going", async () => {
      auth.error = { message: "Email link is invalid or has expired" };
      auth.signedIn = false;
      expect(await press({ token_hash: "h", type: "magiclink", next: "/library/book-to-bestseller" })).toEqual({ status: 303, to: `/login?error=link_expired&${NEXT}` });
    });

    it("a link already used by someone who is signed in just lets them through", async () => {
      // A second tap, or a second tab: they are in, so telling them the link
      // expired only sends them round again.
      auth.error = { message: "Email link is invalid or has expired" };
      auth.signedIn = true;
      expect((await press({ token_hash: "h", type: "magiclink", next: "/library/book-to-bestseller" })).to).toBe("/library/book-to-bestseller");
      expect((await press({ token_hash: "h", type: "magiclink" })).to).toBe("/library");
    });

    it("with nothing to verify says the link was incomplete", async () => {
      auth.verified = 0;
      expect((await press({ next: "/library" })).to).toBe("/login?error=missing_link&next=%2Flibrary");
      expect(auth.verified).toBe(0);
    });
  });

  it("adds nothing to an error bounce when there is nowhere to go back to", async () => {
    auth.error = null;
    expect(await land("?error_code=otp_expired")).toBe("/login?error=link_expired");
    expect(await land("?error_code=otp_expired&next=%2F%2Fevil.example")).toBe("/login?error=link_expired");
  });
});
