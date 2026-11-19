/**
 * Where someone signing in was going, as a path on this site, or null.
 *
 * It arrives from a URL or a form, so it is read as a whitelist: a path of
 * ours or nothing. An open redirect on a sign-in would hand a live session to
 * another origin.
 *
 * Two places it can ride. `next` directly. Or inside `redirect_to`, the
 * address the login page gave the auth server (this site's callback with
 * `next` on it), which is all the sign-in email's template can carry
 * (lib/auth-email.ts). Only that address's `next` is read. The address
 * itself is never gone to.
 */
export function ownPath(path: string | null | undefined): string | null {
  return path && path.startsWith("/") && !path.startsWith("//") ? path : null;
}

export function signInDestination(get: (key: string) => string | null | undefined): string | null {
  const direct = ownPath(get("next"));
  if (direct) return direct;
  try {
    return ownPath(new URL(get("redirect_to") ?? "").searchParams.get("next"));
  } catch {
    return null;
  }
}
