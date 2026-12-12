# The community door and the Founders checkout: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A readable email link that signs a member in and lands them in Circle, a program banner at the top of the library that opens Circle in a new tab, and a Founders checkout with the sales page's own description, bullets, picture and struck January price.

**Architecture:** The `/community` route's body moves into one server function both routes call; a new `/community/[key]` route resolves an offer key or product slug first. The library's community section becomes a banner component fed by `communityCardsFor`, which gains a picture. The checkout's way-to-pay cards learn to show a compare-at price. The Founders content is data on the production offer, written last.

**Tech Stack:** Next.js 16 app router (read `node_modules/next/dist/docs/` before writing route code), React server components, Supabase, Vitest + jsdom.

**Spec:** `docs/superpowers/specs/2026-12-12-community-door-and-founders-checkout-design.md`

## Global Constraints

- The sign-in ticket is made only on a press: keep the prefetch refusal, `Cache-Control: no-store`, relative `Location` for our own pages (AGENTS.md: behind the proxy `req.url` is the container).
- Every value read off a URL is a whitelist: a key or slug matches `/^[a-z0-9][a-z0-9-]{0,99}$/`, anything else is treated as unknown.
- The banner button is a plain `<a target="_blank" rel="noopener noreferrer">`, never `next/link` (a prefetch would ask Circle for a ticket).
- Banner copy, exactly: kicker "Your program"; line "Everything for this program is in the community: the live classes, the calls and your group."; button "Open the community"; small line "Opens in a new tab, already signed in. On your phone, the Circle app uses the password from Circle's own email."
- Login heading, exactly: "Sign in to open the {name} community".
- Checkout copy is the sales page's, unchanged (Task 5 lists it). No em dashes anywhere.
- Before any push: full suite both ways (with and without `.env.local`), `npm run lint`, `npx tsc --noEmit`, the 60-second notice, then push (AGENTS.md).

## Review Focus

1. A community link clicked by someone who does not hold that program: they reach their library, never another program's space and never an error page.
2. An offer key and a product slug that are the same word: the offer wins, and the product editor then shows the `?p=` link instead of a readable one that would open the offer.
3. A banner for a program with no picture set: it draws without the picture column, not an empty box or a broken image.
4. A struck price where compare-at is not above what is charged today (missing, equal, or a plan whose first payment is the larger figure): nothing is struck.
5. The login page with `next` pointing at an unknown community key: the ordinary heading, no "open the undefined community".

Each is pinned by a test in the task that owns the code.

---

### Task 1: The readable community link

**Files:**
- Create: `lib/community-link.ts`, `lib/community-open.ts`, `app/(store)/community/[key]/route.ts`, `lib/community-link.test.ts`, `app/(store)/community/[key]/route.test.ts`
- Modify: `app/(store)/community/route.ts` (its body moves to `openCommunity`), `app/(store)/community/route.test.ts` (unchanged assertions must still pass)

**Interfaces:**
- Produces, in `lib/community-link.ts` (server-only):
  - `type CommunityRef = { kind: "product" | "offer"; id: string; name: string; key: string }`
  - `resolveCommunityKey(key: string): Promise<CommunityRef | null>`: offer by `getOfferByKey` first, then product by `getProductBySlug`; null for a key failing the whitelist, an unknown key, or a match that opens no community (offer with `grantType === "product"` or no groups; product with no groups).
  - `communityPath(ref: { kind; key; id }): Promise<string>`: `/community/{key}` for an offer; for a product `/community/{slug}` unless an offer holds that same key, then `/community?p={id}`.
  - `communityUrl(path: string): string`: `siteUrl()` (lib/env.ts) plus the path.
- Produces, in `lib/community-open.ts` (server-only): `openCommunity(req: Request, pick: { productId?: string | null; offerId?: string | null }, back: string): Promise<Response>`, exactly today's `/community` behaviour, with `back` the path used for `/login?next=`.

- [ ] **Step 1: Write the failing tests.** `lib/community-link.test.ts` (integration, `describe.skipIf(!canRun)`, `zz-` fixtures with a timestamp, cleaned in `afterAll`): an offer key with groups resolves `{ kind: "offer", name: <offer name> }`; a product slug with groups resolves `kind: "product"`; when an offer and a product share the word, the offer wins and `communityPath` for the product returns `/community?p=<id>`; an offer that gives a product resolves null; `"../x"`, `"A B"` and `""` resolve null without a query. `app/(store)/community/[key]/route.test.ts` (mocks as in the existing route test): signed out goes to `/login?next=%2Fcommunity%2Ffounders-2027`; a known key reaches `openCommunity` with that offer's id; an unknown key goes to `/library`; a prefetch gets 204.
- [ ] **Step 2: Run them and watch them fail.** `npx vitest run lib/community-link.test.ts "app/(store)/community"` → FAIL (modules missing).
- [ ] **Step 3: Implement.** Move the body of `app/(store)/community/route.ts` into `openCommunity`; the old route parses `p`/`o` and calls it. The new route: prefetch refusal first, then `resolveCommunityKey`, then `openCommunity(req, ref.kind === "offer" ? { offerId: ref.id } : { productId: ref.id }, "/community/" + key)`; unknown key → 303 `/library`. Route files export only `GET`.
- [ ] **Step 4: Run them and watch them pass**, plus the existing `app/(store)/community/route.test.ts` unchanged.
- [ ] **Step 5: Commit.** `git commit -m "A readable community link: /community/{offer key or product slug}"`

### Task 2: The login page says where it is taking them

**Files:**
- Modify: `app/(store)/login/page.tsx`, `app/(store)/login/login-form.tsx`, `lib/community-link.ts`
- Test: `app/(store)/login/page.test.tsx` (extend)

**Interfaces:**
- Consumes: `resolveCommunityKey`, `CommunityRef` (Task 1).
- Produces: `communityLoginHeading(next: string | null): Promise<string | null>` in `lib/community-link.ts`: for `next` of `/community/{key}` that resolves, "Sign in to open the {name} community"; for `/community?o=` or `?p=` naming a resolvable offer or product, the same; otherwise null. `LoginForm` takes `heading?: string | null` and shows it in place of "Welcome back" when set.

- [ ] **Step 1: Write the failing tests** in `page.test.tsx`: signed out with `next=/community/founders-2027` (mocked to resolve "Founders 2027") renders "Sign in to open the Founders 2027 community"; with `next=/community/nope` (resolves null) and with no `next`, it renders "Welcome back".
- [ ] **Step 2: Run, watch it fail.**
- [ ] **Step 3: Implement.** The page resolves the heading server-side and passes it in; the "already signed in" panel is unchanged.
- [ ] **Step 4: Run, watch it pass.**
- [ ] **Step 5: Commit.** `git commit -m "The login page names the community a link is opening"`

### Task 3: The program banner in the library

**Files:**
- Create: `components/library/community-banner.tsx`, `components/library/community-banner.test.tsx`
- Modify: `lib/circle-sync.ts` (`communityCardsFor`), `lib/circle-sync.integration.test.ts`, `app/(store)/library/page.tsx`

**Interfaces:**
- Produces: `communityCardsFor` returns `{ kind; id; title; href; imageUrl: string | null }[]`, where `href` is `/community?p=` or `?o=` as today and `imageUrl` is the offer's `image_url`, or the product's cover through `publicCoverUrl(cover_path)`.
- Produces: `CommunityBanner({ card }: { card: { title: string; href: string; imageUrl: string | null } })`.

- [ ] **Step 1: Write the failing tests.** `community-banner.test.tsx`: the button is an `<a>` with `href` = card.href, `target="_blank"`, `rel="noopener noreferrer"`, text "Open the community"; the kicker, line and small line are the Global Constraints copy; with `imageUrl: null` there is no `<img>` and no picture column element; with a URL there is one `<img src>` of it. In the integration test, `communityCardsFor` returns `imageUrl` for an offer with `image_url` set and null without.
- [ ] **Step 2: Run, watch them fail.**
- [ ] **Step 3: Implement.** Navy panel (`bg-navy` or the store's navy token), two columns from `lg` (words, picture), picture first on a phone, button full width on a phone, orange primary button. In `page.tsx` replace the "Your community" section with one banner per card, placed after the offer status line and before apps; the `apps.length === 0 && courses.length === 0` fallback already counts `communities`. When a member holds only communities, the intro sentence reads "Your program is in the community. Press Open the community and you're signed in."
- [ ] **Step 4: Run, watch them pass.**
- [ ] **Step 5: Commit.** `git commit -m "The library leads with the program: a banner that opens Circle in a new tab"`

### Task 4: The link where staff and buyers need it

**Files:**
- Create: `components/admin/copy-link.tsx`
- Modify: `components/admin/offer-form.tsx`, `components/admin/product-form.tsx`, `app/admin/offers/[id]/page.tsx`, `app/admin/products/[id]/page.tsx`, `lib/circle-sync.ts` (`purchaseOpensCommunity`), `lib/post-purchase-email.ts`, `lib/post-purchase-send.ts`
- Test: `components/admin/circle-sections.test.tsx`, `lib/post-purchase-community.test.ts`, `lib/circle-sync.integration.test.ts`

**Interfaces:**
- Consumes: `communityPath`, `communityUrl` (Task 1).
- Produces: `CopyLink({ url }: { url: string })` (shows the URL and a Copy button that says "Copied" for two seconds). Both editors take `communityLink?: string | null`; the offer form shows it in the Community section only when the offer gives no product and has saved groups; the product form when the product has saved groups. `purchaseOpensCommunity` returns `{ opens: boolean; link: string | null }`, `link` set only when exactly one thing in the purchase opens a community. `buildPostPurchaseEmail` takes `communityLink?: string | null` beside `community`; when set, the note ends "Open it here: {link}" in both HTML (as a link) and text.

- [ ] **Step 1: Write the failing tests.** The offer form with `communityLink` renders the URL and a Copy button; without groups it does not. The email with `communityLink` contains the link in `text` and an `<a href>` of it in `html`; without it, the note is today's. In the integration test, a purchase of one community offer returns its `/community/{key}` link; a purchase opening two returns `link: null`.
- [ ] **Step 2: Run, watch them fail.**
- [ ] **Step 3: Implement.** The edit pages compute the link server-side.
- [ ] **Step 4: Run, watch them pass.**
- [ ] **Step 5: Commit.** `git commit -m "The community link in both editors and in the purchase email"`

### Task 5: A struck price on the checkout's ways to pay

**Files:**
- Modify: `components/checkout/offer-checkout-form.tsx`, `lib/offer-prices.ts`
- Test: `components/checkout/offer-price-compare.test.tsx` (create, following `offer-price-switch.test.tsx`)

**Interfaces:**
- Produces: `compareFor(p: OfferPrice): { wasCents: number; saveCents: number } | null` in `lib/offer-prices.ts`: null unless `p.compareAtCents` is above what is charged today (`p.firstPaymentCents ?? p.priceCents`).

- [ ] **Step 1: Write the failing tests.** `compareFor` gives `{ wasCents: 450000, saveCents: 150000 }` for a one-time $3,000 price with compare-at $4,500; null for no compare-at, for compare-at equal to the price, and for a plan with `firstPaymentCents: 150000` and compare-at `120000`. The form with two prices renders "$4,500" inside an `<s>` and "Save $1,500" on the Pay in full card only.
- [ ] **Step 2: Run, watch them fail.**
- [ ] **Step 3: Implement.** On each card, after the price label: the struck was-price, muted, and a small "Save $X" pill in the primary colour.
- [ ] **Step 4: Run, watch them pass.**
- [ ] **Step 5: Commit.** `git commit -m "The checkout's ways to pay show a struck price and the saving"`

### Task 6: Release, then the Founders content

- [ ] **Step 1: Check every reader of a compare-at.** `grep -rn "compareAtCents\|compare_at_cents" app components lib` and confirm the Founders offer's synced `offers.compare_at_cents` ($4,500 after Step 6) shows nowhere unintended (bump save badge, Ways to pay block, upsell). Note the result in the commit or the report.
- [ ] **Step 2: Gates.** Full suite with `.env.local`, full suite with it moved aside (restore it), `npm run lint`, `npx tsc --noEmit`, all exit 0.
- [ ] **Step 3: Ship.** Confirm `origin/main` has not moved, fast-forward `main`, send the 60-second notice, wait, push, wait for the new `data-dpl-id`, check every active offer page, `/`, `/login`, `/library`, the container log and CI.
- [ ] **Step 4: Content, on the production offer `founders-2027`, in one transaction** (owner approved 12 Dec): `description` = "One program with offline coaching, online coaching, AI training, consulting and accountability, taught by the highest-rated trainer on every platform he teaches on. Price rises to $4,500 on 1 January 2027."; `bullets` = the eight lines, in order: "12 offline business classes to win corporate and high-ticket clients", "12 online business classes to grow an audience that buys", "12 AI training classes, each one building an AI agent that does work for you", "A weekly Review and Preview call so you finish what you start", "A marketing consult every other week to fix your campaigns before they go out", "48 hours of training, ready the day you join, so you start before January", "The Watch This First session to choose your first track with confidence", "Every class recorded, so you never fall behind"; `image_url` = the production URL of `founders-2027-product.webp` from `tmp-fs/images.prod.json`; on the "Pay in full" `offer_prices` row, `compare_at_cents = 450000`.
- [ ] **Step 5: Verify by hand.** The checkout shows the picture, the description, the eight bullets and the struck $4,500 with "Save $1,500" on Pay in full. The banner at 1440, 900 and 390. The readable link signed out: login heading, magic link opened in another browser, lands on `/c/founders-2027` (the owner clicks the link in the email; report what to look for).
