import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { signInDestination } from "@/lib/auth-next";
import { NOINDEX } from "@/lib/seo";

export const dynamic = "force-dynamic";
export const metadata = NOINDEX;

/**
 * Where the sign-in email's link lands: one button.
 *
 * Opening this page spends nothing. The link in the email is one-time, and if
 * opening it were enough, whatever opened it first would use it up: a mail
 * scanner checking the link before the member's browser gets there, a
 * preview, a second tab. Pressing the button posts the token to
 * /auth/callback, which verifies it and signs this browser in.
 *
 * No script presses it for them. A scanner runs scripts too.
 */
export default async function ConfirmSignInPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : null);
  const tokenHash = one("token_hash");
  const type = one("type");
  const next = signInDestination(one);

  if (!tokenHash || !type) {
    return (
      <div className="mx-auto flex max-w-md flex-col gap-5 py-12">
        <h1 className="text-3xl leading-tight">This link is incomplete</h1>
        <p className="text-muted">Part of the address is missing, which can happen when a link is copied by hand. Ask for a new one and it will work.</p>
        <Link href={next ? `/login?next=${encodeURIComponent(next)}` : "/login"} className="w-fit rounded-full bg-primary px-6 py-3.5 font-medium text-primary-fg transition-colors hover:bg-primary-hover">
          Get a new link
        </Link>
      </div>
    );
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const reset = next === "/reset/update";

  return (
    <div className="mx-auto flex max-w-md flex-col gap-5 py-12">
      <span className="kicker text-primary">One more tap</span>
      <h1 className="text-3xl leading-tight">{reset ? "Choose a new password" : "Sign in to Greater Inside"}</h1>
      <p className="text-muted">
        {reset ? "Press the button and you will be signed in and taken to set your new password." : "Press the button and you are in. This keeps your link safe until it is really you opening it."}
      </p>
      <form method="post" action="/auth/callback" className="pt-1">
        <input type="hidden" name="token_hash" value={tokenHash} />
        <input type="hidden" name="type" value={type} />
        {next && <input type="hidden" name="next" value={next} />}
        <button type="submit" className="rounded-full bg-primary px-6 py-3.5 font-medium text-primary-fg transition-colors hover:bg-primary-hover">
          {reset ? "Continue to choose a new password" : "Sign in"}
        </button>
      </form>
      {user && (
        <p className="rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm text-muted">
          You are already signed in as {user.email}.{" "}
          <Link href={next ?? "/library"} className="text-primary hover:underline">
            {reset ? "Go on to your new password" : "Go straight in"}
          </Link>
        </p>
      )}
    </div>
  );
}
