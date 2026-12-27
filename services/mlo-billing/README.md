# WCCM MLO membership billing · private release candidate

**Off.** This directory is outside wccm-corporate, the Netlify publish directory.
No live migration, change to credentials or payment activation is authorized here.
Use Node 24 for service tests. In a disposable local environment with @electric-sql/pglite,
run node services/mlo-billing/approval.pg.mjs for the SQL checks.
Run `node --test services/mlo-billing/billing.test.mjs` from the repository root.
Tests use the approved amounts with synthetic account and Price IDs, in-memory SQLite and injected transports only.

## Commercial decision · 27 December 2026 PT

Owner approved USD 199 per month for one approved state plus USD 50 per additional
approved state. The only current states are CA, FL and TX. One monthly USD line per
member, quantity one. Configure distinct WCCM_PRICE_1 (19900 cents), WCCM_PRICE_2
(24900 cents), WCCM_PRICE_3 (29900 cents). The first 100 final approvals use WCCM_FOUNDING_PRICE_1,
WCCM_FOUNDING_PRICE_2 and WCCM_FOUNDING_PRICE_3 (9900/14900/19900).
Require six distinct catalog IDs, including separate $199 plans for different
cohorts. Confirm existing live catalog read-only before provisioning. Processing
is separate. No automatic change to old quotes or consents. No arbitrary monthly amount override.
USD 195 per funded file is separately priced and legally conditional. Never add
it to Stripe billing, invoices, payroll, settlement or automatic deductions here.
See [review draft and consent](MEMBERSHIP-TERMS.md). Approval of amounts does
not approve the policy text, establish eligibility or switch on collections.

## Boundaries and provisioning

- wccm-corporate/partner-with-us.html → mortgage-partner-inquiry → GR CRM and
  WCCM operations. That record is an inquiry. Never turn an email, application,
  submission ID, NMLS number or marketing tag into billing authority.
- Ourmtg/ourmtg/README.md describes shared Supabase with GRCRM.
  ourmtg/src/lib/useRole.js derives portal grants and LO workspace access separately.
  This service validates an existing bearer token at the pinned Supabase Auth user
  endpoint. The shared login by itself does not prove WCCM affiliation.
  No service role, browser database write, password or new auth account is needed here.
- A WCCM reviewer must independently verify the exact Auth UUID belongs to the
  intended individual, their active license, entity authority, employment and
  deduction rules, compensation agreement and state eligibility. Obtain explicit
  recurring amount, renewal, refund and cancellation consent with version and
  timestamp. Preserve the signed evidence in the approved records system.
- After clearance, a second authorized operator checks a dedicated WCCM membership
  Stripe Customer against that identity and records the binding in the private
  ledger. Never reuse a borrower, settlement, other merchant or unrelated customer.
  No customer creation or lookup by email is implemented here. Store only
  opaque approval and consent references. Do not put documents, NMLS, SSN,
  client information, loan identifiers or file charges in Stripe metadata.
- Provision with a parameterized private administrative operation, never a
  public form. No insert is executed by this guide. Times are UTC epoch seconds.

In reviewed Postgres staging only, use the 20261226 schema followed by the
20261227 migration. Never backfill a cohort from a mailing list. Existing offers
and agreements require separate review. Keep all prior evidence. Under a single
verified subject, stage the member with blank consent references, consent_at=0,
price='pending', standard provisional cents and independently verified states.
After final human clearance, the server operator calls
public.wccm_mlo_finalize_approval(subject, approval_ref). Never expose it to a client.
The transaction locks the member and the counter. Retries return the same ordinal.
Rollback consumes no slot. Effective termination ends the benefit without recycling
the slot. A scheduled cancellation alone does not end the benefit. Rejoining requires
manual review, standard price and fresh consent. Preserve records and do not reset
identities. Confirm concurrency under separate DB connections before deployment.
SQLite is for simulations only. No automatic cohort allocation on that adapter.

Only one WCCM tenant per ledger. Keep the subject/customer binding immutable.
Freeze terms, price and approval records while a reservation is outstanding.
For revocation, stop new checkout, expire open sessions through authorized Stripe
operations and reconcile any subscription before editing eligibility. The flag
alone does not invalidate an issued URL or stop recurring billing.

## Release gates

1. Obtain a written Stripe decision covering the described business (inquiry
   sco_Vsr6cnstmGY6gJ alone is insufficient). The amounts are approved.
   Obtain legal review and final sign-off on membership, cancellation, refunds
   and terms. The separate
   funded-file service fee requires independent legal review and accounting.
   There is no file-fee endpoint, invoice item or second line here.
2. Verify the existing WCCM Netlify and Supabase path in isolated staging,
   including reviewer roles, immutable evidence, backups and access controls.
3. After separate authorization, configure a WCCM-only restricted live key.
   Resource needs are GET /v1/account, GET /v1/prices/:id, GET /v1/subscriptions/:id,
   GET /v1/billing_portal/configurations/:id, POST /v1/checkout/sessions and
   POST /v1/billing_portal/sessions. Verify actual Stripe permission grouping and
   API version 2024-06-20 with the merchant before rollout. No payout, refund,
   price write or direct subscription write requested. Keep secrets in the
   host's server-only vault. Never log bearer tokens, URLs, signatures, payloads
   or keys. Configure six dedicated monthly USD per-unit prices and cancellation-only
   portal with period-end cancellation and no plan switching. Configure public
   terms and support details for Checkout. Check discounts, taxes and invoice
   items separately before launch. Never use a customer with pending items.
4. Prefix every server variable below with WCCM_. Set RUNTIME=production,
   MERCHANT=WCCM, ACCOUNT (verified merchant ID), 
   AUTH_ORIGIN (exact project HTTPS origin), AUTH_PUBLIC_KEY (publishable),
   RESTRICTED_KEY, SIGNING_SECRET (specific endpoint), PORTAL (configuration ID),
   PRICE_1, PRICE_2, PRICE_3, FOUNDING_PRICE_1, FOUNDING_PRICE_2, FOUNDING_PRICE_3, TERMS (signed version) and STRIPE_REVIEW_REF (written
   decision reference). Only set STRIPE_APPROVED, LEGAL_APPROVED and TARIFF_APPROVED
   to yes after independently recording each approval. Keep CHECKOUT unset.
   Protect deployment settings with change control. Flags are operator assertions.
5. Run `node services/mlo-billing/server.mjs` behind a rate-limited TLS reverse
   proxy on the WCCM origin forwarding exact POST paths to 127.0.0.1:8789.
   Do not cache. Cap bodies at 256 KiB. Disable request tracing and body logging.
   /billing/webhook requires unmodified bytes and Stripe-Signature. Register only
   direct WCCM customer.subscription.created, updated, deleted, paused and resumed
   snapshot events. Pin the endpoint API version and sync the host clock.
   /billing/checkout and /billing/cancel accept empty POSTs from the WCCM origin
   with an Authorization bearer token, no cookies or price inputs. An approved
   private client must navigate only to the returned Stripe URL. Never place
   tokens in URLs or on the public partner intake page. Success redirects to
   the existing partner page and grants nothing.
6. Before enabling sales verify merchant permissions, customer binding, Auth,
   portal, signed event delivery, retry alerts, reconciliation and manual
   cancellation support. These have only been exercised with mocks. Document
   the new private UI and customer support channel. Set CHECKOUT=enabled last,
   via a separately authorized release. Turning it off keeps webhooks and
   cancellation working with valid credentials. Provide manual cancellation
   if Auth, hosting or Stripe is unavailable.

## Operations

A one-hour reservation reuses one Stripe idempotency key. After timeout or expiry
check Stripe for completed and open sessions, invoices and subscriptions before
releasing an abandoned reservation manually. Never reset based on elapsed time.
For duplicate IDs, the receipt and review are atomic. On a concurrent version
conflict the endpoint returns 503 for Stripe retry. Unrelated customers are ignored.
Subscription updates fetch current state. Treat mismatches as incidents.
Monitor failures, the reviews table, and Stripe delivery history. Reconcile
subscription status and paid invoices daily, including disputes, failed renewal,
pause, refund, scheduled and actual cancellation. Record review disposition in
the existing restricted operations system keyed by event. No automatic emails.

A subscription status is not a paid-invoice check or an OurMTG entitlement.
The reviewer must verify cleared payment, affiliation and current authorization
before any separate grant. Schedule review at cancel_at, verify final status
and withdraw only the applicable benefit through approved procedures. Never
delete loan records or change statutory record access on cancellation. OurMTG
automation and live customer validation require separate work and approval.

## Existing hosting assessment

The WCCM Netlify project westccmortgage serves wccm-corporate. Keep static
intake there. The rate-sheet Cloudflare Worker serves a different purpose.
Neither is verified as a durable private Node/SQLite host. Do not deploy the
ledger to a function's temporary disk or reuse another service's credentials.

First evaluate existing WCCM Netlify Functions plus the shared GR CRM/OurMTG
Supabase project. This can avoid a new hosting purchase only if the owners
approve isolation and existing plan limits cover requests, backups and storage.
Use a private billing schema with dedicated least-privilege database access.
Deny browser roles and unrelated tenants access. Replace SQLite transactions
with audited Postgres operations for eligibility + reservation, and receipt +
versioned update + review insertion. Enforce unique customer, subscription,
attempt and event IDs. Keep Stripe calls outside transactions. Replace the
loopback HTTP wrapper with raw-body-preserving functions and test concurrency,
retries, restore and cost ceilings before cutover. No migration, project access
grant or hosting purchase is included. The current code still requires the
single-host option above unless that adapter is implemented and authorized.

### First-payment retry checklist (private)
- Verify the pinned Stripe API permits subscription retrieval with latest_invoice expanded.
  Check the signed event against the current WCCM customer, attempt, subscription,
  item and invoice. No entitlement on incomplete payment or a return URL.
- Release an unpaid attempt only on verified incomplete_expired with a void,
  zero-paid first invoice. A local timeout never suffices. Archive the old ID
  and attempt atomically, keep the approval number and immutable evidence,
  then recheck eligibility, gates and fresh exact consent. No automatic retry.
- Replay duplicate and delayed events before and after the replacement payment.
  Verify a single active subscription blocks new reservations. Route ambiguous
  states to review. Scheduled cancellation alone does not end founding status.
  After paid membership ends, re-entry requires manual review and standard terms.
- Before release, run the local approval.pg.mjs check and an isolated concurrent
  database check. Verify Stripe invoice permissions and event shapes separately.
  Never apply this draft directly to existing records without review.
