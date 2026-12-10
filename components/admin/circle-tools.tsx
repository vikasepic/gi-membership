"use client";

import { useState, useActionState } from "react";
import { circleAccountAction, circleCheckAction, type MemberActionState } from "@/app/admin/members/actions";

/**
 * The two things staff can do about a member's Circle access.
 *
 * "Check Circle again" asks Circle whether they are still in every group they
 * should have and puts them back where they are not. "Use a different Circle
 * account" is for the buyer who checked out with one email and lives in
 * Circle under another. Neither can delete or deactivate anyone in Circle.
 */
export function CircleTools({ userId }: { userId: string }) {
  const [check, checkAction, checking] = useActionState<MemberActionState, FormData>(circleCheckAction, {});
  const [move, moveAction, moving] = useActionState<MemberActionState, FormData>(circleAccountAction, {});
  const [open, setOpen] = useState(false);

  return (
    <div className="mt-3 flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <form action={checkAction}>
          <input type="hidden" name="userId" value={userId} />
          <button type="submit" disabled={checking} className="text-xs text-primary hover:underline disabled:opacity-60">
            {checking ? "Checking…" : "Check Circle again"}
          </button>
        </form>
        {!open && !move.message && (
          <button type="button" onClick={() => setOpen(true)} className="text-xs text-muted hover:text-fg">
            Use a different Circle account
          </button>
        )}
      </div>
      {check.message && <p className="text-xs text-fg">{check.message}</p>}
      {check.error && <p className="text-xs text-primary">{check.error}</p>}
      {move.message && <p className="text-xs text-fg">{move.message}</p>}
      {open && !move.message && (
        <form action={moveAction} className="flex w-full flex-col gap-2 rounded-xl border border-border p-3">
          <input type="hidden" name="userId" value={userId} />
          <label htmlFor="circleEmail" className="text-xs text-muted">
            The email they use in Circle
          </label>
          <input id="circleEmail" name="circleEmail" type="email" required autoComplete="off" className="rounded-full border border-border bg-surface px-3 py-1.5 text-sm" />
          <p className="text-[0.7rem] text-muted">
            The groups this store added move to that Circle member. Nothing is deleted or deactivated in Circle; an empty duplicate account is left
            for you to tidy there.
          </p>
          {move.error && <p className="text-xs text-primary">{move.error}</p>}
          <div className="flex items-center gap-2">
            <button type="submit" disabled={moving} className="whitespace-nowrap rounded-full bg-primary px-3 py-1 text-xs text-primary-fg hover:bg-primary-hover disabled:opacity-60">
              {moving ? "Moving…" : "Use this account"}
            </button>
            <button type="button" onClick={() => setOpen(false)} className="text-xs text-muted hover:text-fg">
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
