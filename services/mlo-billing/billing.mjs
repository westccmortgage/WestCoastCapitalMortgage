// Private WCCM server module. Never mount under the static publish directory.
import { createHmac, timingSafeEqual, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { createNotifier, SUPPORT_EMAIL } from './notify.mjs'
import { createSqliteStore, memberSnapshot } from './store.mjs'

export { SUPPORT_EMAIL }

// Commercial decision 2026-12-26 PT. No file fee in any Stripe request.
export const tariff=Object.freeze({foundingBaseCents:9900,baseCents:19900,extraStateCents:5000,
  separateFundedFileCents:19500,automaticFileBilling:false})
export const ALLOWED_STATES=Object.freeze(['CA','FL','TX'])
const assigned=m=>Number.isSafeInteger(m.approval_number) && m.approval_number>0
const founder=m=>assigned(m) && m.approval_number<=100 && !m.founding_ended && m.status!=='canceled'
const tierPrices=(env,m)=>founder(m)
  ? [env.FOUNDING_PRICE_1,env.FOUNDING_PRICE_2,env.FOUNDING_PRICE_3]
  : [env.PRICE_1,env.PRICE_2,env.PRICE_3]
const home = 'https://westcoastcapitalmortgage.com/partner-with-us.html#mlo'
const ok = (test, status = 503) => { if (!test) throw Object.assign(new Error('closed'), { status }) }
const id = (x, prefix) => typeof x === 'string' && new RegExp('^'+prefix+'_[a-zA-Z0-9]+$').test(x)
const utc = () => Math.floor(Date.now()/1000)
const json = (status, value = {}) => Response.json(value, { status, headers: {
  'Cache-Control':'private, no-store', 'Referrer-Policy':'no-referrer'
}})

export function monthlyCentsForCount(count, founding=false) {
  ok(Number.isInteger(count) && count>=1 && count<=3, 400)
  return (founding ? tariff.foundingBaseCents : tariff.baseCents)+(count-1)*tariff.extraStateCents
}

// Exact Stripe monthly billing cycle anchor calculation (calendar month with end-of-month clamping).
export function stripeNextMonthlyRenewalTimestamp(nowSeconds) {
  const d = new Date(nowSeconds * 1000)
  const year = d.getUTCFullYear()
  const month = d.getUTCMonth()
  const day = d.getUTCDate()
  const hours = d.getUTCHours()
  const minutes = d.getUTCMinutes()
  const seconds = d.getUTCSeconds()
  const targetYear = month === 11 ? year + 1 : year
  const targetMonth = (month + 1) % 12
  const lastDayOfTargetMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate()
  const clampedDay = Math.min(day, lastDayOfTargetMonth)
  return Math.floor(Date.UTC(targetYear, targetMonth, clampedDay, hours, minutes, seconds) / 1000)
}

export function stripeNextMonthlyRenewalLabel(nowSeconds) {
  const ts = stripeNextMonthlyRenewalTimestamp(nowSeconds)
  return new Date(ts * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
}

// Exact pre-checkout consent wording from MEMBERSHIP-TERMS.md.
export function renderConsentWording({ states, monthlyCents, nextRenewalLabel, founding=false }) {
  ok(Array.isArray(states) && states.length>=1 && states.length<=3 &&
     states.every(s=>ALLOWED_STATES.includes(s)), 400)
  const expected=monthlyCentsForCount(states.length,founding)
  ok(monthlyCents===expected, 400)
  const renewal=String(nextRenewalLabel||'').trim()
  ok(renewal.length>=6 && renewal.length<=80 && !/[[\]{}]/.test(renewal), 400)
  const monthlyUsd=String(Math.round(monthlyCents/100))
  const stateList=[...states].sort().join(', ')
  return {
    exactWording:
      `I select ${stateList}. I authorize West Coast Capital Mortgage Inc. ` +
      `to charge USD ${monthlyUsd} today and every month starting with the ` +
      `next renewal on ${renewal} until I cancel. I can stop renewal through ` +
      `the billing portal or by emailing ${SUPPORT_EMAIL} before renewal. ` +
      `I agree to the linked membership terms and refund policy. ` +
      `This authorization covers membership only and excludes any funded-file fee and processing.` +
      (founding ? ` My $99 first-state rate ends when my subscription ends.` : ""),
    buttonLabel: `Pay $${monthlyUsd} and start monthly membership`,
    monthlyUsd,
    stateList,
    nextRenewalLabel: renewal
  }
}

// Local SQLite WAL ledger (tests & single-host loopback). Serverless uses createSupabaseStore().
export function ledger(path) {
  ok(path === ':memory:' || path?.startsWith('/'))
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA foreign_keys=ON;
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS members(
      subject TEXT PRIMARY KEY NOT NULL, customer TEXT UNIQUE NOT NULL,
      consent_states TEXT NOT NULL,
      eligibility_until INTEGER NOT NULL, approval_ref TEXT NOT NULL,
      terms TEXT NOT NULL, consent_at INTEGER NOT NULL, consent_ref TEXT NOT NULL,
      price TEXT NOT NULL, monthly_cents INTEGER NOT NULL,
      attempt TEXT UNIQUE, started INTEGER, expires INTEGER, reserved_consent TEXT,
      subscription TEXT UNIQUE, status TEXT, cancel_at INTEGER,
      approval_number INTEGER, founding_ended INTEGER DEFAULT 0, paid_once INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE TABLE IF NOT EXISTS expired_membership_attempts(
      subscription TEXT PRIMARY KEY, subject TEXT NOT NULL REFERENCES members(subject),
      attempt TEXT UNIQUE NOT NULL, consent_ref TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS approved_states(
      subject TEXT NOT NULL REFERENCES members(subject),
      state TEXT NOT NULL CHECK(state IN ('CA','FL','TX')),
      mlo_ref TEXT NOT NULL, entity_ref TEXT NOT NULL,
      reviewed_at INTEGER NOT NULL, valid_until INTEGER NOT NULL,
      PRIMARY KEY(subject,state)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS receipts(
      event TEXT PRIMARY KEY NOT NULL, received INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS reviews(
      event TEXT PRIMARY KEY NOT NULL, subject TEXT NOT NULL, reason TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS consent_records(
      consent_ref TEXT PRIMARY KEY NOT NULL,
      subject TEXT NOT NULL REFERENCES members(subject),
      approved_states TEXT NOT NULL,
      exact_wording TEXT NOT NULL,
      terms TEXT NOT NULL,
      monthly_cents INTEGER NOT NULL,
      currency TEXT NOT NULL CHECK(currency='usd'),
      cadence TEXT NOT NULL CHECK(cadence='month'),
      next_renewal_at TEXT NOT NULL,
      consented_at INTEGER NOT NULL,
      action TEXT NOT NULL
    ) STRICT;
    CREATE TRIGGER IF NOT EXISTS consent_records_immutable_update
      BEFORE UPDATE ON consent_records BEGIN
        SELECT RAISE(ABORT, 'consent_records are immutable');
      END;
    CREATE TRIGGER IF NOT EXISTS consent_records_immutable_delete
      BEFORE DELETE ON consent_records BEGIN
        SELECT RAISE(ABORT, 'consent_records are immutable');
      END;
    CREATE TABLE IF NOT EXISTS state_change_requests(
      id TEXT PRIMARY KEY NOT NULL,
      subject TEXT NOT NULL REFERENCES members(subject),
      current_states TEXT NOT NULL,
      requested_states TEXT NOT NULL,
      proposed_monthly_cents INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('pending_review','approved_for_renewal','rejected','canceled')),
      requested_at INTEGER NOT NULL,
      note TEXT NOT NULL DEFAULT ''
    ) STRICT;
    CREATE TABLE IF NOT EXISTS manual_cancel_requests(
      id TEXT PRIMARY KEY NOT NULL,
      subject TEXT NOT NULL REFERENCES members(subject),
      subscription TEXT,
      channel TEXT NOT NULL CHECK(channel IN ('portal_fallback','email')),
      requested_at INTEGER NOT NULL,
      effective_target_at INTEGER,
      status TEXT NOT NULL CHECK(status IN ('received','confirmed','reconciled'))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS notifications(
      id TEXT PRIMARY KEY NOT NULL,
      subject TEXT NOT NULL REFERENCES members(subject),
      kind TEXT NOT NULL,
      channel TEXT NOT NULL,
      status TEXT NOT NULL,
      sent_at INTEGER NOT NULL
    ) STRICT;
  `)
  return db
}

function signature(bytes, header, secret, now) {
  const parts = (header || '').split(',').map(x=>x.trim())
  const timestamps = parts.filter(p=>/^t=\d+$/.test(p))
  ok(timestamps.length===1,400)
  const t = timestamps[0].slice(2)
  ok(Math.abs(now-Number(t))<=300,400)
  const expected = createHmac('sha256',secret).update(t+'.').update(bytes).digest()
  ok(parts.some(p=>/^v1=[0-9a-f]{64}$/.test(p) &&
    timingSafeEqual(expected,Buffer.from(p.slice(3),'hex'))),400)
}

function monthly(p,m) {
  return p?.id===m.price && p.livemode===true && p.currency==='usd' &&
    p.unit_amount===m.monthly_cents && p.billing_scheme==='per_unit' &&
    p.recurring?.interval==='month' && p.recurring.interval_count===1 &&
    p.recurring.usage_type==='licensed' && !p.transform_quantity && !p.custom_unit_amount &&
    !Object.keys(p.currency_options || {}).some(code=>code!=='usd')
}

function parseStates(input) {
  ok(Array.isArray(input) && input.length>=1 && input.length<=3, 400)
  const normalized=input.map(s=>String(s||'').trim().toUpperCase())
  ok(normalized.every(s=>ALLOWED_STATES.includes(s)), 400)
  const unique=[...new Set(normalized)].sort()
  ok(unique.length===normalized.length, 400)
  return unique
}

async function readJsonBody(req, maxBytes=4096) {
  const raw=Buffer.from(await req.arrayBuffer())
  ok(raw.length>0 && raw.length<=maxBytes, 400)
  try { return JSON.parse(raw.toString('utf8')) } catch { ok(false, 400) }
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false
  const ba=Buffer.from(a), bb=Buffer.from(b)
  return ba.length===bb.length && timingSafeEqual(ba, bb)
}

function allowedOrigin(originHeader, env) {
  if (!originHeader) return false
  if (originHeader === 'https://westcoastcapitalmortgage.com') return true
  const extra = String(env.ALLOWED_ORIGIN || '').trim()
  if (extra && originHeader === extra) return true
  // Allow Netlify Deploy Previews ONLY when explicitly marked as preview context
  if (env.CONTEXT === 'deploy-preview' && /^https:\/\/deploy-preview-\d+--[a-z0-9-]+\.netlify\.app$/i.test(originHeader)) {
    return true
  }
  return false
}

// Renewal eligibility audit helper: works on both SQLite db and async Supabase store!
export function auditRenewals(dbOrStore, now=utc(), windowSeconds=7*86400) {
  const cutoff=now+windowSeconds
  // Synchronous path for SQLite DatabaseSync (backward compatible with existing callers)
  if (typeof dbOrStore?.prepare === 'function') {
    const db = dbOrStore
    const activeMembers=db.prepare("SELECT * FROM members WHERE status='active'").all()
    const findings=[]
    for (const m of activeMembers) {
      const reasons=[]
      if (m.eligibility_until <= cutoff) reasons.push('eligibility_expiring')
      const states=db.prepare('SELECT * FROM approved_states WHERE subject=? ORDER BY state').all(m.subject)
      const expiringStates=states.filter(s=>s.valid_until<=cutoff || !s.mlo_ref.trim() || !s.entity_ref.trim())
      if (states.length===0 || expiringStates.length>0) reasons.push('state_approval_expiring')
      if (m.consent_states !== states.map(s=>s.state).join(',')) reasons.push('state_scope_mismatch')
      const pendingChanges=db.prepare(
        "SELECT id FROM state_change_requests WHERE subject=? AND status='pending_review'"
      ).all(m.subject)
      if (pendingChanges.length>0) reasons.push('pending_state_change')
      const pendingCancels=db.prepare(
        "SELECT id FROM manual_cancel_requests WHERE subject=? AND status='received'"
      ).all(m.subject)
      if (pendingCancels.length>0) reasons.push('manual_cancel_pending')
      if (reasons.length>0) {
        findings.push({
          subject: m.subject,
          subscription: m.subscription,
          eligibilityUntil: m.eligibility_until,
          approvedStates: states.map(s=>s.state),
          reasons,
          action: reasons.includes('manual_cancel_pending') || reasons.includes('eligibility_expiring') || reasons.includes('state_approval_expiring')
            ? 'reconcile_or_schedule_cancel_before_renewal'
            : 'review_before_renewal'
        })
      }
    }
    return findings
  }

  // Async path for Supabase Postgres store
  return (async () => {
    const activeMembers = await dbOrStore.listActiveMembers()
    const findings = []
    for (const m of activeMembers) {
      const reasons = []
      if (m.eligibility_until <= cutoff) reasons.push('eligibility_expiring')
      const [states, changes, cancels] = await Promise.all([
        dbOrStore.getApprovedStates(m.subject),
        dbOrStore.listStateChanges(m.subject),
        dbOrStore.listManualCancels(m.subject)
      ])
      const expiringStates = states.filter(s => s.valid_until <= cutoff || !s.mlo_ref.trim() || !s.entity_ref.trim())
      if (states.length === 0 || expiringStates.length > 0) reasons.push('state_approval_expiring')
      if (m.consent_states !== states.map(s => s.state).join(',')) reasons.push('state_scope_mismatch')
      if (changes.some(c => c.status === 'pending_review')) reasons.push('pending_state_change')
      if (cancels.some(c => c.status === 'received')) reasons.push('manual_cancel_pending')
      if (reasons.length > 0) {
        findings.push({
          subject: m.subject,
          subscription: m.subscription,
          eligibilityUntil: m.eligibility_until,
          approvedStates: states.map(s => s.state),
          reasons,
          action: reasons.includes('manual_cancel_pending') || reasons.includes('eligibility_expiring') || reasons.includes('state_approval_expiring')
            ? 'reconcile_or_schedule_cancel_before_renewal'
            : 'review_before_renewal'
        })
      }
    }
    return findings
  })()
}

export function billing({db, store: explicitStore, env, authenticate, transport=fetch, clock=utc, notifier}) {
  const store = explicitStore || (db ? createSqliteStore(db) : null)
  ok(store, 503)
  const dispatchNotice = notifier || createNotifier(env, transport)

  async function recordAndNotify(event) {
    const now = clock()
    let outcome = { channel: 'audit_only', status: 'queued_no_transport' }
    try {
      outcome = await dispatchNotice(event)
    } catch {
      outcome = { channel: 'error', status: 'dispatch_failed' }
    }
    const noticeId = 'ntc_' + randomUUID().replace(/-/g, '')
    await store.insertNotification({
      id: noticeId,
      subject: event.subject,
      kind: event.kind,
      channel: outcome.channel || 'unknown',
      status: outcome.status || 'recorded',
      sentAt: now
    })
    return { id: noticeId, ...outcome }
  }

  function releaseGatesOpen() {
    const prices=[env.PRICE_1,env.PRICE_2,env.PRICE_3,env.FOUNDING_PRICE_1,env.FOUNDING_PRICE_2,env.FOUNDING_PRICE_3]
    return Boolean(
      env.CHECKOUT==='enabled' && env.STRIPE_APPROVED==='yes' &&
      env.LEGAL_APPROVED==='yes' && env.TARIFF_APPROVED==='yes' &&
      env.STRIPE_REVIEW_REF?.trim() && env.TERMS==='WCCM-MLO-2026-12-27' &&
      id(env.PORTAL,'bpc') && id(env.ACCOUNT,'acct') &&
      env.RUNTIME==='production' && env.MERCHANT==='WCCM' &&
      /^rk_live_[A-Za-z0-9]{16,}$/.test(env.RESTRICTED_KEY || '') &&
      /^whsec_[A-Za-z0-9]{16,}$/.test(env.SIGNING_SECRET || '') &&
      prices.every(p=>id(p,'price')) && new Set(prices).size===6
    )
  }

  async function stripe(resource, fields, key) {
    const headers = {Authorization:'Bearer '+env.RESTRICTED_KEY,'Stripe-Version':'2024-06-20'}
    if(key) headers['Idempotency-Key']=key
    const res=await transport('https://api.stripe.com/v1/'+resource,{
      method:fields?'POST':'GET', headers, redirect:'error', signal:AbortSignal.timeout(8000),
      body:fields?new URLSearchParams(fields):undefined
    })
    ok(res.ok,502)
    return res.json()
  }
  async function verifyMerchant() {
    ok(id(env.ACCOUNT,'acct'))
    const account=await stripe('account')
    ok(account.id===env.ACCOUNT && account.object==='account')
  }
  async function allowed(m,now) {
    ok(releaseGatesOpen())
    ok(assigned(m),403)
    ok(env.CHECKOUT==='enabled' && env.STRIPE_APPROVED==='yes' &&
       env.LEGAL_APPROVED==='yes' && env.TARIFF_APPROVED==='yes' &&
       env.STRIPE_REVIEW_REF?.trim() && env.TERMS?.trim() &&
       id(env.PORTAL,'bpc'))
    const prices=tierPrices(env,m)
    ok(prices.every(p=>id(p,'price')) && new Set(prices).size===3)
    const states=await store.getApprovedStates(m.subject)
    const until=m.expires || now+3600
    ok(states.length>=1 && states.length<=3 &&
       states.every(s=>ALLOWED_STATES.includes(s.state) && s.mlo_ref.trim() &&
         s.entity_ref.trim() && s.reviewed_at>0 && s.reviewed_at<=m.consent_at &&
         s.valid_until>until),403)
    const cents=monthlyCentsForCount(states.length,founder(m))
    ok(m.consent_states===states.map(s=>s.state).join(',') &&
       m.approval_ref.trim() && m.eligibility_until>until && m.consent_ref.trim() &&
       m.consent_at>0 && m.consent_at<=now && m.terms===env.TERMS &&
       m.price===prices[states.length-1] && m.monthly_cents===cents,403)
    ok(!m.subscription && !m.status,409)
  }
  function sameConsent(a,b) {
    return memberSnapshot(a)===memberSnapshot(b)
  }

  // GET /billing/me — private portal status view
  async function me(m) {
    const now=clock()
    const gatesOpen=releaseGatesOpen() && assigned(m)
    const [states, pendingStateChanges, manualCancelRequests, notifications] = await Promise.all([
      store.getApprovedStates(m.subject),
      store.listStateChanges(m.subject),
      store.listManualCancels(m.subject),
      store.listNotifications(m.subject)
    ])
    const stateCodes=states.map(s=>s.state)
    const validStates=assigned(m) && !!m.approval_ref?.trim() && m.eligibility_until>now+3600 && states.length>=1 && states.length<=3 &&
      states.every(s=>ALLOWED_STATES.includes(s.state) && s.mlo_ref.trim() &&
        s.entity_ref.trim() && s.reviewed_at>0 && s.reviewed_at<=now && s.valid_until>now+3600)
    const monthlyCents=validStates ? monthlyCentsForCount(states.length,founder(m)) : null
    const nextRenewalTimestamp=stripeNextMonthlyRenewalTimestamp(now)
    const nextRenewalLabel=stripeNextMonthlyRenewalLabel(now)
    const consentPrompt=validStates
      ? renderConsentWording({ states: stateCodes, monthlyCents, nextRenewalLabel, founding:founder(m) })
      : null
    const termsVersion=env.TERMS?.trim() || 'WCCM-MLO-2026-12-27-draft'
    const consentValid=Boolean(
      validStates &&
      m.approval_ref?.trim() &&
      m.eligibility_until>now+3600 &&
      m.consent_ref?.trim() &&
      m.consent_at>0 && m.consent_at<=now &&
      m.terms===termsVersion &&
      m.consent_states===stateCodes.join(',') &&
      m.monthly_cents===monthlyCents &&
      states.every(s=>s.reviewed_at<=m.consent_at)
    )
    return json(200, {
      storage: store.kind,
      founding: founder(m), pricingAssigned: assigned(m),
      approvedStates: states.map(s=>({ state: s.state, reviewedAt: s.reviewed_at, validUntil: s.valid_until })),
      eligibilityUntil: m.eligibility_until,
      monthlyCents,
      monthlyUsd: monthlyCents ? Math.round(monthlyCents/100) : null,
      separateFundedFileUsd: Math.round(tariff.separateFundedFileCents/100),
      automaticFileBilling: tariff.automaticFileBilling,
      termsVersion,
      checkoutEnabled: gatesOpen,
      subscription: {
        active: m.status==='active' && Boolean(m.paid_once),
        status: m.status || 'none',
        cancelAt: m.cancel_at || null,
        hasPendingCheckout: Boolean(m.attempt && !m.subscription)
      },
      consent: {
        canCollect: Boolean(gatesOpen && validStates && !m.subscription && !m.status),
        valid: consentValid,
        consentRef: m.consent_ref || null,
        consentAt: m.consent_at || null,
        consentStates: m.consent_states || null,
        terms: m.terms || null,
        nextRenewalTimestamp,
        prompt: consentPrompt
      },
      ceBenefit: {
        status: 'pending_approval',
        automaticEnrollment: false
      },
      pendingStateChanges,
      manualCancelRequests,
      notifications,
      supportEmail: SUPPORT_EMAIL
    })
  }

  // POST /billing/consent — immutable pre-checkout consent evidence capture.
  // STRICTLY BLOCKED whenever billing release gates are closed!
  async function recordConsent(m, req) {
    ok(releaseGatesOpen(), 503)
    ok(assigned(m),403)
    const body=await readJsonBody(req)
    ok(body?.confirmed===true, 400)
    ok(!m.subscription && !m.status, 409)
    const now=clock()
    const states=await store.getApprovedStates(m.subject)
    const dbCodes=states.map(s=>s.state)
    ok(states.length>=1 && states.length<=3 &&
       states.every(s=>ALLOWED_STATES.includes(s.state) && s.mlo_ref.trim() &&
         s.entity_ref.trim() && s.reviewed_at>0 && s.reviewed_at<=now &&
         s.valid_until>now+3600) &&
       m.approval_ref?.trim() && m.eligibility_until>now+3600, 403)
    const requestedCodes=parseStates(body.states)
    ok(requestedCodes.join(',')===dbCodes.join(','), 403)
    const activeTerms=env.TERMS?.trim() || ''
    ok(activeTerms.length>0 && body.terms===activeTerms, 403)
    const monthlyCents=monthlyCentsForCount(states.length,founder(m))
    const prices=tierPrices(env,m)
    const targetPrice=prices[states.length-1]
    ok(id(targetPrice,'price'), 503)
    const expectedRenewal=stripeNextMonthlyRenewalLabel(now)
    const allowedRenewals=new Set([
      expectedRenewal,
      stripeNextMonthlyRenewalLabel(now-60),
      stripeNextMonthlyRenewalLabel(now+60),
      stripeNextMonthlyRenewalLabel(now-120),
      stripeNextMonthlyRenewalLabel(now+120)
    ])
    const providedRenewal=String(body.nextRenewalLabel || '').trim()
    ok(allowedRenewals.has(providedRenewal), 400)
    const rendered=renderConsentWording({
      states: dbCodes, founding:founder(m),
      monthlyCents,
      nextRenewalLabel: providedRenewal
    })
    ok(body.exactWording===rendered.exactWording,400)
    const consentRef='cns_'+randomUUID().replace(/-/g,'')
    await store.recordConsentAtomic({
      consentRef,
      subject: m.subject,
      approvedStates: dbCodes.join(','),
      exactWording: rendered.exactWording,
      terms: activeTerms,
      monthlyCents,
      nextRenewalAt: rendered.nextRenewalLabel,
      consentedAt: now,
      action: 'checkbox_and_submit',
      price: targetPrice
    })
    return json(201, {
      consentRef,
      consentedAt: now,
      approvedStates: dbCodes,
      monthlyCents,
      terms: activeTerms,
      nextRenewalLabel: rendered.nextRenewalLabel
    })
  }

  // POST /billing/state-change — stores proposed change in separate review table.
  async function requestStateChange(m, req) {
    ok(assigned(m),403)
    const body=await readJsonBody(req)
    const requested=parseStates(body?.states)
    const current=(await store.getApprovedStates(m.subject)).map(s=>s.state)
    ok(requested.join(',')!==current.join(','), 409)
    const note=String(body?.note || '').trim().slice(0, 240)
    ok(!/\b\d{3}-\d{2}-\d{4}\b/.test(note), 400)
    const now=clock()
    const changeId='chg_'+randomUUID().replace(/-/g,'')
    const proposedMonthlyCents=monthlyCentsForCount(requested.length,founder(m))
    await store.insertStateChangeAtomic({
      id: changeId,
      subject: m.subject,
      currentStates: current.join(','),
      requestedStates: requested.join(','),
      proposedMonthlyCents,
      requestedAt: now,
      note
    })
    const notice=await recordAndNotify({
      kind: 'state_change_requested',
      subject: m.subject,
      requestId: changeId,
      states: requested.join(', ')
    })
    return json(201, {
      id: changeId,
      status: 'pending_review',
      currentStates: current,
      requestedStates: requested,
      proposedMonthlyCents,
      requestedAt: now,
      notification: notice
    })
  }

  // POST /billing/manual-cancel — timestamped manual cancellation fallback
  async function requestManualCancel(m, req) {
    ok(id(m.subscription,'sub') && m.status!=='canceled', 409)
    let channel='portal_fallback'
    if (req.body) {
      const body=await readJsonBody(req)
      if (body?.channel) {
        ok(['portal_fallback','email'].includes(body.channel), 400)
        channel=body.channel
      }
    }
    const now=clock()
    const reqId='mcn_'+randomUUID().replace(/-/g,'')
    await store.insertManualCancelAtomic({
      id: reqId,
      subject: m.subject,
      subscription: m.subscription,
      channel,
      requestedAt: now,
      effectiveTargetAt: m.cancel_at ?? null
    })
    const notice=await recordAndNotify({
      kind: 'manual_cancel_received',
      subject: m.subject,
      requestId: reqId,
      receivedAt: now,
      effectiveAt: m.cancel_at ?? null
    })
    return json(201, {
      id: reqId,
      status: 'received',
      channel,
      requestedAt: now,
      effectiveTargetAt: m.cancel_at ?? null,
      supportEmail: SUPPORT_EMAIL,
      notification: notice
    })
  }

  // GET /billing/entitlement — authoritative server-side OurMTG entitlement check.
  async function entitlement(subject) {
    const now=clock()
    const m=await store.getMember(subject)
    if (!m) {
      return json(200, { entitled: false, reason: 'not_found', approvedStates: [], ceStatus: 'pending_approval' })
    }
    const states=await store.getApprovedStates(m.subject)
    const stateCodes=states.map(s=>s.state)
    const validStates=states.length>=1 && states.length<=3 &&
      states.every(s=>ALLOWED_STATES.includes(s.state) && s.mlo_ref.trim() &&
        s.entity_ref.trim() && s.valid_until>now)
    const scopeMatches=validStates && m.consent_states===stateCodes.join(',')
    if (m.status!=='active' || !m.paid_once || !id(m.subscription,'sub')) {
      return json(200, {
        entitled: false,
        reason: m.status==='review' ? 'under_review' : (m.status || 'inactive'),
        approvedStates: [],
        ceStatus: 'pending_approval'
      })
    }
    if (m.eligibility_until<=now || !scopeMatches) {
      return json(200, {
        entitled: false,
        reason: 'eligibility_expired_or_unverified',
        approvedStates: [],
        ceStatus: 'pending_approval'
      })
    }
    return json(200, {
      entitled: true,
      status: 'active',
      approvedStates: stateCodes,
      cancelAt: m.cancel_at || null,
      eligibilityUntil: m.eligibility_until,
      ceStatus: 'pending_approval'
    })
  }

  async function checkout(m) {
    await allowed(m,clock())
    await verifyMerchant()
    const price=await stripe('prices/'+m.price+'?expand[]=currency_options')
    ok(monthly(price,m) && price.active===true && (!env.PRODUCT || price.product===env.PRODUCT))
    const portal=await stripe('billing_portal/configurations/'+env.PORTAL)
    ok(portal.active && portal.livemode && portal.id===env.PORTAL &&
       portal.features?.subscription_cancel?.enabled===true &&
       portal.features.subscription_cancel.mode==='at_period_end' &&
       portal.features.subscription_update?.enabled===false)

    const now=clock()
    const attempt=await store.reserveCheckoutAttempt({
      subject: m.subject,
      attempt: randomUUID(),
      now,
      expires: now+3600,
      expectedSnapshot: memberSnapshot(m)
    })
    await allowed(attempt, now)

    const session=await stripe('checkout/sessions',{
      mode:'subscription',customer:m.customer,'line_items[0][price]':m.price,
      'line_items[0][quantity]':'1', success_url:home, cancel_url:home,
      'subscription_data[metadata][wccm_attempt]':attempt.attempt,
      'consent_collection[terms_of_service]':'required',
      expires_at:String(attempt.expires)
    },'wccm-'+attempt.attempt)
    const latest=await store.getMember(m.subject)
    ok(latest && latest.attempt===attempt.attempt && sameConsent(latest,m),409)
    await allowed(latest,clock())
    ok(session.livemode && session.customer===m.customer &&
       session.currency==='usd' && session.amount_subtotal===m.monthly_cents &&
       session.amount_total===m.monthly_cents &&
       session.mode==='subscription' && session.status==='open' &&
       new URL(session.url).origin==='https://checkout.stripe.com')
    return json(200,{url:session.url})
  }

  async function cancel(m) {
    ok(id(m.subscription,'sub') && id(env.PORTAL,'bpc') && m.status!=='canceled',409)
    await verifyMerchant()
    const portal=await stripe('billing_portal/sessions',{
      customer:m.customer,configuration:env.PORTAL,return_url:home,
      'flow_data[type]':'subscription_cancel',
      'flow_data[subscription_cancel][subscription]':m.subscription
    },'wccm-portal-'+randomUUID())
    ok(portal.livemode && portal.customer===m.customer &&
       new URL(portal.url).origin==='https://billing.stripe.com')
    return json(200,{url:portal.url})
  }

  async function webhook(req) {
    const raw=Buffer.from(await req.arrayBuffer())
    ok(raw.length<=262144,413)
    signature(raw,req.headers.get('stripe-signature'),env.SIGNING_SECRET,clock())
    let e
    try { e=JSON.parse(raw) } catch { ok(false,400) }
    ok(e?.livemode===true && e.object==='event' && !e.account && !e.context && id(e.id,'evt'),400)
    if(!['customer.subscription.created','customer.subscription.updated',
         'customer.subscription.deleted','customer.subscription.paused',
         'customer.subscription.resumed'].includes(e.type)) return json(200)
    if(await store.hasReceipt(e.id)) return json(200)
    const o=e.data?.object
    ok(o?.object==='subscription' && id(o.id,'sub') && id(o.customer,'cus'),400)
    const m=await store.getMemberByCustomer(o.customer)
    if(!m || !m.attempt) return json(200)
    await verifyMerchant()
    if(m.subscription && m.subscription!==o.id) {
      if(await store.wasExpired(m.subject,o.id)) return json(200)
      await store.recordUnexpectedSubscription({ eventId: e.id, receivedAt: clock(), subject: m.subject })
      return json(200)
    }
    const s=await stripe('subscriptions/'+o.id+'?expand[]=latest_invoice')
    ok(s.livemode && s.id===o.id && s.customer===m.customer,502)
    // A retired subscription cannot bind to the replacement attempt.
    if(s.metadata?.wccm_attempt!==m.attempt && await store.wasExpired(m.subject,s.id)) return json(200)
    const item=s.items?.data?.[0]
    const matches=m.reserved_consent===memberSnapshot(m) && s.metadata?.wccm_attempt===m.attempt &&
      s.items?.data?.length===1 && !s.items.has_more && item.quantity===1 && monthly(item.price,m) && (!env.PRODUCT || item.price.product===env.PRODUCT)
    const inv=s.latest_invoice
    const paid=inv?.status==='paid' && inv.paid===true && inv.customer===m.customer &&
      inv.subscription===s.id && inv.currency==='usd' && inv.amount_paid===m.monthly_cents &&
      inv.amount_remaining===0 && !inv.paid_out_of_band
    const canceled=m.status==='canceled' || (s.status==='canceled' && m.paid_once && m.subscription===s.id)
    const expired=s.status==='incomplete_expired' && !m.paid_once && !m.founding_ended &&
      (!m.status || m.status==='incomplete') && (!m.subscription || m.subscription===s.id) &&
      inv?.status==='void' && inv.amount_paid===0 && inv.customer===m.customer && inv.subscription===s.id
    const ambiguous=(s.status==='active' && !paid) || (s.status==='incomplete_expired' && !expired) ||
      (s.status==='canceled' && !canceled)
    const status=canceled?'canceled':matches && !ambiguous?s.status:'review'
    const cancelAt=s.cancel_at || (s.cancel_at_period_end?s.current_period_end:null)
    const reviewReason=!matches?'mismatch':canceled?'canceled':cancelAt?'cancel_scheduled':status
    const applied=await store.applyWebhookAtomic({
      eventId: e.id,
      receivedAt: clock(),
      subject: m.subject,
      expectedVersion: m.version,
      expectedCustomer: m.customer,
      expectedAttempt: m.attempt,
      expectedPrice: m.price,
      expectedMonthlyCents: m.monthly_cents,
      subscription: s.id,
      status,
      cancelAt: cancelAt ?? null,
      updateSub: Boolean(matches || m.subscription===s.id),
      reviewReason
    })
    if (!applied?.duplicate) {
      if (canceled && m.status !== 'canceled') {
        await recordAndNotify({ kind: 'subscription_canceled', subject: m.subject, effectiveAt: cancelAt || clock() })
      } else if (cancelAt && !m.cancel_at) {
        await recordAndNotify({ kind: 'subscription_cancel_scheduled', subject: m.subject, effectiveAt: cancelAt })
      } else if (status === 'active' && m.status !== 'active') {
        await recordAndNotify({
          kind: 'subscription_activated',
          subject: m.subject,
          states: m.consent_states,
          monthlyUsd: Math.round(m.monthly_cents / 100)
        })
      }
    }
    return json(200)
  }

  return async req=>{
    try {
      const url=new URL(req.url)
      const path=url.pathname
      ok(env.RUNTIME==='production' && env.MERCHANT==='WCCM')

      if (path==='/billing/auth/config') {
        ok(req.method==='GET', 405)
        const configured = /^https:\/\/[a-z0-9]+\.supabase\.co$/.test(env.AUTH_ORIGIN || '') &&
          /^sb_publishable_[\w-]+$/.test(env.AUTH_PUBLIC_KEY || '')
        return json(200, {
          configured,
          authOrigin: configured ? env.AUTH_ORIGIN : null,
          authPublicKey: configured ? env.AUTH_PUBLIC_KEY : null
        })
      }

      if (path==='/billing/entitlement') {
        ok(req.method==='GET', 405)
        const internalKey=req.headers.get('x-wccm-internal-key')
        if (internalKey) {
          ok(env.INTERNAL_API_KEY && safeEqual(internalKey, env.INTERNAL_API_KEY), 401)
          const subject=url.searchParams.get('subject')
          ok(typeof subject==='string' && subject.length>0 && subject.length<=128, 400)
          return await entitlement(subject)
        }
        ok(/^Bearer \S+$/.test(req.headers.get('authorization') || ''), 401)
        const subject=await authenticate(req.headers.get('authorization'))
        ok(typeof subject==='string' && subject.length>0, 401)
        return await entitlement(subject)
      }

      if (path==='/billing/me') {
        ok(req.method==='GET', 405)
        ok(allowedOrigin(req.headers.get('origin'), env) &&
           /^Bearer \S+$/.test(req.headers.get('authorization') || ''), 403)
        const subject=await authenticate(req.headers.get('authorization'))
        ok(typeof subject==='string' && subject.length>0, 401)
        const m=await store.getMember(subject)
        ok(m && id(m.customer,'cus'), 403)
        return await me(m)
      }

      ok(req.method==='POST',405)

      if (['/billing/consent','/billing/state-change','/billing/manual-cancel'].includes(path)) {
        ok(allowedOrigin(req.headers.get('origin'), env) &&
           /^Bearer \S+$/.test(req.headers.get('authorization') || ''), 403)
        const subject=await authenticate(req.headers.get('authorization'))
        ok(typeof subject==='string' && subject.length>0, 401)
        const m=await store.getMember(subject)
        ok(m && id(m.customer,'cus'), 403)
        if (path==='/billing/consent') return await recordConsent(m, req)
        if (path==='/billing/state-change') return await requestStateChange(m, req)
        return await requestManualCancel(m, req)
      }

      ok(id(env.ACCOUNT,'acct') &&
         /^rk_live_[A-Za-z0-9]{16,}$/.test(env.RESTRICTED_KEY) &&
         /^whsec_[A-Za-z0-9]{16,}$/.test(env.SIGNING_SECRET))
      if(path==='/billing/webhook') return await webhook(req)
      ok(['/billing/checkout','/billing/cancel'].includes(path),404)
      ok(allowedOrigin(req.headers.get('origin'), env) &&
         /^Bearer \S+$/.test(req.headers.get('authorization')) && !req.body,403)
      const subject=await authenticate(req.headers.get('authorization'))
      ok(typeof subject==='string' && subject.length>0,401)
      const m=await store.getMember(subject)
      ok(m && id(m.customer,'cus'),403)
      return await (path.endsWith('/cancel')?cancel(m):checkout(m))
    } catch(e) {
      return json([400,401,403,404,405,409,413,502].includes(e?.status)?e.status:503,
                  {error:'unavailable'})
    }
  }
}
