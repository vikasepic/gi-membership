import { z } from "zod";

/**
 * The ways to pay, as posted by the editor.
 *
 * ONE schema, used by the offer form and the product form. Every rule here is
 * a rule the database also states as a CHECK — a save that gets past this and
 * fails there arrives as a bare Postgres message about a constraint nobody can
 * find. Two copies of these rules would be two chances for one of them to be
 * the weaker, and the weaker one is what somebody's billing goes through.
 */
export const pricesField = z
  .string()
  .transform((raw, ctx) => {
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      ctx.addIssue({ code: "custom", message: "The prices could not be read. Reload and try again." });
      return z.NEVER;
    }
  })
  .pipe(
    z
      .array(
        z
          .object({
            id: z.string().default(""),
            label: z.string().default(""),
            billingType: z.enum(["one_time", "recurring"]),
            interval: z.enum(["day", "week", "month", "year"]).nullable().default(null),
            intervalCount: z.coerce.number().int().min(1).default(1),
            trialDays: z.coerce.number().int().min(0).nullable().default(null),
            // A payment plan: charge this many times, then stop. 2 to 24, the
            // same rule the database states.
            installments: z.coerce.number().int().min(2).max(24).nullable().default(null),
            priceCents: z.coerce.number().int().min(0),
            // A larger first charge, and a term that ends access (0101). Offer
            // prices only: the product editor never posts either.
            firstPaymentCents: z.coerce.number().int().min(0).nullable().default(null),
            accessEndsWithTerm: z.boolean().default(false),
            // A one-payment price whose access lasts N calendar months (0102).
            accessMonths: z.coerce.number().int().min(1).max(60).nullable().default(null),
            compareAtCents: z.coerce.number().int().min(0).nullable().default(null),
            archived: z.boolean().default(false),
          })
          .refine((p) => p.billingType !== "recurring" || p.interval !== null, {
            message: "A recurring price needs an interval",
          })
          .refine((p) => p.installments === null || p.billingType === "recurring", {
            message: "A payment plan is a recurring price",
          })
          .refine((p) => p.billingType !== "one_time" || p.trialDays === null, {
            message: "A one-off purchase has nothing to trial",
          })
          .refine((p) => p.accessMonths === null || p.billingType === "one_time", {
            message: "Only a one-payment price can say how many months access lasts",
          })
          .refine((p) => p.firstPaymentCents === null || p.billingType === "recurring", {
            message: "A first payment belongs to a recurring price",
          })
          .refine((p) => p.firstPaymentCents === null || p.firstPaymentCents > p.priceCents, {
            message: "A first payment has to be larger than the payments that follow it",
          })
          .refine((p) => !p.accessEndsWithTerm || p.installments !== null, {
            message: "Access can only end with a term when there is a number of payments",
          })
          // The next two are the editor's alone; the database does not state
          // them. Without a count no screen can describe "$1,500 today, then
          // $150 a month" with no end, and a first payment beside "free for N
          // days" would show $0 on the button while the first payment billed.
          .refine((p) => p.firstPaymentCents === null || p.installments !== null, {
            message: "A first payment needs a number of payments",
          })
          .refine((p) => p.firstPaymentCents === null || !p.trialDays, {
            message: "A price with a first payment cannot also have free days",
          })
          .refine((p) => p.compareAtCents === null || p.compareAtCents >= p.priceCents, {
            message: "A was-price below the price reads as a markup",
          }),
      )
      .min(1, "This needs a way to pay")
      .refine((list) => list.some((p) => !p.archived), {
        message: "At least one way to pay has to be showing",
      }),
  );
