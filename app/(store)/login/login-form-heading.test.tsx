// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/** The login form shows the heading it is given in place of "Welcome back". */
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {} }), useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ auth: {} }) }));

const { LoginForm } = await import("@/app/(store)/login/login-form");

describe("the login form's heading", () => {
  it("is Welcome back by default", () => {
    expect(renderToStaticMarkup(<LoginForm />)).toMatch(/<h1[^>]*>Welcome back<\/h1>/);
  });

  it("is the one it is given", () => {
    const html = renderToStaticMarkup(<LoginForm heading="Sign in to open the Founders 2027 community" />);
    expect(html).toMatch(/<h1[^>]*>Sign in to open the Founders 2027 community<\/h1>/);
    expect(html).not.toContain("Welcome back");
    // The line under it is about the community too, not "your courses and apps".
    expect(html).toContain("It opens the community as soon as you are in.");
    expect(html).not.toContain("Your courses and apps are waiting");
  });

  it("keeps the ordinary line under the ordinary heading", () => {
    expect(renderToStaticMarkup(<LoginForm />)).toContain("Your courses and apps are waiting");
  });
});
