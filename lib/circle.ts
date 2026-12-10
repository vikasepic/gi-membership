import "server-only";

// The Circle community, as this store talks to it.
//
// Two tokens that are not interchangeable: "Admin V2" finds and creates
// members and puts them in and out of access groups; "Headless Auth" only
// issues a one-hour sign-in ticket for a member. Unset means switched off:
// every caller checks `circleEnabled()` first, so local, CI and a store with
// no community make no call at all.
//
// This file never deletes, deactivates or bans a member, and has no function
// that could. Removing a member from Circle also cancels the subscriptions
// Circle bills them for, and most of this community's revenue is billed there.
// See docs/superpowers/specs/2026-12-09-circle-access-design.md.

const ADMIN_BASE = "https://app.circle.so/api/admin/v2";
const HEADLESS_AUTH = "https://app.circle.so/api/v1/headless/auth_token";
const TIMEOUT_MS = 8000;

const env = (name: string) => process.env[name]?.trim() || null;

/** Whether the store may change anything in Circle. Unset = silently disabled. */
export function circleEnabled(): boolean {
  return env("CIRCLE_ADMIN_TOKEN") !== null;
}

/** The community's own web address, no trailing slash. Null when not configured. */
export function communityUrl(): string | null {
  return env("CIRCLE_COMMUNITY_URL")?.replace(/\/+$/, "") ?? null;
}

export class CircleError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** Circle's own words, when it gave any. */
    readonly said: string | null = null,
  ) {
    super(message);
  }
}

/**
 * Whether Circle is saying the member itself no longer exists (removed in
 * Circle by its staff), as against the group being gone or the member simply
 * not being in it.
 */
export function memberGone(e: unknown): boolean {
  return e instanceof CircleError && e.status === 404 && (e.said === "Missing record: user" || e.said === "Missing record: community member");
}

type Answer = { status: number; body: Record<string, unknown> };

async function call(url: string, token: string, method: string, body?: unknown): Promise<Answer> {
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  let parsed: unknown = null;
  try {
    parsed = await res.json();
  } catch {
    // An empty or non-JSON body is an answer too; the status says which.
  }
  return { status: res.status, body: parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {} };
}

async function admin(method: string, path: string, body?: unknown): Promise<Answer> {
  const token = env("CIRCLE_ADMIN_TOKEN");
  if (!token) throw new CircleError(0, "Circle is not configured");
  return call(`${ADMIN_BASE}${path}`, token, method, body);
}

/** Never the token, never the body it was sent: only what Circle said back. */
function failed(what: string, a: Answer): CircleError {
  const said = typeof a.body.message === "string" ? a.body.message : null;
  return new CircleError(a.status, `Circle ${what} failed (${a.status})${said ? `: ${said}` : ""}`, said);
}

const ok = (a: Answer) => a.status >= 200 && a.status < 300;

/**
 * The Circle member for an email, made if there is none.
 *
 * The search comes first because the create call overwrites the name of a
 * member who already exists. Found means nothing about them is changed. A
 * search that fails is not "nobody": it throws, so nothing is created on a
 * guess. A new member gets Circle's own invitation email, which is how they
 * set a password for Circle's app.
 */
export async function ensureMember(email: string, name: string): Promise<number> {
  const found = await admin("GET", `/community_members/search?email=${encodeURIComponent(email)}`);
  if (ok(found) && typeof found.body.id === "number") return found.body.id;
  if (found.status !== 404) throw failed("member search", found);
  const made = await admin("POST", "/community_members", { email, name, skip_invitation: false });
  const member = made.body.community_member as { id?: unknown } | undefined;
  if (!ok(made) || typeof member?.id !== "number") throw failed("member create", made);
  return member.id;
}

/** The Circle member for an email, or null. Changes nothing. */
export async function findMember(email: string): Promise<{ id: number; email: string } | null> {
  const found = await admin("GET", `/community_members/search?email=${encodeURIComponent(email)}`);
  if (ok(found) && typeof found.body.id === "number") return { id: found.body.id, email: String(found.body.email ?? email) };
  if (found.status === 404) return null;
  throw failed("member search", found);
}

type Row = { id?: unknown; name?: unknown; slug?: unknown; status?: unknown };

/** Every page of a list call. Circle caps a page at 100. */
async function pages(path: string, what: string): Promise<Row[]> {
  const out: Row[] = [];
  for (let page = 1; page <= 20; page++) {
    const a = await admin("GET", `${path}${path.includes("?") ? "&" : "?"}per_page=100${page > 1 ? `&page=${page}` : ""}`);
    if (!ok(a)) throw failed(what, a);
    out.push(...((a.body.records as Row[] | undefined) ?? []));
    if (a.body.has_next_page !== true) break;
  }
  return out;
}

/** The access groups a member is in now, however they came to be in them. */
export async function memberGroupIds(memberId: number): Promise<number[]> {
  return (await pages(`/community_members/${memberId}/access_groups`, "member groups")).flatMap((r) => (typeof r.id === "number" ? [r.id] : []));
}

export async function addToGroup(groupId: number, memberId: number): Promise<void> {
  const a = await admin("POST", `/access_groups/${groupId}/community_members`, { community_member_id: memberId });
  if (!ok(a)) throw failed(`add to group ${groupId}`, a);
}

/**
 * Take a member out of one group. A 404 is the job already done: they are
 * not in it, or the group or the member is gone.
 */
export async function removeFromGroup(groupId: number, memberId: number): Promise<void> {
  const a = await admin("DELETE", `/access_groups/${groupId}/community_members?community_member_id=${memberId}`);
  if (!ok(a) && a.status !== 404) throw failed(`remove from group ${groupId}`, a);
}

/** Circle's active access groups, for the product editor's tick boxes. */
export async function listAccessGroups(): Promise<{ id: number; name: string }[]> {
  return (await pages("/access_groups", "access groups")).flatMap((r) =>
    typeof r.id === "number" && r.status !== "archived" ? [{ id: r.id, name: String(r.name ?? r.id) }] : [],
  );
}

/** Circle's spaces, for choosing where the community link lands. */
export async function listSpaces(): Promise<{ slug: string; name: string }[]> {
  return (await pages("/spaces", "spaces")).flatMap((r) => (typeof r.slug === "string" && r.slug ? [{ slug: r.slug, name: String(r.name ?? r.slug) }] : []));
}

/**
 * A one-hour sign-in ticket for one member, from the Headless Auth token.
 * The caller spends it within the second and never logs or stores it.
 */
export async function memberToken(memberId: number): Promise<string> {
  const token = env("CIRCLE_HEADLESS_TOKEN");
  if (!token) throw new CircleError(0, "Circle sign-in is not configured");
  const a = await call(HEADLESS_AUTH, token, "POST", { community_member_id: memberId });
  if (!ok(a) || typeof a.body.access_token !== "string") throw failed("sign-in ticket", { status: a.status, body: { message: a.body.message } });
  return a.body.access_token;
}

/** What the product editor needs from Circle. `reachable: false` keeps what is stored and says so. */
export type CircleChoices = { reachable: boolean; groups: { id: number; name: string }[]; spaces: { slug: string; name: string }[] };

/** Null when Circle is not configured: the editor then shows no Circle section at all. */
export async function circleChoices(): Promise<CircleChoices | null> {
  if (!circleEnabled()) return null;
  try {
    const [groups, spaces] = await Promise.all([listAccessGroups(), listSpaces()]);
    return { reachable: true, groups, spaces };
  } catch (e) {
    console.error("[circle] could not list groups and spaces for the editor:", e instanceof Error ? e.message : e);
    return { reachable: false, groups: [], spaces: [] };
  }
}

/**
 * The Circle fields of the product form, or undefined when the form had no
 * Circle section (Circle not configured), so the save leaves the columns be.
 * Ids are whole positive numbers; the landing space is a slug or nothing.
 */
export function circleFieldsFromForm(form: FormData): { circleAccessGroupIds: number[]; circleLandingSpace: string | null } | undefined {
  if (form.get("circleFields") !== "1") return undefined;
  const ids = form.getAll("circleAccessGroupIds").map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0);
  const space = String(form.get("circleLandingSpace") ?? "").trim();
  return { circleAccessGroupIds: [...new Set(ids)].sort((a, b) => a - b), circleLandingSpace: /^[a-z0-9][a-z0-9_-]{0,99}$/i.test(space) ? space : null };
}

/** What a sync has to do: add what is wanted and not held, remove what is held and no longer wanted. */
export function planCircleSync(wanted: readonly number[], held: readonly number[]): { add: number[]; remove: number[] } {
  const w = new Set(wanted);
  const h = new Set(held);
  return { add: [...w].filter((g) => !h.has(g)).sort((a, b) => a - b), remove: [...h].filter((g) => !w.has(g)).sort((a, b) => a - b) };
}
