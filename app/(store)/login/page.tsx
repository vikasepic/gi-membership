import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { ownPath } from "@/lib/auth-next";
import { logout } from "@/app/(store)/account/actions";
import { LoginForm } from "./login-form";
import { communityLoginHeading } from "@/lib/community-link";

export const dynamic = "force-dynamic";

/**
 * Log in. The form is login-form.tsx; this decides whether to show it.
 *
 * Someone who is already signed in is told so and shown the way on, instead of
 * a form that asks them to sign in again. On 18 Nov 2026 a member who was
 * signed in the whole time asked for three links in a row, because each one
 * brought them back here to the form and "That link has expired".
 *
 * A panel, not a redirect: pages send people here when they may not see
 * something, and a login page that bounced the signed-in straight back could
 * loop with one of them.
 */
export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const supabase = await createClient();
  const [
    {
      data: { user },
    },
    sp,
  ] = await Promise.all([supabase.auth.getUser(), searchParams]);
  // Arriving from a community link: say which community the sign-in opens.
  if (!user) return <LoginForm heading={await communityLoginHeading(typeof sp.next === "string" ? sp.next : null)} />;

  const next = ownPath(typeof sp.next === "string" ? sp.next : null) ?? "/library";
  return (
    <div className="mx-auto flex max-w-md flex-col gap-5 py-12">
      <span className="kicker text-primary">You&rsquo;re in</span>
      <h1 className="text-3xl leading-tight">You are already signed in</h1>
      <p className="text-muted">
        You are already signed in as {user.email}. There is nothing more to do here.
      </p>
      <div className="flex flex-wrap items-center gap-5 pt-1">
        <Link href={next} className="rounded-full bg-primary px-6 py-3.5 font-medium text-primary-fg transition-colors hover:bg-primary-hover">
          {next === "/library" ? "Go to your library" : "Continue"}
        </Link>
        <form action={logout}>
          <button type="submit" className="text-sm text-muted underline-offset-4 hover:text-fg hover:underline">
            Not you? Sign out
          </button>
        </form>
      </div>
    </div>
  );
}
