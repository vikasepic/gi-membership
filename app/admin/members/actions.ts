"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin, isAdminEmail } from "@/lib/admin-guard";
import {
  applyGrants,
  cancelSubscription,
  createMember,
  deleteMember,
  extendTrial,
  revokeOwnership,
  setMemberAdmin,
  setMemberViewer,
} from "@/lib/members";
import { setViewAsCookie } from "@/lib/view-as";
import { redirect } from "next/navigation";
import { createServiceClient } from "@/lib/supabase/server";
import { changeMemberEmail, describeEmailChange } from "@/lib/email-change";
import { syncCircleAccess, switchCircleAccount } from "@/lib/circle-sync";
import { circleEnabled } from "@/lib/circle";

/**
 * One sentence for any mix of outcomes.
 *
 * A failure used to be returned on its own, so with three ticked the two that
 * worked went unmentioned — and the admin reasonably concluded none of it had
 * happened and did it again.
 */
function grantSummary(r: { granted: number; failed: { error: string }[] }): string {
  if (r.granted === 0 && r.failed.length === 0) return "";
  if (r.failed.length === 0) return ` and granted ${r.granted}`;
  const total = r.granted + r.failed.length;
  const why = r.failed.map((f) => f.error).join("; ");
  return ` and granted ${r.granted} of ${total} — the rest failed: ${why}`;
}

// Every action here re-checks requireAdmin(). The middleware gate is
// convenience; this is the security boundary, and a server action is reachable
// by anyone who can find its id.

export type MemberActionState = { error?: string; message?: string };

export async function cancelSubscriptionAction(formData: FormData) {
  await requireAdmin();
  const id = formData.get("subscriptionId");
  if (typeof id === "string" && id) await cancelSubscription(id);
  revalidatePath("/admin/members");
}

export async function extendTrialAction(formData: FormData) {
  await requireAdmin();
  const id = formData.get("subscriptionId");
  const days = Number(formData.get("days"));
  if (typeof id !== "string" || !id) return;
  const res = await extendTrial(id, days);
  // Rare, and an admin standing in front of it: say what went wrong plainly
  // rather than pretending it worked.
  if (!res.ok) throw new Error(res.error);
  revalidatePath("/admin/members");
}

export async function addMemberAction(
  _prev: MemberActionState,
  formData: FormData,
): Promise<MemberActionState> {
  const admin = await requireAdmin();
  const email = String(formData.get("email") ?? "").trim();
  const fullName = String(formData.get("fullName") ?? "").trim();
  // getAll, not get: the form posts one value per ticked box, and `get` would
  // silently take the first and drop the rest.
  const grantIds = formData.getAll("grant").map((v) => String(v).trim()).filter(Boolean);

  if (!email) return { error: "Enter an email address." };

  const res = await createMember({ email, fullName: fullName || null });
  if (!res.ok) return { error: res.error };

  // "Add and grant" in one step — the common case is comping someone, and
  // splitting it across two screens invites forgetting the second.
  //
  // A grant that fails no longer fails the whole action. The account exists by
  // this point, and reporting it as an error would have the admin add somebody
  // who is already there.
  const out = await applyGrants({ userId: res.userId, ids: grantIds, grantedBy: admin.email ?? "admin" });
  const granted = grantSummary(out);

  revalidatePath("/admin/members");
  return {
    message: res.existed
      ? `${email} was already a member${granted}.`
      : `Added ${email}${granted}. They sign in with a magic link — there is no password.`,
  };
}

export async function grantAccessAction(
  _prev: MemberActionState,
  formData: FormData,
): Promise<MemberActionState> {
  const admin = await requireAdmin();
  const userId = String(formData.get("userId") ?? "");
  const grantIds = formData.getAll("grant").map((v) => String(v).trim()).filter(Boolean);
  if (!userId || grantIds.length === 0) return { error: "Pick something to grant." };

  const out = await applyGrants({ userId, ids: grantIds, grantedBy: admin.email ?? "admin" });
  if (out.granted === 0) return { error: out.failed.map((f) => f.error).join("; ") };

  revalidatePath("/admin/members");
  return {
    message: out.failed.length
      ? `Granted ${out.granted} of ${out.granted + out.failed.length} — the rest failed: ${out.failed.map((f) => f.error).join("; ")}`
      : `Granted ${out.granted}.`,
  };
}

/**
 * Ask Circle whether the member is still in every group they should have,
 * and put them back where they are not. The everyday sync does not ask: it
 * trusts its own record, which a change made by hand in Circle goes around.
 */
export async function circleCheckAction(_prev: MemberActionState, formData: FormData): Promise<MemberActionState> {
  await requireAdmin();
  const userId = String(formData.get("userId") ?? "");
  if (!userId) return { error: "Missing member." };
  if (!circleEnabled()) return { error: "Circle is not connected." };
  try {
    await syncCircleAccess(userId, { verify: true, queueOnFailure: false });
  } catch (e) {
    return { error: `Circle could not be updated: ${e instanceof Error ? e.message : String(e)}` };
  }
  revalidatePath(`/admin/members/${userId}`);
  return { message: "Checked. Their Circle groups match what they hold here." };
}

/** Point the member at the Circle account they really use, by its email. See switchCircleAccount. */
export async function circleAccountAction(_prev: MemberActionState, formData: FormData): Promise<MemberActionState> {
  await requireAdmin();
  const userId = String(formData.get("userId") ?? "");
  const email = String(formData.get("circleEmail") ?? "");
  if (!userId) return { error: "Missing member." };
  const out = await switchCircleAccount(userId, email);
  if (!out.ok) return { error: out.error };
  revalidatePath(`/admin/members/${userId}`);
  return { message: `Now tied to Circle member ${out.memberId}. The groups this store added have moved there.` };
}

export async function revokeAccessAction(formData: FormData) {
  await requireAdmin();
  const id = String(formData.get("ownershipId") ?? "");
  if (id) await revokeOwnership(id);
  revalidatePath("/admin/members");
}

export async function toggleAdminAction(formData: FormData) {
  await requireAdmin();
  const userId = String(formData.get("userId") ?? "");
  const email = String(formData.get("email") ?? "");
  const makeAdmin = String(formData.get("makeAdmin") ?? "") === "true";

  // ADMIN_EMAILS accounts are not stored in this table and must not appear
  // toggleable: pretending to remove one would show a state the guard ignores.
  if (isAdminEmail(email)) {
    revalidatePath("/admin/members");
    return;
  }
  if (userId) await setMemberAdmin(userId, makeAdmin);
  revalidatePath("/admin/members");
}

/**
 * Give or take away read-only access to the report pages (users.is_viewer).
 * An admin's switch: a read-only person is refused here like everywhere else.
 */
export async function toggleViewerAction(formData: FormData) {
  await requireAdmin();
  const userId = String(formData.get("userId") ?? "");
  const email = String(formData.get("email") ?? "");
  const makeViewer = String(formData.get("makeViewer") ?? "") === "true";
  // An environment admin already sees everything, and the guard reads the
  // environment first: a flag on them would claim a limit that is not there.
  if (userId && !isAdminEmail(email)) await setMemberViewer(userId, makeViewer);
  revalidatePath("/admin/members");
}

/**
 * Take a member out of the recent buyers popup, or put them back. On the
 * person, not the order: someone asking not to be named means every purchase.
 */
export async function toggleRecentBuyersHiddenAction(formData: FormData) {
  await requireAdmin();
  const userId = String(formData.get("userId") ?? "");
  if (!userId) return;
  const hidden = String(formData.get("hidden") ?? "") === "true";
  await createServiceClient().from("users").update({ hide_from_recent_buyers: hidden }).eq("id", userId);
  revalidatePath(`/admin/members/${userId}`);
}

export async function deleteMemberAction(
  _prev: MemberActionState,
  formData: FormData,
): Promise<MemberActionState> {
  const admin = await requireAdmin();
  const userId = String(formData.get("userId") ?? "");
  const email = String(formData.get("email") ?? "");
  if (!userId) return { error: "Missing member." };

  // Two accounts must survive any mistake made on this page. A break-glass
  // owner is not stored in this table, so deleting the row would leave the
  // env-list admin still able to sign in while their profile vanished. And
  // deleting yourself mid-session is the one action nobody can undo for you.
  if (isAdminEmail(email)) {
    return { error: "This is an owner account from ADMIN_EMAILS. Remove it there, not here." };
  }
  if (admin.email && email.toLowerCase() === admin.email.toLowerCase()) {
    return { error: "You cannot delete the account you are signed in with." };
  }

  const out = await deleteMember(userId);
  if (!out.ok) return { error: out.error };

  revalidatePath("/admin/members");
  return { message: `Deleted ${email}.` };
}

/**
 * Open the store as this member.
 *
 * Not a login: the Supabase session stays the admin's own and the auth log
 * stays honest. A signed, HttpOnly cookie tells the store's own pages who to
 * render for, and `lib/view-as.ts` is the only place that reads it.
 */
export async function viewAsMemberAction(formData: FormData) {
  const admin = await requireAdmin();
  const userId = String(formData.get("userId") ?? "");
  if (!userId) return;
  const db = createServiceClient();
  const { data: member } = await db.from("users").select("id").eq("id", userId).maybeSingle();
  if (!member) return;
  await setViewAsCookie(admin.id, userId);
  redirect("/library");
}

/**
 * Change a member's email everywhere that knows them by it, in place.
 * The work and every rule is in lib/email-change.ts.
 */
export async function changeEmailAction(
  _prev: MemberActionState,
  formData: FormData,
): Promise<MemberActionState> {
  await requireAdmin();
  const userId = String(formData.get("userId") ?? "");
  if (!userId) return { error: "Missing member." };
  const r = await changeMemberEmail(userId, String(formData.get("newEmail") ?? ""));
  if (!r.ok) return { error: r.error };
  revalidatePath(`/admin/members/${userId}`);
  return { message: describeEmailChange(r) };
}
