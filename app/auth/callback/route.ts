import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { signInDestination } from "@/lib/auth-next";

export const dynamic = "force-dynamic";

// Where email auth links land: magic link, and anything else GoTrue redirects
// back to us. Establishing the session server-side means the cookie is set by
// the time the next page renders — no flash of a logged-out shell.
//
// Two shapes are handled because GoTrue sends different ones depending on the
// email template:
//
//   ?code=…                  PKCE. What supabase-js sends by default. Requires
//                            the code verifier cookie from the SAME browser
//                            that asked for the link.
//   ?token_hash=…&type=…     What the sign-in email has sent since 18 Nov 2026
//                            (lib/auth-email.ts). Verified on the server, so
//                            it works in whichever browser opens it. But NOT
//                            on this GET: opening it goes to /auth/confirm, a
//                            page with one button, and pressing the button
//                            posts back here (POST below), which verifies.
//
// A one-time link that signs in on a plain GET is spent by whatever fetches it
// first. Mail scanners fetch links (one member's Outlook mail did, a second
// before their browser, three times running on 18 Nov 2026), and so do
// previews and second tabs. None of them press a button.
//
// ?code= stays for links already in inboxes and for anything GoTrue still
// sends that way.
export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const tokenHash = url.searchParams.get("token_hash");
  const type = url.searchParams.get("type");

  // Only ever redirect somewhere on our own site — `next` arrives from a URL,
  // and an open redirect here would hand a live session to another origin.
  const ownPage = signInDestination((k) => url.searchParams.get(k));
  const next = ownPage ?? "/library";
  // A failed link sends them back to log in, still carrying where they were
  // going, so the next link they ask for from there lands on it too.
  const back = ownPage ? `&next=${encodeURIComponent(ownPage)}` : "";

  // GoTrue redirects HERE with an error when the link itself is bad — a reused
  // or expired one arrives as error_code=otp_expired. Without this the request
  // falls through to "missing_link" and tells someone their link was incomplete
  // when in fact they had already used it.
  const errorCode = url.searchParams.get("error_code");
  if (errorCode) {
    return go(`/login?error=${encodeURIComponent(errorCode === "otp_expired" ? "link_expired" : errorCode)}${back}`);
  }

  const supabase = await createClient();

  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    return go(error ? `/login?error=${encodeURIComponent(reason(error.message))}${back}` : next);
  }

  if (tokenHash && type) {
    // Nothing is verified here. See the note at the top.
    const q = new URLSearchParams({ token_hash: tokenHash, type });
    if (ownPage) q.set("next", ownPage);
    return go(`/auth/confirm?${q}`);
  }

  return go(`/login?error=missing_link${back}`);
}

/**
 * The button on /auth/confirm. An ordinary form post, so it works with no
 * JavaScript, and 303 so the browser follows with a GET.
 *
 * No CSRF token: the only thing this does is sign in whoever holds the
 * one-time token in the form, which is what the token is.
 */
export async function POST(request: Request) {
  const form = await request.formData();
  const field = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" ? v : null;
  };
  const ownPage = signInDestination(field);
  const next = ownPage ?? "/library";
  const back = ownPage ? `&next=${encodeURIComponent(ownPage)}` : "";
  const tokenHash = field("token_hash");
  const type = field("type");
  if (!tokenHash || !type) return go(`/login?error=missing_link${back}`, 303);

  const supabase = await createClient();
  const { error } = await supabase.auth.verifyOtp({
    type: type as "magiclink" | "email" | "recovery" | "invite" | "signup" | "email_change",
    token_hash: tokenHash,
  });
  if (!error) return go(next, 303);

  // The link is spent, but this browser may be the one that spent it: a second
  // press, a second tab. They are in, so they go on. Telling them it expired
  // only sends them round again.
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return go(user ? next : `/login?error=${encodeURIComponent(reason(error.message))}${back}`, 303);
}

// Redirect to a path, never an absolute URL.
//
// Behind the production proxy, `request.url` carries the container's internal
// host, so building an absolute URL from its origin sent people to
// https://0.0.0.0:3000/… — the session was created and then the browser landed
// nowhere. A relative Location is resolved by the browser against the address it
// actually requested, which is right in every environment and, unlike
// reconstructing the origin from X-Forwarded-* headers, trusts nothing a client
// can spoof.
function go(path: string, status: 303 | 307 = 307): NextResponse {
  return new NextResponse(null, { status, headers: { Location: path } });
}

// GoTrue's messages are accurate but unhelpful to a reader ("both auth code and
// code verifier should be non-empty"). Map the ones people actually hit; pass
// anything else through so a real fault stays diagnosable.
function reason(message: string): string {
  const m = message.toLowerCase();
  if (m.includes("code verifier")) return "wrong_device";
  if (m.includes("expired") || m.includes("invalid")) return "link_expired";
  return message;
}
