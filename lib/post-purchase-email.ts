/**
 * The email a buyer gets once the whole checkout is finished.
 *
 * Not "once payment clears" — once they are OUT of the funnel. A bump is taken
 * at the checkout and an upsell one page later, so an email sent at payment can
 * only ever list part of what somebody just bought. Listing two of their three
 * purchases is worse than listing none: it reads as a delivery that went wrong.
 *
 * This module only BUILDS the email. What decides when it goes is the send
 * path, and it is deliberately somewhere else.
 *
 * Everything here is inline-styled and table-free by design: `<style>` blocks
 * are stripped by Gmail and Outlook, and a layout that depends on flexbox is a
 * layout that collapses in half the clients that will receive it.
 */

import { z } from "zod";

export type PostPurchaseSettings = {
  /** Off means nothing is sent. Kept as a setting rather than a deploy. */
  enabled: boolean;
  senderName: string;
  senderEmail: string;
  replyTo: string;
  subject: string;
  /** The pink band at the top. A media-library URL — never bundled into code. */
  headerImageUrl: string;
  headerBackground: string;
  /** The photo-and-signature strip at the foot. Also a media-library URL. */
  signatureImageUrl: string;
  /** Sits above the signature image. Blank where the image already signs off. */
  signOff: string;
  greeting: string;
  intro: string;
  /** The line that introduces the list of what they bought. */
  listIntro: string;
  accessIntro: string;
  accessUrl: string;
  accessNote: string;
  supportLine: string;
  feedbackLine: string;
  textColor: string;
  linkColor: string;
  background: string;
  fontFamily: string;
};

/**
 * The copy as written, lowercase and all — and the schema that stores it.
 *
 * The copy is left exactly as it was given: the voice is the point, and a
 * "corrected" version with capital letters is a different person writing.
 *
 * Schema and defaults are one thing rather than two, because they were two for
 * about an hour and had already drifted. The defaults ARE `parse({})`.
 */
export const postPurchaseSchema = z.object({
  // Off until somebody turns it on. It replaces an email that currently works,
  // so shipping it live would change what every buyer receives on deploy.
  enabled: z.boolean().default(false),
  senderName: z.string().trim().max(120).default("Ajit from Greater Inside"),
  senderEmail: z.string().trim().max(200).default("support@greaterinside.com"),
  replyTo: z.string().trim().max(200).default("support@greaterinside.com"),
  subject: z.string().trim().max(200).default("You’re in. Welcome to Greater Inside."),
  headerImageUrl: z.string().trim().max(600).default(""),
  headerBackground: z.string().trim().max(40).default("#f5e0da"),
  signatureImageUrl: z.string().trim().max(600).default(""),
  signOff: z.string().max(300).default("in love and service,\najit"),
  greeting: z.string().max(200).default("hi {{first_name}}"),
  intro: z.string().max(600).default("you are officially now a part of greater inside community. welcome!"),
  listIntro: z.string().max(300).default("first things first, here is what you just got:"),
  accessIntro: z.string().max(300).default("you can access it all here:"),
  accessUrl: z.string().trim().max(400).default("https://grow.greaterinside.com/login"),
  accessNote: z
    .string()
    .max(600)
    .default("just enter your email on the link, confirm it and you are in. No password needed. Voila!"),
  supportLine: z
    .string()
    .max(600)
    .default("for anything that’s not working, email us at support@greaterinside.com."),
  feedbackLine: z
    .string()
    .max(1200)
    .default(
      "now, we are a new-ish company. Which means that we thrive on feedback, stories of success and just overall love from our clients.\n\nfor any and all of it, you can simply email me directly at a@ajitnawalkha.com.",
    ),
  textColor: z.string().trim().max(40).default("#1a1a1a"),
  linkColor: z.string().trim().max(40).default("#1155cc"),
  background: z.string().trim().max(40).default("#ffffff"),
  // Roboto, with a stack behind it. No @font-face and no webfont link: Gmail
  // strips both, so a face named here is a face the client either already has
  // or silently replaces — and the replacement is what most people will read.
  fontFamily: z
    .string()
    .trim()
    .max(300)
    .default("Roboto, 'Helvetica Neue', Helvetica, Arial, sans-serif"),
});

export const POST_PURCHASE_DEFAULTS: PostPurchaseSettings = postPurchaseSchema.parse({});

export const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * Addresses and URLs in the copy become links.
 *
 * The copy names an email address and a URL in the middle of a sentence, and a
 * support address that is not clickable is a support address people retype
 * wrongly. Done after escaping so nothing typed into the editor can inject
 * markup — this text is written by an admin, but it is sent to buyers.
 */
function autoLink(escaped: string, linkColor: string): string {
  return escaped
    .replace(
      /\bhttps?:\/\/[^\s<>"]+/g,
      (m) => `<a href="${m}" style="color:${linkColor};text-decoration:underline;">${m}</a>`,
    )
    .replace(
      /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g,
      (m) => `<a href="mailto:${m}" style="color:${linkColor};text-decoration:underline;">${m}</a>`,
    );
}

/** Blank lines become paragraphs; single newlines become breaks. */
export function paragraphs(text: string, s: Pick<PostPurchaseSettings, "textColor" | "linkColor">): string {
  return text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map(
      (p) =>
        `<p style="margin:0 0 18px;font-size:16px;line-height:1.75;color:${s.textColor};">${autoLink(
          escapeHtml(p),
          s.linkColor,
        ).replace(/\n/g, "<br>")}</p>`,
    )
    .join("\n      ");
}

/**
 * The buyer's first name, or nothing.
 *
 * "hi" alone reads fine; "hi there" is a mail-merge that failed and everybody
 * can tell. A signed-in member may have no name stored at all, which is why
 * this has to degrade rather than substitute something friendly.
 */
export function firstNameOf(fullName: string | null | undefined): string {
  const first = (fullName ?? "").trim().split(/\s+/)[0] ?? "";
  // An address in the name field is not a name. It happens often enough —
  // browsers autofill it — and "hi jane@gmail.com" is worse than "hi".
  return first.includes("@") ? "" : first;
}

/** The band at the top: the header image, or a plain band in its colour. Shared with the renewal email. */
export function headerRow(s: Pick<PostPurchaseSettings, "headerImageUrl" | "headerBackground">): string {
  return s.headerImageUrl
    ? `<tr><td style="background:${s.headerBackground};padding:0;">
         <img src="${escapeHtml(s.headerImageUrl)}" alt="Greater Inside" width="600"
              style="display:block;width:100%;max-width:600px;height:auto;border:0;" /></td></tr>`
    : `<tr><td style="background:${s.headerBackground};height:84px;"></td></tr>`;
}

/** The photo-and-signature strip, or nothing. Shared with the renewal email. */
export function signatureImage(s: Pick<PostPurchaseSettings, "signatureImageUrl">): string {
  return s.signatureImageUrl
    ? `<img src="${escapeHtml(s.signatureImageUrl)}" alt="Ajit Nawalkha, Founder, Greater Inside"
            width="360" style="display:block;width:100%;max-width:360px;height:auto;border:0;margin-top:8px;" />`
    : "";
}

export type BuiltEmail = { subject: string; html: string; text: string };

/** What a buyer is told when their purchase opens the Circle community. */
export const COMMUNITY_NOTE =
  "Your purchase includes our community. Open it from your library and you are signed in, with no password to remember. You will also get a separate email from Circle, where the community lives: it lets you set a password for the Circle app on your phone.";

export function buildPostPurchaseEmail(args: {
  firstName: string;
  /**
   * Everything they bought, base first, then bump, then any upsell.
   *
   * Titles only. Artwork was tried here and taken out again: Gmail, Outlook
   * and Apple Mail all block or defer remote images as a matter of course, and
   * the row reserved the picture's space either way — so the common case was
   * two rows indented past an empty box and one, with no image at all, flush
   * left. A layout that only looks right when images load is the wrong way
   * round for email.
   *
   * `imageUrl` is still accepted and deliberately ignored, so the callers that
   * gather it need not be unpicked and turning it back on is one branch rather
   * than a data change. Merchandising belongs on the thank-you page, which has
   * the real covers and can rely on them.
   */
  products: { title: string; imageUrl?: string | null }[];
  settings?: Partial<PostPurchaseSettings>;
  /**
   * Something they bought opens the Circle community. Adds the two things a
   * buyer needs to hear: it opens from the library with no password, and a
   * separate email from Circle lets them set one for Circle's app.
   */
  community?: boolean;
  /** The link that signs them in and opens it, when the purchase opens exactly one community. */
  communityLink?: string | null;
}): BuiltEmail {
  const s = { ...POST_PURCHASE_DEFAULTS, ...args.settings };
  const name = args.firstName.trim();
  // Collapsed rather than left as "hi ,". The trailing space goes with it.
  const greeting = s.greeting.replace(/\s*\{\{\s*first_name\s*\}\}/g, name ? ` ${name}` : "");

  // Tables, not flexbox: Outlook renders neither grid nor flex, and a row that
  // collapses in one client is worse than a plain list in all of them. Every
  // style is inline for the same reason.
  //
  // One shape for every row, with nothing that can fail to arrive — so the
  // list looks the same whether or not a client fetches remote content.
  const row = (item: { title: string }) =>
    `<tr><td style="padding:0 0 10px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"
             style="border:1px solid #e6e1db;border-radius:12px;">
        <tr><td style="padding:14px 16px;font-size:16px;line-height:1.5;color:${s.textColor};font-weight:600;">${escapeHtml(item.title)}</td></tr>
      </table></td></tr>`;

  const items =
    args.products.length > 0
      ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"
                style="margin:0 0 18px;">${args.products.map(row).join("")}</table>`
      : "";

  const communityNote = args.community ? (args.communityLink ? `${COMMUNITY_NOTE} Open it here: ${args.communityLink}` : COMMUNITY_NOTE) : "";
  const header = headerRow(s);
  const signature = signatureImage(s);

  const html = `<!doctype html>
<html><body style="margin:0;padding:0;background:${s.background};">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"
         style="background:${s.background};">
    <tr><td align="center" style="padding:28px 12px;">
      <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0"
             style="width:600px;max-width:100%;font-family:${s.fontFamily};">
        ${header}
        <tr><td style="padding:34px 8px 8px;">
      ${paragraphs(greeting, s)}
      ${paragraphs(s.intro, s)}
      ${paragraphs(s.listIntro, s)}
      ${items}
      ${paragraphs(`${s.accessIntro} ${s.accessUrl}`, s)}
      ${paragraphs(s.accessNote, s)}
      ${communityNote ? paragraphs(communityNote, s) : ""}
      ${paragraphs(s.supportLine, s)}
      ${paragraphs(s.feedbackLine, s)}
      ${paragraphs(s.signOff, s)}
      ${signature}
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;

  const text = [
    greeting,
    s.intro,
    s.listIntro,
    ...args.products.map((p) => `- ${p.title}`),
    `${s.accessIntro} ${s.accessUrl}`,
    s.accessNote,
    communityNote,
    s.supportLine,
    s.feedbackLine,
    s.signOff,
  ]
    .filter(Boolean)
    .join("\n\n");

  return { subject: s.subject, html, text };
}
