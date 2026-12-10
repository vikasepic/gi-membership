# Circle access from a purchase

Built 10 Dec 2026 (owner: both tokens supplied, "done"). Where the build
differs from this text, the build is right:

- An OFFER can name groups and a landing space too (owner, 10 Dec 2026: "create
  new offer and select the Circle space and group access"), but only one
  that gives no product: courses, an app, or the community alone (grant type
  Courses only with no course ticked). An offer that gives a product shows a
  link to that product instead, for the reason under "What a product says".
- A group the member already holds when the store comes to add it (bought
  through Circle's checkout, or given by hand) is recorded as not ours
  (`circle_grants.ours = false`) and is never removed in Circle. Before
  adding, the sync reads the member's groups.
- "Open the community" is allowed for a member who holds something live that
  names groups and is tied to a Circle member; it does not need a grant row.
  It opens from a product (`?p=`) or an offer (`?o=`) and ignores prefetches.
- The library has no per-product card, so the link is its own "Your
  community" section on the library page.
- Nothing is queued per holder when groups change. A five-minute sweep
  (`reconcileCircle`, on the retry cron) finds everyone out of step and
  settles them in batches. It also catches a sync lost to a restart, a
  product or offer deleted under its holders, and dated access ending for
  many people at once. It leaves a failing member to the retry queue, takes
  them up again a day after the queue gives up, and stops a run after three
  failures in a row.
- If the Circle member the store remembered was removed in Circle, the sync
  forgets them and starts again from the email, once.
- One archived group does not hold up a member's other groups.
- Deleting a member here takes them out of the groups the store added first,
  and refuses if Circle cannot be reached.
- A duplicated product or offer does not carry Circle groups.
- Staff, on the member page: "Check Circle again" (asks Circle and puts back
  what is missing) and "Use a different Circle account".
- The purchase email says how to get in when the purchase opens a community.
- Environment names are as written below. With `CIRCLE_ADMIN_TOKEN` unset
  everything is off.
- Not built: the link on the thank-you page (an offer's checkout lands on the
  library, which has the card).
- Known limits: Circle's API cannot change a member's email, so "Change
  email" here leaves their Circle login email as it was (the tie is by
  member id, so access is unaffected). And if a member holds a group both
  from this store and from a Circle paywall bought AFTER the store added
  it, the store still removes the group when its own access ends; staff can
  put it back in Circle.
- "Prove first", run on the real community on 10 Dec 2026 with the owner's
  own address (an existing member), through the app's own code:
  - An existing member is found by email and is not invited again (3).
  - Adding to and removing from the Founders 2027 group works by member id,
    and a second run changes nothing.
  - The cookie address answers an ordinary request with a 302 to
    `/c/founders-2027` and sets a session cookie (1, from a plain HTTP
    client; a real browser, a phone and the Circle app are still to be seen
    on production).
  - A member id that is not in the community gets a 404 from the token
    call (4).
  - Not yet answered: 2 (a member who has not accepted the invitation), 5
    (whether a token sign-in counts as a monthly active member), 6 (phones),
    7 (a group also held through a Circle paywall), 8 (session length).

Draft, 9 Dec 2026. Not approved yet. One of three projects from the same
brief; the other two (the deposit + monthly price with a 12-month term, and
store credit) get their own specs.

## Why

Ajit's programs live in a Circle community ("Greater Inside", community id
384056, private). Until now the programs were sold through Circle's own
checkout, so Circle knew who had paid. The next program is sold on this store,
so the store has to put the buyer into the right place in Circle, take them
out again when their access ends, and get them there without a second login
where it can.

## Goals

- Owning a product adds the member to the Circle access groups that product
  names, within seconds, with nobody doing it by hand. It does not matter how
  they came to own it: an offer, a bump, a direct purchase or a grant by staff.
- Losing access here (term end, cancellation, refund, chargeback, manual
  revoke) takes them out of those groups.
- A member signed in to this store opens the community already signed in.
- The buyer also gets Circle's own invitation email, so they can set a Circle
  password for the phone app and for visiting the community directly (owner,
  9 Dec 2026).

## Not in this change

- Custom SSO (see Approaches).
- Links to a particular post or lesson. The link lands on the product's
  space (see "Where the link lands").
- Apps and offer-granted courses. Only a product can carry Circle groups.
- Moving existing Circle members or Circle-billed subscriptions here. Nobody
  already in Circle is touched until they own a product that names a group.
- Reading anything back from Circle (posts, activity, who joined).

## Must never happen

- **Never deactivate, ban or delete a Circle member.** `DELETE
  /api/admin/v2/community_members/{id}` also cancels the member's Circle
  paywall subscriptions, and most of Ajit's revenue is billed by Circle. This
  store only ever adds a member to a group and removes them from a group.
- A purchase, webhook or refund never fails or waits because Circle is slow
  or down.
- The store never removes a group it did not add.
- An admin using "View as" is never signed into Circle as that member.
- A Circle token never reaches the browser bundle, a log line or the repo.

## Constraints

- Circle plan: Business (owner, 9 Dec 2026). Business has the Admin API v2
  (5,000 requests a month included, then $0.005 each) and the Headless API
  (100 monthly active members included, then $0.50 each). Custom SSO is
  Scale and above.
- Admin API: `https://app.circle.so/api/admin/v2/`, bearer token of type
  "Admin V2". Rate limit 2,000 requests per 5 minutes per IP.
- Headless Auth: `POST https://app.circle.so/api/v1/headless/auth_token`,
  bearer token of type "Headless Auth" (a different token; the two are not
  interchangeable), body `{ "community_member_id": n }`, `{ "email": … }` or
  `{ "sso_user_id": … }`. Returns `access_token` (1 hour) and a refresh token.
- Circle's Admin API cannot change a member's email.
- Reference: `https://api-headless.circle.so/api/admin/v2/swagger.yaml`,
  `https://api.circle.so/llms-full.txt`.

## Approaches

1. **Sign-in link from the store, plus Circle's invitation (chosen).** The
   store asks Circle for a one-hour member token and sends the browser to
   Circle's cookie address, which signs them in. Works on Business. Going to
   the community directly, or using Circle's app, needs a Circle password,
   which the invitation email lets them set.
2. **Custom SSO.** Circle's login page hands off to this store, so every way
   in works. Needs the Scale plan ($419 a month against $199) and an OAuth
   provider built here. Circle states that with SSO on "members won't be able
   to sign up via Circle", which would touch the Circle checkouts that carry
   most of the revenue. Revisit if every sale moves to this store.
3. **Invitation only.** Smallest build, two logins. It is what approach 1
   falls back to when the sign-in link cannot be made.

## Design

### What a product says

`products.circle_access_group_ids integer[] not null default '{}'`. The
product editor shows Circle's active access groups by name (`GET
/api/admin/v2/access_groups?per_page=100`) as tick boxes and stores the ids.
If Circle cannot be reached the editor shows the stored ids and says so; it
does not clear them.

The groups sit on the product, not on the offer that sells it, on purpose
(writer's call, after review). An ownership row is unique per person and
product, and its `offer_id` is whichever offer wrote it last
(`lib/checkout.ts`, `lib/members.ts`). Reading groups off the offer would let
a second offer for the same product, or a grant by staff, drop the first
offer's groups and take a paying member out of Circle. The product is what is
owned, so the product is what says where its owner belongs.

So a program that lives only in Circle still needs a product here: a product
with a welcome page is enough. That is also where its "Open the community"
button sits in the library. No new kind of grant is needed; the offer grants
the product as offers do today.

#### Where the link lands

`products.circle_landing_space text`, chosen in the same editor from Circle's
spaces by name (`GET /api/admin/v2/spaces`) and stored as the space's slug,
for example `ai-automation-intensive`. Opening the community from that
product lands the member in that space: Circle's cookie address takes
`redirect_path=%2Fc%2F{slug}`. Empty means the community's home.

Access and landing are separate on purpose. The access group decides which
spaces the member may open (Circle sets that inside the group); the landing
space only decides where the link drops them. A landing space the product's
groups do not open would show Circle's locked page, so the editor warns when
no ticked group is chosen.

Saving a product whose ticked groups changed queues a sync for everyone who
holds it, through the retry queue, and the save notice says how many members
that is. Without this a new group would reach nobody who had already bought.

### What the store remembers

- `circle_members (user_id pk, community_member_id bigint, created_at)`: the
  Circle member this store user is. Kept so a later change of email here does
  not lose the member, and so tokens are asked for by id.
- `circle_grants (user_id, access_group_id, created_at, primary key (user_id,
  access_group_id))`: the groups this store added. Removal only ever works
  from this table.

Both are service-role only (no anon or authenticated grants; see the 0067
lesson).

### Keeping Circle in step: `syncCircleAccess(userId)`

One function, declarative, safe to run twice.

- **Wanted** = the union of `circle_access_group_ids` over the products of the
  user's ownership rows whose status is `active`, `trialing` or `past_due`.
  `past_due` keeps access, the same rule the apps get.
- **Held** = the user's rows in `circle_grants`.
- **To add** (wanted, not held): make sure the member exists, then `POST
  /api/admin/v2/access_groups/{id}/community_members` with
  `{ "community_member_id": n }`, then insert the grant row.
- **To remove** (held, not wanted): `DELETE
  /api/admin/v2/access_groups/{id}/community_members?community_member_id=n`,
  then delete the grant row. A 404 "Missing record: access group community
  member" counts as done.

Making sure the member exists: use `circle_members` if there is a row.
Otherwise `GET /api/admin/v2/community_members/search?email=…`; found means
record the id and change nothing about them. Not found (404) means `POST
/api/admin/v2/community_members` with `{ email, name, skip_invitation: false }`
and record the returned id. The search comes first because the create call
overwrites the name of a member who already exists.

It runs wherever access changes are already told to ActiveCampaign, beside
`tagPurchase`, `tagAccessGranted`, `tagLifecycle` and `untagRevoked` (call
sites in `lib/checkout.ts`, `lib/subscription-sync.ts`,
`lib/subscription-reconcile.ts`, `lib/members.ts`, `lib/app-sync.ts`). It is called after the ownership row is written and
is never awaited by anything that takes money. A failure is queued as a new
retry job kind, `circle_sync { userId }`, in the existing queue
(`lib/errors.ts`, `lib/retry.ts`), so it shows on the Errors page and is
retried like an app push.

This function only reads ownership status; it never decides that access has
ended. A 12-month term ending is the sibling spec's job (the deposit and
fixed-term price): that change marks the ownership row `canceled` when a term
that ends access runs out, and calls this function. A payment plan that is
paid off stays `active` (c541254) and so keeps its groups. Until the sibling
change ships, nothing here removes anyone at a term's end.

With no Circle tokens configured the function does nothing and queues
nothing, so local, CI and any store without Circle are unaffected.

### Opening the community: `GET /community?p={product id}`

1. Not signed in: to `/login`, and back here after.
2. Under "View as": refuse, back to `/library` with a notice.
3. No row in `circle_grants`: to `/library`.
4. Ask Circle for a member token by `community_member_id`.
5. Redirect to `{CIRCLE_COMMUNITY_URL}/session/cookies?access_token={token}`
   with `Cache-Control: no-store` and `Referrer-Policy: no-referrer`. When `p`
   names a product this member owns and that product has a landing space, add
   `&redirect_path=%2Fc%2F{slug}`. The path is read from the product row,
   never from the address: `p` only picks which owned product, and anything
   else lands on the community's home.
6. If step 4 fails for any reason: redirect to `{CIRCLE_COMMUNITY_URL}` and
   let Circle's own login take over. Log the failure to the Errors page
   without the token.

The token rides in the address because that is the method Circle documents.
The token is only the ticket for that one click: Circle gives it a one-hour
life, the store uses it within a second, and a fresh one is made on every
click. It is not how long the member stays signed in; that is Circle's own
session once the cookie is set (length to be measured in "Prove first").

A product that names groups shows "Open the community" on its library card,
and so does the thank-you page of any purchase that includes such a product.
Both link to `/community?p={that product}`.

### What the member is told

Circle sends its own invitation email at the moment the member is created. The
store's purchase email for a product that names groups adds two lines: the
community opens from the library with no password, and a separate email from
Circle lets them set a password for the Circle app.

On a phone the link stays in the browser. Circle's app claims `/c/*`,
`/home`, `/invitation*` and similar addresses on iPhone, but not
`/session/cookies`, so the member lands signed in on the mobile site with
Circle's "open in app" banner. The app has its own login, which is what the
invitation password is for.

### What staff see

The member page lists the Circle groups this store holds for the person, read
from `circle_grants`, and the email of the Circle account they are tied to.

Matching is by email, and most of Ajit's audience is already in Circle, so
some buyers will check out with a different email from their Circle one and
get a second, empty Circle account. For that the member page has one admin
action, "Use a different Circle account": staff enter the person's Circle
email, the store looks the member up, removes this store's groups from the
old member, points `circle_members` at the found one and runs the sync. It
never deactivates the duplicate; staff tidy that in Circle if they want to
(writer's call, after review). A failed sync is on the Errors page with a Retry.
`/admin` paths added here stay closed to the read-only role unless added to
`lib/viewer-paths.ts`; the member page line is read-only and needs nothing new.

### Configuration

Three values in the app's environment on Coolify, named in
`KVM8-CREDENTIALS.md`, never in the repo: `CIRCLE_ADMIN_TOKEN`,
`CIRCLE_HEADLESS_TOKEN`, `CIRCLE_COMMUNITY_URL`.

## Prove first, with real tokens on a test member

Circle documents the cookie address for iframes and webviews. Before anything
else is built, a throwaway script answers these, and the answers are written
back into this file:

1. Does the cookie address sign a member in as an ordinary redirect, in
   desktop Chrome and Safari and in iPhone Safari?
2. Does it work for a member who has not accepted the invitation yet, and does
   the invitation link still work afterwards?
3. Is an invitation sent when the email already has a Circle account?
4. What does the token call return for a member id that is not in the
   community?
5. Does a token sign-in count toward the 100 monthly active members? Circle's
   docs list the auth calls as not counting.
6. On Android, does the link open the Circle app instead of the browser?
   And on iPhone, does landing on `/c/{slug}` after the cookie address stay
   in the browser? The app claims `/c/*`.
8. How long does the Circle session last after a token sign-in?
7. If a member holds a group through a Circle paywall and this store removes
   them from it, do they lose it?

If 1 fails, this design falls back to approach 3 and the `/community` route
becomes a plain link.

## Tests

- `syncCircleAccess`: wanted and held computed from fixture rows; adds,
  removes, the 404 on removal, the search-before-create order, nothing sent
  without tokens, a failure queued and not thrown. Circle is a mocked `fetch`.
- `/community`: signed out, no grant, under View as, Circle failing, and the
  happy path's redirect and headers.
- The product editor keeps stored ids when Circle is unreachable, and a save
  that changes the groups queues one sync per holder.
- Two offers granting the same product, one of them cancelled: the member
  keeps the groups while the product is still owned.
- "Use a different Circle account": groups move to the found member and
  nothing is deactivated.

## Left to the builder

File layout, the shape of the Circle client, the wording of the card and the
email lines, and the migration number (check `ls supabase/migrations | tail
-1` and the two sibling specs first).

## Open, with the owner

- Confirm the community's web address is `https://home.greaterinside.com`
  (read from Circle's own space links, 9 Dec 2026). It shares its top domain
  with `grow.greaterinside.com`, which is what Circle advises for the cookie
  address.
- The launch program is "Founders 2027" (owner, 9 Dec 2026). Its Circle space
  and its sales page are being made now. Still to create: a Circle access
  group that opens that space, and a "Founders 2027" product in this store
  for the offer to grant; the group and the landing space are ticked on that
  product.
- The two API tokens, added to the credentials file by the owner.
- The launch date.
