import { dateWithYear } from "@/lib/dates";

/**
 * The words beside an access row that has a day it ends (0102): "until 20 Dec
 * 2027" while it runs, "ended 20 Dec 2027" once that day has passed. Null for
 * access with no such day, and for access taken away before its day (a
 * refund, a revoke), where the row's own status already says what happened.
 * Pure, so the admin member page and the buyer's account page say the same.
 */
export function datedAccessNote(
  row: { endsAt?: string | null; status: string },
  now: Date = new Date(),
): string | null {
  if (!row.endsAt) return null;
  if (row.status !== "canceled") return `until ${dateWithYear(row.endsAt)}`;
  return new Date(row.endsAt).getTime() <= now.getTime() ? `ended ${dateWithYear(row.endsAt)}` : null;
}
