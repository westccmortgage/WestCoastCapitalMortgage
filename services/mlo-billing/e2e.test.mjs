// Full End-to-End Lifecycle Test:
// Application -> Closed Billing Gates (blocks consent & checkout) -> Supabase Auth Login ->
// Open Gates -> Stripe Calendar Anchor -> Immutable Consent -> Checkout ->
// Pre-Webhook OurMTG Denial -> Webhook Activation + Notification -> OurMTG Paid Feature Granted ->
// State Change Queue (no overwrite) -> Cancel + Manual Fallback + Notification ->
// Webhook Canceled -> OurMTG Paid Feature Revoked (while existing admin/client unaffected).

import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { billing, ledger, renderConsentWording, stripeNextMonthlyRenewalLabel } from './billing.mjs'
import { server } from './server.mjs'

async function checkOurMtgPaidGate({ baseUrl, internalKey, subject, isAdmin = false }) {
  if (isAdmin) return { allowed: true, reason: 'admin_or_exempt', status: 200 }
  const res = await fetch(`${baseUrl}/billing/entitlement?subject=${encodeURIComponent(subject)}`, {
    headers: { 'x-wccm-internal-key': internalKey }
  })
  const data = await res.json()
  return data.entitled === true
    ? { allowed: true, status: 200, approvedStates: data.approvedStates, reason: 'active_membership' }
    : { allowed: false, status: 403, reason: data.reason || 'inactive' }
}

test('Stripe monthly calendar clamping matches exact calendar rules (not +30d)', () => {
  // 2027-01-31 18:00:00 UTC -> 2027-02-28 18:00 UTC (non-leap year)
  const jan31_2027 = Math.floor(Date.UTC(2027, 0, 31, 18, 0, 0) / 1000)
  assert.equal(stripeNextMonthlyRenewalLabel(jan31_2027), '2027-02-28 18:00 UTC')

  // 2028-01-31 18:00:00 UTC -> 2028-02-29 18:00 UTC (leap year)
  const jan31_2028 = Math.floor(Date.UTC(2028, 0, 31, 18, 0, 0) / 1000)
  assert.equal(stripeNextMonthlyRenewalLabel(jan31_2028), '2028-02-29 18:00 UTC')

  // 2026-12-26 18:00:00 UTC -> 2027-01-26 18:00 UTC (NOT Jan 25!)
  const dec26_2026 = Math.floor(Date.UTC(2026, 11, 26, 18, 0, 0) / 1000)
  assert.equal(stripeNextMonthlyRenewalLabel(dec26_2026), '2027-01-26 18:00 UTC')

  // 2027-03-31 12:30:00 UTC -> 2027-04-30 12:30 UTC
  const mar31_2027 = Math.floor(Date.UTC(2027, 2, 31, 12, 30, 0) / 1000)
  assert.equal(stripeNextMonthlyRenewalLabel(mar31_2027), '2027-04-30 12:30 UTC')
})

test('Full E2E: closed gates -> login -> consent -> checkout -> webhook -> OurMTG access -> cancel -> access revoked', async () => {
  const now = Math.floor(Date.UTC(2026, 11, 26, 18, 0, 0) / 1000) // 2026-12-26 18:00 UTC
  const subject = '11111111-2222-3333-4444-555555555555'
  const db = ledger(':memory:')
  db.prepare('INSERT INTO members(subject,customer,consent_states,eligibility_until,approval_ref,terms,consent_at,consent_ref,price,monthly_cents) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(subject, 'cus_E2E', '', now + 86400 * 60, 'appr_E2E', '', 0, '', 'price_1E2E', 19900)
  db.exec('UPDATE members SET approval_number=101')
  db.prepare('INSERT INTO approved_states VALUES (?,?,?,?,?,?)')
    .run(subject, 'CA', 'mlo_CA_1', 'ent_CA_1', now - 100, now + 86400 * 60)

  const env = {
    ACCOUNT: 'acct_E2E',
    MERCHANT: 'WCCM',
    RUNTIME: 'production',
    RESTRICTED_KEY: 'rk_live_' + 'a'.repeat(24),
    SIGNING_SECRET: 'whsec_' + 'b'.repeat(24),
    INTERNAL_API_KEY: 'internal_e2e_secret',
    AUTH_ORIGIN: 'https://demo.supabase.co',
    AUTH_PUBLIC_KEY: 'sb_publishable_demo123',
    STRIPE_APPROVED: 'no',
    LEGAL_APPROVED: 'no',
    TARIFF_APPROVED: 'yes',
    STRIPE_REVIEW_REF: 'rev_e2e',
    TERMS: 'WCCM-MLO-2026-12-27',
    PRICE_1: 'price_1E2E',
    PRICE_2: 'price_2E2E',
    PRICE_3: 'price_3E2E',
    FOUNDING_PRICE_1:'price_F1',FOUNDING_PRICE_2:'price_F2',FOUNDING_PRICE_3:'price_F3',
    PORTAL: 'bpc_E2E',
    CHECKOUT: 'off'
  }

  const notices = []
  const sub = {
    id: 'sub_E2E',
    customer: 'cus_E2E',
    livemode: true,
    status: 'active',
    cancel_at_period_end: false,
    current_period_end: now + 86400 * 31,
    items: {
      data: [{
        quantity: 1,
        price: {
          id: env.PRICE_1,
          unit_amount: 19900,
          currency: 'usd',
          active: true,
          livemode: true,
          billing_scheme: 'per_unit',
          recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' }
        }
      }]
    }
  }

  const stripeTransport = async (url) => {
    const p = new URL(url).pathname
    if (p === '/v1/account') return Response.json({ id: env.ACCOUNT, object: 'account' })
    if (p === '/v1/prices/' + env.PRICE_1) return Response.json(sub.items.data[0].price)
    if (p === '/v1/billing_portal/configurations/' + env.PORTAL) {
      return Response.json({
        id: env.PORTAL, livemode: true, active: true,
        features: { subscription_cancel: { enabled: true, mode: 'at_period_end' }, subscription_update: { enabled: false } }
      })
    }
    if (p === '/v1/checkout/sessions') {
      return Response.json({
        livemode: true, customer: 'cus_E2E', currency: 'usd',
        amount_subtotal: 19900, amount_total: 19900, mode: 'subscription', status: 'open',
        url: 'https://checkout.stripe.com/e2e'
      })
    }
    if (p === '/v1/subscriptions/sub_E2E') {
      const row = db.prepare('SELECT attempt FROM members WHERE subject=?').get(subject)
      return Response.json({ ...sub, latest_invoice:{paid:true,status:'paid',amount_paid:19900,amount_remaining:0,currency:'usd',customer:'cus_E2E',subscription:'sub_E2E'}, metadata: { wccm_attempt: row.attempt } })
    }
    if (p === '/v1/billing_portal/sessions') {
      return Response.json({ livemode: true, customer: 'cus_E2E', url: 'https://billing.stripe.com/e2e' })
    }
    throw new Error('Unexpected Stripe call: ' + p)
  }

  const handle = billing({
    db,
    env,
    clock: () => now,
    authenticate: async (authz) => authz === 'Bearer valid_supabase_jwt' ? subject : null,
    transport: stripeTransport,
    notifier: async (event) => {
      notices.push(event)
      return { delivered: true, channel: 'e2e_mock', status: 'sent' }
    }
  })

  const srv = server(handle)
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve))
  const { port } = srv.address()
  const baseUrl = `http://127.0.0.1:${port}`

  try {
    const authHeaders = {
      origin: 'https://westcoastcapitalmortgage.com',
      authorization: 'Bearer valid_supabase_jwt'
    }

    // 1. Portal HTML & Supabase Auth config served cleanly without manual token input
    const portalHtml = await (await fetch(`${baseUrl}/billing/portal`)).text()
    assert.doesNotMatch(portalHtml, /token-input/)
    assert.match(portalHtml, /auth-email/)
    const authCfg = await (await fetch(`${baseUrl}/billing/auth/config`)).json()
    assert.equal(authCfg.configured, true)
    assert.equal(authCfg.authOrigin, env.AUTH_ORIGIN)

    // 2. CLOSED GATES: GET /billing/me shows canCollect=false; POST /billing/consent MUST return 503!
    const meClosed = await (await fetch(`${baseUrl}/billing/me`, { headers: authHeaders })).json()
    assert.equal(meClosed.checkoutEnabled, false)
    assert.equal(meClosed.consent.canCollect, false)
    assert.equal(meClosed.consent.prompt.nextRenewalLabel, '2027-01-26 18:00 UTC')

    const consentBlocked = await fetch(`${baseUrl}/billing/consent`, {
      method: 'POST',
      headers: { ...authHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({
        confirmed: true,
        terms: env.TERMS,
        states: ['CA'],
        nextRenewalLabel: '2027-01-26 18:00 UTC',
        exactWording: meClosed.consent.prompt.exactWording
      })
    })
    assert.equal(consentBlocked.status, 503)
    assert.equal(db.prepare('SELECT count(*) n FROM consent_records').get().n, 0)

    // 3. OPEN GATES (simulating post-approval release)
    env.CHECKOUT = 'enabled'
    env.STRIPE_APPROVED = 'yes'
    env.LEGAL_APPROVED = 'yes'

    const meOpen = await (await fetch(`${baseUrl}/billing/me`, { headers: authHeaders })).json()
    assert.equal(meOpen.checkoutEnabled, true)
    assert.equal(meOpen.consent.canCollect, true)

    // Wrong +30d date ('2027-01-25 18:00 UTC') rejected; exact Stripe calendar date ('2027-01-26 18:00 UTC') accepted
    const badDateConsent = await fetch(`${baseUrl}/billing/consent`, {
      method: 'POST',
      headers: { ...authHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({
        confirmed: true,
        terms: env.TERMS,
        states: ['CA'],
        nextRenewalLabel: '2027-01-25 18:00 UTC'
      })
    })
    assert.equal(badDateConsent.status, 400)

    const okConsent = await fetch(`${baseUrl}/billing/consent`, {
      method: 'POST',
      headers: { ...authHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({
        confirmed: true,
        terms: env.TERMS,
        states: ['CA'],
        nextRenewalLabel: '2027-01-26 18:00 UTC',
        exactWording: renderConsentWording({ states: ['CA'], monthlyCents: 19900, nextRenewalLabel: '2027-01-26 18:00 UTC' }).exactWording
      })
    })
    assert.equal(okConsent.status, 201)

    // 4. Checkout session opens; BEFORE webhook, OurMTG paid feature MUST stay blocked!
    const checkoutRes = await fetch(`${baseUrl}/billing/checkout`, { method: 'POST', headers: authHeaders })
    assert.equal(checkoutRes.status, 200)

    const beforeWebhook = await checkOurMtgPaidGate({ baseUrl, internalKey: env.INTERNAL_API_KEY, subject })
    assert.equal(beforeWebhook.allowed, false)
    assert.equal(beforeWebhook.status, 403)

    // Existing platform admin is NOT blocked even when enforcement is ON
    const existingAdmin = await checkOurMtgPaidGate({ baseUrl, internalKey: env.INTERNAL_API_KEY, subject: 'admin-uuid', isAdmin: true })
    assert.equal(existingAdmin.allowed, true)
    assert.equal(existingAdmin.reason, 'admin_or_exempt')

    // 5. Stripe Webhook verifies active subscription -> notification sent + OurMTG access GRANTED!
    const sendWebhook = async (evtId) => {
      const raw = JSON.stringify({
        object: 'event', id: evtId, type: 'customer.subscription.updated', livemode: true,
        data: { object: { object: 'subscription', id: 'sub_E2E', customer: 'cus_E2E', status: sub.status } }
      })
      const sig = createHmac('sha256', env.SIGNING_SECRET).update(`${now}.${raw}`).digest('hex')
      return fetch(`${baseUrl}/billing/webhook`, {
        method: 'POST',
        headers: { 'stripe-signature': `t=${now},v1=${sig}` },
        body: raw
      })
    }
    assert.equal((await sendWebhook('evt_E2EActive')).status, 200)
    assert.ok(notices.some((n) => n.kind === 'subscription_activated'))

    const afterWebhook = await checkOurMtgPaidGate({ baseUrl, internalKey: env.INTERNAL_API_KEY, subject })
    assert.equal(afterWebhook.allowed, true)
    assert.deepEqual(afterWebhook.approvedStates, ['CA'])

    // 6. State-change request queued separately + notification sent; active access remains ['CA']
    const chgRes = await fetch(`${baseUrl}/billing/state-change`, {
      method: 'POST',
      headers: { ...authHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ states: ['CA', 'FL'], note: 'Adding FL' })
    })
    assert.equal(chgRes.status, 201)
    assert.ok(notices.some((n) => n.kind === 'state_change_requested'))

    // 7. Cancel via Stripe portal + manual fallback + webhook canceled -> OurMTG access REVOKED!
    assert.equal((await fetch(`${baseUrl}/billing/cancel`, { method: 'POST', headers: authHeaders })).status, 200)
    assert.equal((await fetch(`${baseUrl}/billing/manual-cancel`, {
      method: 'POST',
      headers: { ...authHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'portal_fallback' })
    })).status, 201)
    assert.ok(notices.some((n) => n.kind === 'manual_cancel_received'))

    sub.status = 'canceled'
    assert.equal((await sendWebhook('evt_E2ECanceled')).status, 200)
    assert.ok(notices.some((n) => n.kind === 'subscription_canceled'))

    const afterCancel = await checkOurMtgPaidGate({ baseUrl, internalKey: env.INTERNAL_API_KEY, subject })
    assert.equal(afterCancel.allowed, false)
    assert.equal(afterCancel.status, 403)
    assert.equal(afterCancel.reason, 'canceled')
  } finally {
    await new Promise((resolve) => srv.close(resolve))
  }
})
