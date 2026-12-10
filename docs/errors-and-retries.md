# Errors and retries

Every outbound side effect in this store is best-effort: tagging, connected-app
provisioning, the CRM feed. They run *after* the card has been charged, so an
outage at ActiveCampaign must never fail a paid order.

The cost of that was silence. A failure reached `console.error` in a container
nobody reads, and the first symptom was a customer saying they never got access.

## Where to look

**Admin → Errors.** Unresolved first, newest first.

| State | Meaning |
|---|---|
| **Retry n/5** | Queued. Will run again by itself |
| **Gave up** | Five attempts failed. Needs a human — it stays listed |
| **Resolved** | A retry eventually worked. Kept as evidence it had been failing |
| **Log only** | Recorded, not replayable |

"Gave up" deliberately stays **unresolved**: giving up must not mean forgetting.

## Retry schedule

Backoff in minutes: **1, 5, 15, 60, 180** — five attempts over about four hours.
Front-loaded because most failures are a blip that clears in minutes; the long
tail is for a provider genuinely being down, where hammering it helps nobody.

Every job is safe to run twice. Tagging a contact that is already tagged is a
no-op in ActiveCampaign, entitlement pushes are declarative state rather than
increments, and CRM events carry their own ids.

## Setting up the sweep

The queue only drains when something calls it.

**1. Add a secret to Coolify** (generate it yourself — `openssl rand -base64 32`):

```
CRON_SECRET=<your value>
```

**2. Add a scheduled task** — Coolify → gi-membership → Scheduled Tasks:

| Field | Value |
|---|---|
| Name | `retry-failed-jobs` |
| Frequency | `*/5 * * * *` |
| Timeout | `300` |
| Container name | leave empty (defaults to the app container) |

Command, one line:

```
node -e "fetch('http://127.0.0.1:3000/api/cron/retry',{method:'POST',headers:{authorization:'Bearer '+process.env.CRON_SECRET}}).then(async r=>console.log(r.status, await r.text()))"
```

**Not curl — the container does not have it.** `node` is present and has fetch
built in. A curl command here fails silently every five minutes and the only
symptom is a queue that never drains.

It calls 127.0.0.1:3000 rather than the public domain: the task runs inside the
app container, so this skips DNS and the proxy and never leaves the box.

The secret is read from the container's own environment, so it lives on the
app's Environment Variables page — the same one as the Stripe keys — and never
appears in the task definition. Bearer header rather than a query string: a
secret in a URL ends up in access logs, proxy logs and browser history.

Without the cron, nothing retries automatically — but everything is still
recorded, and **Try again now** on each row works by hand. That button runs the
same sweep the cron does, so it cannot mislead you about whether the automatic
retry would succeed.

## What is queued

| Source | Retryable |
|---|---|
| `activecampaign` | Yes — the exact tag call is replayed |
| `app_entitlement` | Yes |
| `crm_event` | Yes |
| `circle` (`circle_sync`) | Yes. The member's Circle groups are worked out again from what they own at that moment; the payload is only whose. A failed "Open the community" sign-in is logged under the same source, log only |

## Still missing

- **Nothing alerts.** You have to look at the page. An email or Slack ping on
  "gave up" would be the next thing worth adding.
- **Stripe webhooks are not queued here** — Stripe does its own retries.

## Every scheduled task on this deploy

Coolify → gi-membership → Scheduled Tasks. All of them run the same shape: a
`node -e` fetch to `127.0.0.1:3000` with the bearer secret read from the
container's own environment. Container field `r11f09w16h8afmpt0ilxey2q`.

| Name | Route | Frequency | What breaks without it |
|---|---|---|---|
| `retry-failed-jobs` | `/api/cron/retry` | `*/5 * * * *` | the queue never drains |
| `retry-sweep` | `/api/cron/retry` | `*/5 * * * *` | duplicate of the above |
| `sync-subscriptions` | `/api/cron/sync-subscriptions` | `10 3 * * *` | a missed webhook leaves a subscription's status, trial end and next charge stale forever |
| `backfill-renewals` | `/api/cron/backfill-renewals` | `40 3 * * *` | a renewal Stripe charged but never delivered is money with no order; it also repairs a renewal's date |
| `prune-visits` | `/api/cron/prune-visits` | `20 4 * * 0` | `visits` only grows |
| `trial-reminders` | `/api/cron/trial-reminders` | `5 * * * *` | nobody is warned before their trial converts |
| `reconcile-money` | `/api/cron/reconcile-money` | `10 4 * * *` | an order marked refunded that Stripe never refunded, a Stripe refund we never recorded, or a renewal with no order goes unnoticed until a member says so (`lib/money-reconcile.ts`; `?dry=1` reports without recording) |

`POST /api/cron/backfill-ac-tags` exists but is deliberately NOT scheduled. It
is a repair for the 22 Sep 2026 gap where offer-page purchases never reached
ActiveCampaign, and a real run starts nurture sequences for real people. Run
it by hand, with `?dry=1` first.

`retry-failed-jobs` and `retry-sweep` are the same job twice, five minutes
apart from each other by chance. Harmless (the queue claims its rows) but
wasteful, and one of them should go.

`trial-reminders` runs hourly, not daily, because the reminder is due one day
before a trial ends and trials end at every hour of the clock. Stripe's own
`customer.subscription.trial_will_end` fires a fixed three days out and cannot
be moved — measured 22 Sep 2026 across twenty live events, every one at
exactly 3.00 days — so that event is now an explicit no-op in the webhook and
the send is ours.

`sync-subscriptions` runs before `backfill-renewals` on purpose: the backfill
walks the subscription ids the sync just refreshed.

`retry-sweep` also runs post-purchase flows (lib/post-purchase-sequences.ts).
First `requeueMissedSequences` processes paid orders from the last two hours
whose purchase lines were never processed for flows (`order_items.post_purchase_flows_at` empty,
no open upsell, and with the welcome on, only orders whose welcome has gone).
Then `sendDueSequenceEmails` sends up to 50 due emails, each claimed before
sending. A send the provider refuses is marked `failed`, logged here as
`post_purchase_sequence`, and ends that buyer's chain; an error before
delivery puts the email back half an hour later and logs it.
`sendPostPurchaseIfDue` processes each order for flows once the checkout is
over, whether or not the welcome is on.
