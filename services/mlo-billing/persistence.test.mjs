// Tests for:
// 1. Durable Supabase Postgres store (REST + ACID RPCs) across cold restarts & parallel requests.
// 2. Netlify Function preview routes (/billing/portal, /billing/*) with zero /tmp SQLite fallback.
// 3. On-disk SQLite WAL persistence across close/reopen restart (not :memory:).
// 4. Shared MLO outreach queue deduplication and hard 50/day daily cap.

import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { auditRenewals, billing, ledger, renderConsentWording, stripeNextMonthlyRenewalLabel } from './billing.mjs'
import { createNetlifyBillingHandler } from './netlify-function.mjs'
import { createSupabaseStore, memberSnapshot } from './store.mjs'
import { planSharedQueue } from './outreach-queue.mjs'

// In-process PostgREST + Postgres RPC simulator sharing durable state across cold-started instances
function createPersistentSupabaseMock(seed) {
  const tables = {
    wccm_mlo_members: new Map([[seed.member.subject, { ...seed.member }]]),
    wccm_mlo_approved_states: [...seed.states.map(s => ({ ...s }))],
    wccm_mlo_receipts: new Map(),
    wccm_mlo_reviews: new Map(),
    wccm_mlo_consent_records: new Map(),
    wccm_mlo_state_change_requests: [],
    wccm_mlo_manual_cancel_requests: [],
    wccm_mlo_notifications: []
  }

  const transport = async (url, opts = {}) => {
    const u = new URL(url)
    const p = u.pathname
    const body = opts.body ? JSON.parse(opts.body) : null

    if (p === '/rest/v1/wccm_mlo_members') {
      const subEq = u.searchParams.get('subject')
      const cusEq = u.searchParams.get('customer')
      const statusEq = u.searchParams.get('status')
      let rows = [...tables.wccm_mlo_members.values()]
      if (subEq?.startsWith('eq.')) rows = rows.filter(r => r.subject === subEq.slice(3))
      if (cusEq?.startsWith('eq.')) rows = rows.filter(r => r.customer === cusEq.slice(3))
      if (statusEq?.startsWith('eq.')) rows = rows.filter(r => r.status === statusEq.slice(3))
      return Response.json(rows)
    }
    if (p === '/rest/v1/wccm_mlo_approved_states') {
      const subEq = u.searchParams.get('subject')
      const rows = tables.wccm_mlo_approved_states
        .filter(r => !subEq || r.subject === subEq.slice(3))
        .sort((a, b) => a.state.localeCompare(b.state))
      return Response.json(rows)
    }
    if (p === '/rest/v1/wccm_mlo_receipts') {
      const evEq = u.searchParams.get('event')?.slice(3)
      return Response.json(tables.wccm_mlo_receipts.has(evEq) ? [{ event: evEq }] : [])
    }
    if (p === '/rest/v1/wccm_mlo_state_change_requests') {
      const subEq = u.searchParams.get('subject')?.slice(3)
      return Response.json(tables.wccm_mlo_state_change_requests.filter(r => r.subject === subEq))
    }
    if (p === '/rest/v1/wccm_mlo_manual_cancel_requests') {
      const subEq = u.searchParams.get('subject')?.slice(3)
      return Response.json(tables.wccm_mlo_manual_cancel_requests.filter(r => r.subject === subEq))
    }
    if (p === '/rest/v1/wccm_mlo_notifications') {
      if (opts.method === 'POST') {
        tables.wccm_mlo_notifications.push(body)
        return new Response(null, { status: 204 })
      }
      const subEq = u.searchParams.get('subject')?.slice(3)
      return Response.json(tables.wccm_mlo_notifications.filter(r => r.subject === subEq))
    }

    // ACID Postgres RPCs
    if (p === '/rest/v1/rpc/wccm_mlo_record_consent') {
      const m = tables.wccm_mlo_members.get(body.p_subject)
      if (!m || m.subscription || m.status || m.attempt) return Response.json({ ok: false, status: 409 })
      tables.wccm_mlo_consent_records.set(body.p_consent_ref, { ...body })
      Object.assign(m, {
        consent_states: body.p_approved_states,
        terms: body.p_terms,
        consent_at: body.p_consented_at,
        consent_ref: body.p_consent_ref,
        price: body.p_price,
        monthly_cents: body.p_monthly_cents,
        version: m.version + 1
      })
      return Response.json({ ok: true })
    }
    if (p === '/rest/v1/rpc/wccm_mlo_reserve_checkout') {
      const m = tables.wccm_mlo_members.get(body.p_subject)
      if (!m || m.subscription || m.status || memberSnapshot(m) !== body.p_expected_snapshot) {
        return Response.json({ ok: false, status: 409 })
      }
      if (!m.attempt) {
        if (m.eligibility_until <= body.p_expires) return Response.json({ ok: false, status: 403 })
        m.attempt = body.p_attempt
        m.started = body.p_now
        m.expires = body.p_expires
        m.reserved_consent = body.p_expected_snapshot
      }
      if (m.reserved_consent !== body.p_expected_snapshot || m.expires <= body.p_now || m.eligibility_until < m.expires) {
        return Response.json({ ok: false, status: 409 })
      }
      return Response.json({ ok: true, member: { ...m } })
    }
    if (p === '/rest/v1/rpc/wccm_mlo_apply_webhook') {
      if (tables.wccm_mlo_receipts.has(body.p_event)) return Response.json({ ok: true, duplicate: true })
      const m = tables.wccm_mlo_members.get(body.p_subject)
      if (!m || m.version !== body.p_expected_version || m.customer !== body.p_expected_customer ||
          m.attempt !== body.p_expected_attempt || m.price !== body.p_expected_price ||
          m.monthly_cents !== body.p_expected_monthly_cents) {
        return Response.json({ ok: false, status: 503 })
      }
      tables.wccm_mlo_receipts.set(body.p_event, body.p_received)
      if (body.p_update_sub) {
        m.subscription = body.p_subscription
        m.status = body.p_status
        if(m.status==='active')m.paid_once=true
        m.cancel_at = body.p_cancel_at
        m.version += 1
      } else {
        m.status = 'review'
        m.version += 1
      }
      tables.wccm_mlo_reviews.set(body.p_event, { subject: body.p_subject, reason: body.p_review_reason })
      return Response.json({ ok: true, duplicate: false })
    }
    if (p === '/rest/v1/rpc/wccm_mlo_request_state_change') {
      tables.wccm_mlo_state_change_requests.push({
        id: body.p_id, subject: body.p_subject, current_states: body.p_current_states,
        requested_states: body.p_requested_states, proposed_monthly_cents: body.p_proposed_monthly_cents,
        status: 'pending_review', requested_at: body.p_requested_at, note: body.p_note
      })
      tables.wccm_mlo_reviews.set('state_change:' + body.p_id, { subject: body.p_subject, reason: 'state_change_requested' })
      return Response.json({ ok: true })
    }
    if (p === '/rest/v1/rpc/wccm_mlo_request_manual_cancel') {
      tables.wccm_mlo_manual_cancel_requests.push({
        id: body.p_id, subject: body.p_subject, subscription: body.p_subscription,
        channel: body.p_channel, requested_at: body.p_requested_at,
        effective_target_at: body.p_effective_target_at, status: 'received'
      })
      tables.wccm_mlo_reviews.set('manual_cancel:' + body.p_id, { subject: body.p_subject, reason: 'manual_cancel_requested' })
      return Response.json({ ok: true })
    }

    throw new Error('Unhandled Supabase mock path: ' + p)
  }

  return { tables, transport }
}

test('netlify-function fails closed without persistent Supabase config (no /tmp sqlite fallback) and serves preview portal', async () => {
  const handler = createNetlifyBillingHandler({ CONTEXT: 'deploy-preview', WCCM_RUNTIME: 'production', WCCM_MERCHANT: 'WCCM' })
  // Portal HTML still loads cleanly with noindex
  const portalRes = await handler(new Request('https://deploy-preview-9--wccm.netlify.app/billing/portal'))
  assert.equal(portalRes.status, 200)
  assert.equal(portalRes.headers.get('x-robots-tag'), 'noindex, nofollow')
  // API fails closed 503 when Supabase is not configured
  const apiRes = await handler(new Request('https://deploy-preview-9--wccm.netlify.app/billing/me', {
    headers: { origin: 'https://deploy-preview-9--wccm.netlify.app', authorization: 'Bearer x' }
  }))
  assert.equal(apiRes.status, 503)
  const errBody = await apiRes.json()
  assert.equal(errBody.error, 'persistent_supabase_store_not_configured')
})

test('Supabase store survives cold restarts and parallel checkout/webhook requests with zero data loss', async () => {
  const now = Math.floor(Date.UTC(2026, 11, 26, 18, 0, 0) / 1000)
  const subject = '22222222-3333-4444-5555-666666666666'
  const supa = createPersistentSupabaseMock({
    member: {
      approval_number:101, subject, customer: 'cus_Supa1', consent_states: '', eligibility_until: now + 86400 * 60,
      approval_ref: 'appr_1', terms: '', consent_at: 0, consent_ref: '', price: 'price_1S',
      monthly_cents: 19900, attempt: null, started: null, expires: null, reserved_consent: null,
      subscription: null, status: null, cancel_at: null, version: 0
    },
    states: [{ subject, state: 'CA', mlo_ref: 'mlo_1', entity_ref: 'ent_1', reviewed_at: now - 50, valid_until: now + 86400 * 60 }]
  })

  const stripeCalls = []
  const subState = { status: 'active' }
  const combinedTransport = async (url, opts) => {
    if (url.startsWith('https://demo.supabase.co/')) return supa.transport(url, opts)
    const p = new URL(url).pathname
    stripeCalls.push({ path: p, key: opts?.headers?.['Idempotency-Key'] })
    if (p === '/v1/account') return Response.json({ id: 'acct_Supa', object: 'account' })
    if (p === '/v1/prices/price_1S') {
      return Response.json({
        id: 'price_1S', unit_amount: 19900, currency: 'usd', active: true, livemode: true,
        billing_scheme: 'per_unit', recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' }
      })
    }
    if (p === '/v1/billing_portal/configurations/bpc_Supa') {
      return Response.json({
        id: 'bpc_Supa', livemode: true, active: true,
        features: { subscription_cancel: { enabled: true, mode: 'at_period_end' }, subscription_update: { enabled: false } }
      })
    }
    if (p === '/v1/checkout/sessions') {
      return Response.json({
        livemode: true, customer: 'cus_Supa1', currency: 'usd', amount_subtotal: 19900, amount_total: 19900,
        mode: 'subscription', status: 'open', url: 'https://checkout.stripe.com/supa'
      })
    }
    if (p === '/v1/subscriptions/sub_Supa1') {
      const m = supa.tables.wccm_mlo_members.get(subject)
      return Response.json({
        id: 'sub_Supa1', customer: 'cus_Supa1', livemode: true, status: subState.status,
        latest_invoice:{paid:true,status:'paid',amount_paid:19900,amount_remaining:0,currency:'usd',customer:'cus_Supa1',subscription:'sub_Supa1'},
        metadata: { wccm_attempt: m.attempt },
        items: { data: [{ quantity: 1, price: { id: 'price_1S', unit_amount: 19900, currency: 'usd', livemode: true, billing_scheme: 'per_unit', recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' } } }] }
      })
    }
    if (p === '/v1/billing_portal/sessions') {
      return Response.json({ livemode: true, customer: 'cus_Supa1', url: 'https://billing.stripe.com/supa' })
    }
    throw new Error('Unexpected URL: ' + url)
  }

  const baseEnv = {
    CONTEXT: 'deploy-preview',
    WCCM_RUNTIME: 'production',
    WCCM_MERCHANT: 'WCCM',
    WCCM_SUPABASE_URL: 'https://demo.supabase.co',
    WCCM_SUPABASE_SERVICE_ROLE_KEY: 'service_role_secret',
    WCCM_ACCOUNT: 'acct_Supa',
    WCCM_RESTRICTED_KEY: 'rk_live_' + 'z'.repeat(24),
    WCCM_SIGNING_SECRET: 'whsec_' + 'w'.repeat(24),
    WCCM_INTERNAL_API_KEY: 'int_key_supa',
    WCCM_STRIPE_APPROVED: 'yes',
    WCCM_LEGAL_APPROVED: 'yes',
    WCCM_TARIFF_APPROVED: 'yes',
    WCCM_STRIPE_REVIEW_REF: 'ref_supa',
    WCCM_TERMS: 'WCCM-MLO-2026-12-27',
    WCCM_PRICE_1: 'price_1S',
    WCCM_PRICE_2: 'price_2S',
    WCCM_PRICE_3: 'price_3S',
    WCCM_FOUNDING_PRICE_1:'price_F1',WCCM_FOUNDING_PRICE_2:'price_F2',WCCM_FOUNDING_PRICE_3:'price_F3',
    WCCM_PORTAL: 'bpc_Supa',
    WCCM_CHECKOUT: 'off'
  }

  const previewOrigin = 'https://deploy-preview-77--wccm.netlify.app'
  const authHeaders = { origin: previewOrigin, authorization: 'Bearer jwt_ok' }
  const makeInstance = (envOverrides = {}) => createNetlifyBillingHandler(
    { ...baseEnv, ...envOverrides },
    {
      transport: combinedTransport,
      authenticate: async (h) => h === 'Bearer jwt_ok' ? subject : null,
      clock: () => now,
      notifier: async () => ({ delivered: true, channel: 'mock', status: 'sent' })
    }
  )

  // Instance #1 (preview, billing OFF): GET /billing/me works, consent blocked 503
  const inst1 = makeInstance()
  const mePreview = await (await inst1(new Request(`${previewOrigin}/billing/me`, { headers: authHeaders }))).json()
  assert.equal(mePreview.storage, 'supabase')
  assert.equal(mePreview.checkoutEnabled, false)
  assert.equal(mePreview.consent.canCollect, false)

  // Instance #2 (cold start, gates opened): record consent + 2 PARALLEL checkouts
  const inst2 = makeInstance({ WCCM_CHECKOUT: 'enabled' })
  const nextLabel = stripeNextMonthlyRenewalLabel(now)
  const consentRes = await inst2(new Request(`${previewOrigin}/billing/consent`, {
    method: 'POST',
    headers: { ...authHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({
      confirmed: true,
      terms: baseEnv.WCCM_TERMS,
      states: ['CA'],
      nextRenewalLabel: nextLabel,
      exactWording: renderConsentWording({ states: ['CA'], monthlyCents: 19900, nextRenewalLabel: nextLabel }).exactWording
    })
  }))
  assert.equal(consentRes.status, 201)

  const [c1, c2] = await Promise.all([
    inst2(new Request(`${previewOrigin}/billing/checkout`, { method: 'POST', headers: authHeaders })),
    inst2(new Request(`${previewOrigin}/billing/checkout`, { method: 'POST', headers: authHeaders }))
  ])
  assert.deepEqual([c1.status, c2.status], [200, 200])
  const checkoutCalls = stripeCalls.filter(c => c.path === '/v1/checkout/sessions')
  assert.equal(checkoutCalls.length, 2)
  assert.equal(checkoutCalls[0].key, checkoutCalls[1].key)

  // Instance #3 (cold restart after checkout): 2 PARALLEL identical webhooks -> single commit & single notice
  const inst3 = makeInstance({ WCCM_CHECKOUT: 'enabled' })
  const rawEvt = JSON.stringify({
    object: 'event', id: 'evt_SupaActive', type: 'customer.subscription.updated', livemode: true,
    data: { object: { object: 'subscription', id: 'sub_Supa1', customer: 'cus_Supa1', status: 'active' } }
  })
  const sig = createHmac('sha256', baseEnv.WCCM_SIGNING_SECRET).update(`${now}.${rawEvt}`).digest('hex')
  const [w1, w2] = await Promise.all([
    inst3(new Request(`${previewOrigin}/billing/webhook`, { method: 'POST', headers: { 'stripe-signature': `t=${now},v1=${sig}` }, body: rawEvt })),
    inst3(new Request(`${previewOrigin}/billing/webhook`, { method: 'POST', headers: { 'stripe-signature': `t=${now},v1=${sig}` }, body: rawEvt }))
  ])
  assert.deepEqual([w1.status, w2.status], [200, 200])
  assert.equal(supa.tables.wccm_mlo_members.get(subject).version, 2) // 1 from consent + 1 from single webhook commit
  assert.equal(supa.tables.wccm_mlo_notifications.filter(n => n.kind === 'subscription_activated').length, 1)

  // Instance #4 (another cold restart): state-change + manual-cancel + entitlement check + auditRenewals
  const inst4 = makeInstance({ WCCM_CHECKOUT: 'off' })
  assert.equal((await inst4(new Request(`${previewOrigin}/billing/state-change`, {
    method: 'POST', headers: { ...authHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ states: ['CA', 'FL'] })
  }))).status, 201)
  assert.equal((await inst4(new Request(`${previewOrigin}/billing/manual-cancel`, {
    method: 'POST', headers: { ...authHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ channel: 'portal_fallback' })
  }))).status, 201)

  const entActive = await (await inst4(new Request(`${previewOrigin}/billing/entitlement?subject=${subject}`, {
    headers: { 'x-wccm-internal-key': baseEnv.WCCM_INTERNAL_API_KEY }
  }))).json()
  assert.equal(entActive.entitled, true)

  const store = createSupabaseStore({ url: 'https://demo.supabase.co', serviceRoleKey: 'service_role_secret', transport: supa.transport })
  const audit = await auditRenewals(store, now, 86400)
  assert.equal(audit.length, 1)
  assert.ok(audit[0].reasons.includes('pending_state_change'))
  assert.ok(audit[0].reasons.includes('manual_cancel_pending'))

  // Cancel webhook -> Instance #5 sees revoked entitlement
  subState.status = 'canceled'
  const rawCancel = JSON.stringify({
    object: 'event', id: 'evt_SupaCancel', type: 'customer.subscription.deleted', livemode: true,
    data: { object: { object: 'subscription', id: 'sub_Supa1', customer: 'cus_Supa1', status: 'canceled' } }
  })
  const sigCancel = createHmac('sha256', baseEnv.WCCM_SIGNING_SECRET).update(`${now}.${rawCancel}`).digest('hex')
  assert.equal((await inst4(new Request(`${previewOrigin}/billing/webhook`, {
    method: 'POST', headers: { 'stripe-signature': `t=${now},v1=${sigCancel}` }, body: rawCancel
  }))).status, 200)

  const inst5 = makeInstance({ WCCM_CHECKOUT: 'off' })
  const entAfterCancel = await (await inst5(new Request(`${previewOrigin}/billing/entitlement?subject=${subject}`, {
    headers: { 'x-wccm-internal-key': baseEnv.WCCM_INTERNAL_API_KEY }
  }))).json()
  assert.equal(entAfterCancel.entitled, false)
  assert.equal(entAfterCancel.reason, 'canceled')
})

test('on-disk SQLite WAL persists state across close and reopen restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wccm-mlo-wal-'))
  const dbPath = join(dir, 'ledger.sqlite')
  const now = Math.floor(Date.UTC(2026, 11, 26, 18, 0, 0) / 1000)
  try {
    const db1 = ledger(dbPath)
    db1.prepare('INSERT INTO members(subject,customer,consent_states,eligibility_until,approval_ref,terms,consent_at,consent_ref,price,monthly_cents) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run('disk-user', 'cus_Disk1', 'CA', now + 86400 * 30, 'appr', 'v1', now - 10, 'ref1', 'price_1', 19900)
    db1.exec('UPDATE members SET approval_number=101')
    db1.prepare('INSERT INTO approved_states VALUES (?,?,?,?,?,?)')
      .run('disk-user', 'CA', 'mlo', 'ent', now - 20, now + 86400 * 30)
    const h1 = billing({ db: db1, env: { RUNTIME: 'production', MERCHANT: 'WCCM' }, authenticate: async () => 'disk-user', clock: () => now })
    assert.equal((await h1(new Request('https://westcoastcapitalmortgage.com/billing/state-change', {
      method: 'POST',
      headers: { origin: 'https://westcoastcapitalmortgage.com', authorization: 'Bearer ok', 'content-type': 'application/json' },
      body: JSON.stringify({ states: ['CA', 'TX'] })
    }))).status, 201)
    db1.close()

    // Reopen fresh DB handle after simulated process restart
    const db2 = ledger(dbPath)
    const h2 = billing({ db: db2, env: { RUNTIME: 'production', MERCHANT: 'WCCM' }, authenticate: async () => 'disk-user', clock: () => now })
    const me = await (await h2(new Request('https://westcoastcapitalmortgage.com/billing/me', {
      headers: { origin: 'https://westcoastcapitalmortgage.com', authorization: 'Bearer ok' }
    }))).json()
    assert.equal(me.pendingStateChanges.length, 1)
    assert.equal(me.pendingStateChanges[0].requested_states, 'CA,TX')
    db2.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('shared MLO outreach queue enforces deduplication and strict 50/day cap on 15 GR CRM contacts', () => {
  const manifest = JSON.parse(readFileSync(new URL('./mlo-outreach-queue-2026-12-26.json', import.meta.url), 'utf8'))
  assert.equal(manifest.contacts.length, 15)

  // First pass: 15 queued, 0 duplicates
  const first = planSharedQueue(manifest.contacts, { startDate: '2026-12-26', dailyLimit: 50 })
  assert.equal(first.queuedCount, 15)
  assert.equal(first.duplicateCount, 0)
  assert.ok(first.queued.every(c => c.scheduled_date === '2026-12-26' && c.daily_slot >= 1 && c.daily_slot <= 15))

  // Second pass with same 15 contacts (including NMLS duplicate under a new contactId): 0 queued, 15 skipped
  const existingIds = new Set(first.queued.map(c => c.grcrm_contact_id))
  const existingKeys = new Set(first.queued.map(c => c.dedup_key))
  const dupAttempt = manifest.contacts.map((c, i) => i === 0 ? { ...c, grcrm_contact_id: 'different-id-same-nmls' } : c)
  const second = planSharedQueue(dupAttempt, { existingContactIds: existingIds, existingDedupKeys: existingKeys, startDate: '2026-12-26' })
  assert.equal(second.queuedCount, 0)
  assert.equal(second.duplicateCount, 15)

  // Daily cap test: 65 unique contacts -> 50 on Day 1, 15 on Day 2
  const bulk = Array.from({ length: 65 }, (_, i) => ({
    grcrm_contact_id: `bulk-${i}`,
    full_name: `MLO ${i}`,
    state: ['CA', 'FL', 'TX'][i % 3],
    nmls: String(500000 + i)
  }))
  const capped = planSharedQueue(bulk, { startDate: '2026-12-27', dailyLimit: 50 })
  assert.equal(capped.queuedCount, 65)
  assert.equal(capped.queued.filter(c => c.scheduled_date === '2026-12-27').length, 50)
  assert.equal(capped.queued.filter(c => c.scheduled_date === '2026-12-28').length, 15)
})
