# The community door, and the Founders 2027 checkout

Short design, 12 Dec 2026. Owner: Vikas. Builds on the Circle access work
(`2026-12-09-circle-access-design.md`, live since 10 Dec).

## Why

Founders 2027 is a $3,000 program and everything in it lives in Circle
(owner, 12 Dec: "everything will be on circle"). Grow is only the door. Today
the door is a plain card below the apps, it opens in the same tab, and there
is no tidy link to put in an email. The checkout shows the offer's
placeholder name and nothing else.

## Goals

1. **The library leads with the program.** A member who holds something that
   opens a community sees it first, as a banner, and one button takes them
   into Circle in a new tab, already signed in. (Mockup approved 12 Dec.)
2. **One link for emails.** A readable address that, clicked from any inbox,
   goes through Grow's magic-link sign-in if needed and lands in the
   program's space in Circle.
3. **The checkout sells it.** The Founders checkout carries the sales page's
   own lead line, its checklist as bullets, the program picture, and the
   price against the January price (owner, 12 Dec: "add bullet points..
   pricings n all on the checkout page as well").

## Not in this change

- Sending members to Circle automatically after every sign-in (approach 2
  below). Billing and account stay reachable in Grow.
- Any program content inside Grow.
- Store credit, January's $4,500 price, coupons.

## Approaches (for the library)

1. **Program banner at the top (chosen).** A wide navy panel under "Welcome
   back": picture, name, one line, an orange "Open the community" button.
2. **Straight to Circle after sign-in.** Rejected: no way back to billing,
   and a member who also has an app could not reach it.
3. **Restyle the existing card in place.** Rejected: still below the apps.

## Design

### Library banner

- One banner per thing held that opens a community (a product, or an offer
  that gives no product), from `communityCardsFor`. It replaces the current
  "Your community" section and sits directly under the welcome block and the
  status line, above apps and courses.
- Navy panel, two columns on a laptop (words left, picture right), picture on
  top on a phone, button full width on a phone.
- Kicker "Your program", the program's name, then one fixed line that suits
  any program: "Everything for this program is in the community: the live
  classes, the calls and your group."
- Button "Open the community", with an external-link mark. A plain `<a>`
  with `target="_blank" rel="noopener noreferrer"`, never a prefetching link.
- Under it, small: "Opens in a new tab, already signed in. On your phone, the
  Circle app uses the password from Circle's own email."
- Picture: the offer's `image_url`, or a product's cover. None set: the panel
  draws without its picture column rather than an empty box.
- The library's intro sentence for someone whose only holding is a community
  says so, instead of "Your courses are below".

### Email link

- `/community/{key}`: an offer key, or failing that a product slug. Resolved
  on the server to that offer or product, then exactly the `/community`
  route's behaviour (sign-in, View as refusal, ticket, landing space,
  fallback to Circle's own login). An unknown key goes to the library.
- Signed out, it sends them to `/login?next=/community/{key}`, so the
  readable address is what rides through the magic link.
- The login page, when `next` is a community link it can resolve, heads the
  form "Sign in to open the {name} community" with one line under it. Any
  other `next`, or none, the login page is as it is.
- The offer editor's Community section shows the link with a Copy button
  once the offer opens a community; the product editor does the same for a
  product with groups.
- The purchase email's community lines include that link when the purchase
  opens exactly one community.

### Founders checkout

Content, set on the production offer, words taken from the approved sales
page (`Offer pages/founders-sales-a/`), unchanged:

- Description: the checklist's lead line, "One program with offline
  coaching, online coaching, AI training, consulting and accountability,
  taught by the highest-rated trainer on every platform he teaches on.",
  followed by "Price rises to $4,500 on 1 January 2027."
- Bullets: the eight lines of "Everything You Get When You Join Today".
- Picture: the Founders product image already in the media library
  (`founders-2027-product.webp`). It also becomes the library banner's
  picture.
- Pay in full gets a compare-at price of $4,500. The plan has none.

Code: the checkout's "How you want to pay" cards show a price's compare-at,
struck through, and "Save $X", when one is set and is above the price. Every
other offer has no compare-at on its prices today, so nothing else changes.

## Checks the build must make

- Where else `offers.compare_at_cents` (synced from the first price) is
  shown, so the $4,500 does not appear somewhere unintended.
- The full sign-in chain from the readable link, clicked by hand: signed
  out, magic link opened in another browser, lands on `/c/founders-2027`.
- The banner at 1440, 900 and 390 wide, and the checkout with both prices.

## Left to the builder

Component names and file layout, the exact sizes inside the banner, the Copy
button's feedback.
