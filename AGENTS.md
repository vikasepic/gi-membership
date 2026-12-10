<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# How this repo is worked

This file is loaded into every Claude Code session in this repo, on every
machine, after every pull. It is the shared memory. Keep it short: rules that
cost a round when forgotten, and pointers to the docs that hold the depth.
When a review costs you a round, add the lesson to `docs/lessons.md` in the
same PR — that is how the next person's Claude avoids your mistake.

## Shipping

- **Announce before every push to `main`.** A push deploys production through
  Coolify. Send the 60-second notice (`POST /api/deploy-notice`, bearer
  `CRON_SECRET`), wait the full 60 seconds, then push. The only bypass is the
  exact phrase `push system override` from the owner.
- **Migrations do not run on deploy.** There is no migrate step in the
  Dockerfile. Apply the migration to production by hand *before* the image
  that reads the column serves traffic, then `notify pgrst, 'reload schema';`
  so PostgREST sees it. Order matters: a column written after a card is
  charged, on a schema the API does not know, charges the buyer and fails the
  order. Check `ls supabase/migrations | tail -1` *and* any open spec before
  numbering a new one.
- **Local green is not CI green.** `.env.local` supplies the service key, so
  every test that reaches the database passes here and fails on CI. After
  every push: `gh run list --branch main --limit 1`. To reproduce CI: move
  `.env.local` aside and run the file.
- **Run the FULL suite before every push, and gate on the runner's own exit
  status.** A targeted run cannot see the test in another file that guards
  what you changed. `npx vitest run | grep … && git push` pushes a red suite —
  grep exits 0 when it finds the failure line. `set -o pipefail`, or run the
  suite bare and check `$?`.
- **Run `npm run lint` before every push as well.** CI runs it first, and one
  lint error fails the run before a single test. Vitest and `tsc` do not see
  what it sees: a function named `use…` outside a component is a hooks error.
- **Stripe is LIVE in production.** Local is test mode. The Stripe account is
  shared with five other apps — their charges dominate the payments list;
  filter on `metadata["store_created"]:"true"`.
- **Never print a secret.** Credentials live outside this repo; reference
  them by name, read them into a shell variable, never echo them.
- A worktree needs a real `npm ci`. A symlinked `node_modules` breaks
  Turbopack; the fix is the install, never a `turbopack.root` in the
  production config.

## Code that bites

- **`new Map(array)` is last-wins.** Concatenating "products then offers" and
  expecting the product to win a key collision gives you the offer. Build
  first-wins explicitly and say why.
- **CHECK constraints are invisible to tsc, vitest and `next build`.** A
  feature can be green everywhere and unable to save. Read the migration.
- **PostgREST truncates at 1000 rows silently**, and your `ORDER BY` decides
  which rows vanish. Use `allRows` (lib/traffic.ts) for anything that grows.
- **Integration suites share one local store and run in parallel.** Any
  unordered pick can grab another suite's fixture. Order every query that
  picks one row; prefix fixtures `zz-` with a timestamp; clean up in
  `afterAll` in FK order. A test that sits outside its
  `describe.skipIf(!canRun)` block runs on CI with no database.
- **Every value read off a URL is a whitelist, never a parse.** It selects a
  view or a comparator; an unrecognised value picks the default.
- **Counting is fire-and-forget** (`void recordPageHit(...)`) and everything in
  `lib/traffic.ts` swallows its own errors — it runs on pages that take money.
- **A test must be able to fail.** `textContent` never contains markup, so
  `not.toContain(">4<")` passes forever; a comment naming an assertion's
  target does not test it; a source-text assertion is not a behaviour test.
- **A page's bands are a fixed list in `lib/page-sections.ts`**, and render
  order comes from that list, not the `position` column (`lib/pages.ts`). A
  stored row whose `section_key` is not in it is silently dropped — not an
  error, it just never renders.
- **A `text` block is centred by default.** Give one a `max-width` and it
  centres in the column's spare room — invisibly at desktop, 86px off once
  stacked. State `blockAlign: "left"`. Heights never catch this; diff `x`.
- **Saving a page writes a draft.** `page_sections.draft` and `page_settings.draft`
  are what the editor and `?preview=1` read; visitors read the live columns,
  and only `publishPage()` moves one into the other. See `docs/lessons.md`.
- **A renewal order has no PaymentIntent**; it is keyed on `stripe_invoice_id`.
  "No PaymentIntent" never means "$0 order". New kinds of order reach every
  old reader of `orders`; grep them. Stripe, not `orders.status`, says
  whether money went back. See `docs/lessons.md`, 1 Oct.
- **Nothing in the library charges.** One tap on a saved card is for upsells
  only; every other buy goes through the sales page and checkout (owner, 1 Oct).
- **Behind the proxy, `req.url` is the container.** Redirect with a relative
  `Location`, never `new URL(path, req.url)`.
- **Editor JSON is not plain data.** ProseMirror `attrs` have a null
  prototype; React sends them to a server action as placeholders and the
  server throws. Round-trip through JSON first (`docOf`).
- **A grant records its target at that moment.** Fix an offer's grant before
  granting anyone; a wrong one means revoke, then re-grant.
- **A read-only person (`users.is_viewer`) opens only the paths in
  `lib/viewer-paths.ts`.** A new admin page is closed to them until it is
  added there, and a page on the list calls `requireViewer()` itself. Nothing
  that writes ever does: every action and write route keeps `requireAdmin()`,
  which a viewer never passes.
- **Circle access is `lib/circle-sync.ts` and nothing else.** Groups sit on
  a product, or on an offer that gives no product; never read them off a
  product row's `offer_id`. The store only removes a group it added
  (`circle_grants.ours`), and nothing may ever delete, ban or deactivate a
  Circle member: that cancels what Circle bills them for. A new way to give
  or take access needs no Circle call of its own (the five-minute sweep
  finds it), but call `syncCircleAccess(userId)` if it should be instant.
- **After any deploy, a tab left open breaks on its next navigation** (404 or
  a dead link). Hard-refresh before debugging. `deploymentId` in
  `next.config.ts` is what makes that a reload instead of a 404 — keep it.

## Where the depth is

| Read this when | File |
|---|---|
| Handing a page design to this repo, or porting one | `docs/design-handoff.md` |
| Adding or changing a built-in app (runs in this codebase) | `docs/builtin-apps.md` |
| Connecting an external app over the bridge | `docs/connecting-a-new-app.md`, `docs/app-bridge-contract.md` |
| Products, offers, bumps, upsells, prices | `docs/products-and-offers.md`, `docs/upsell-pages.md` |
| Schema and every migration's why | `docs/DATABASE.md` |
| Deploying, secrets, going live | `docs/going-live.md` |
| Errors, retries, the queue | `docs/errors-and-retries.md` |
| Before touching payments, migrations or tests | `docs/lessons.md` |
| Design decisions behind a feature | `docs/superpowers/specs/` |
