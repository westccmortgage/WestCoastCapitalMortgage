// Private WCCM server module. Never mount under the static publish directory.
import { createHmac, timingSafeEqual, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { createNotifier, SUPPORT_EMAIL } from './notify.mjs'

export { SUPPORT_EMAIL }

// Commercial decision 2026-12-26 PT. No file fee in any Stripe request.
export const tariff=Object.freeze({baseCents:12900,extraStateCents:5000,
  separateFundedFileCents:49500,automaticFileBilling:false})
export const ALLOWED_STATES=Object.freeze(['CA','FL','TX'])
const home = 'https://westcoastcapitalmortgage.com/partner-with-us.html#mlo'
const ok = (test, status = 503) => { if (!test) throw Object.assign(new Error('closed'), { status }) }
const id = (x, prefix) => typeof x === 'string' && new RegExp('^'+prefix+'_[a-zA-Z0-9]+$').test(x)
const utc = () => Math.floor(Date.now()/1000)
const json = (status, value = {}) => Response.json(value, { status, headers: {
  'Cache-Control':'private, no-store', 'Referrer-Policy':'no-referrer'
}})

export function monthlyCentsForCount(count) {
  ok(Number.isInteger(count) && count>=1 && count<=3, 400)
  return tariff.baseCents+(count-1)*tariff.extraStateCents
}

// Exact Stripe monthly billing cycle anchor calculation (calendar month with end-of-month clamping).
// Example: Jan 31 -> Feb 28 (or Feb 29 in leap year); Mar 31 -> Apr 30; Dec 26 -> Jan 26.
export function stripeNextMonthlyRenewalTimestamp(nowSeconds) {
  const d = new Date(nowSeconds * 1000)
  const year = d.getUTCFullYear()
  const month = d.getUTCMonth() // 0-11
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
// Blocks unresolved placeholders, empty state lists, invalid amounts or missing renewal label.
export function renderConsentWording({ states, monthlyCents, nextRenewalLabel }) {
  ok(Array.isArray(states) && states.length>=1 && states.length<=3 &&
     states.every(s=>ALLOWED_STATES.includes(s)), 400)
  const expected=monthlyCentsForCount(states.length)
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
      `This authorization covers membership only and excludes any funded-file fee.`,
    buttonLabel: `Pay $${monthlyUsd} and start monthly membership`,
    monthlyUsd,
    stateList,
    nextRenewalLabel: renewal
  }
}

// One durable, local volume, one writer. Never run on ephemeral functions.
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
      version INTEGER NOT NULL DEFAULT 0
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

function atomic(db, operation) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = operation()
    db.exec('COMMIT')
    return result
  } catch (e) { db.exec('ROLLBACK'); throw e }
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

// Renewal eligibility audit helper: flags active members needing review or cancellation
// before their next billing cycle (checklist requirement).
export function auditRenewals(db, now=utc(), windowSeconds=7*86400) {
  const cutoff=now+windowSeconds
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
      "SELECT id, requested_states FROM state_change_requests WHERE subject=? AND status='pending_review'"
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

export function billing({db, env, authenticate, transport=fetch, clock=utc, notifier}) {
  const get = (sql,...args)=>db.prepare(sql).get(...args)
  const all = (sql,...args)=>db.prepare(sql).all(...args)
  const run = (sql,...args)=>db.prepare(sql).run(...args)
  const member = sub=>get('SELECT * FROM members WHERE subject=?',sub)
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
    run(
      'INSERT INTO notifications(id,subject,kind,channel,status,sent_at) VALUES (?,?,?,?,?,?)',
      noticeId, event.subject, event.kind, outcome.channel || 'unknown', outcome.status || 'recorded', now
    )
    return { id: noticeId, ...outcome }
  }

  function releaseGatesOpen() {
    const prices=[env.PRICE_1,env.PRICE_2,env.PRICE_3]
    return Boolean(
      env.CHECKOUT==='enabled' && env.STRIPE_APPROVED==='yes' &&
      env.LEGAL_APPROVED==='yes' && env.TARIFF_APPROVED==='yes' &&
      env.STRIPE_REVIEW_REF?.trim() && env.TERMS?.trim() &&
      id(env.PORTAL,'bpc') && id(env.ACCOUNT,'acct') &&
      env.RUNTIME==='production' && env.MERCHANT==='WCCM' &&
      /^rk_live_[A-Za-z0-9]{16,}$/.test(env.RESTRICTED_KEY || '') &&
      /^whsec_[A-Za-z0-9]{16,}$/.test(env.SIGNING_SECRET || '') &&
      prices.every(p=>id(p,'price')) && new Set(prices).size===3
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
  function approvedStatesFor(subject) {
    return all('SELECT * FROM approved_states WHERE subject=? ORDER BY state', subject)
  }
  function allowed(m,now) {
    ok(env.CHECKOUT==='enabled' && env.STRIPE_APPROVED==='yes' &&
       env.LEGAL_APPROVED==='yes' && env.TARIFF_APPROVED==='yes' &&
       env.STRIPE_REVIEW_REF?.trim() && env.TERMS?.trim() &&
       id(env.PORTAL,'bpc'))
    const prices=[env.PRICE_1,env.PRICE_2,env.PRICE_3]
    ok(prices.every(p=>id(p,'price')) && new Set(prices).size===3)
    const states=approvedStatesFor(m.subject)
    // Never silently downgrade or bill a stale jurisdiction.
    const until=m.expires || now+3600
    ok(states.length>=1 && states.length<=3 &&
       states.every(s=>ALLOWED_STATES.includes(s.state) && s.mlo_ref.trim() &&
         s.entity_ref.trim() && s.reviewed_at>0 && s.reviewed_at<=m.consent_at &&
         s.valid_until>until),403)
    const cents=monthlyCentsForCount(states.length)
    ok(m.consent_states===states.map(s=>s.state).join(',') &&
       m.approval_ref.trim() && m.eligibility_until>until && m.consent_ref.trim() &&
       m.consent_at>0 && m.consent_at<=now && m.terms===env.TERMS &&
       m.price===prices[states.length-1] && m.monthly_cents===cents,403)
    ok(!m.subscription && !m.status,409)
  }
  function snapshot(row) {
    return JSON.stringify([row.customer,row.price,row.consent_states,row.consent_ref,
      row.consent_at,row.terms,row.approval_ref,row.monthly_cents])
  }
  function sameConsent(a,b) {
    return snapshot(a)===snapshot(b)
  }

  // GET /billing/me — private portal status view (never exposes secrets or Stripe keys)
  function me(m) {
    const now=clock()
    const gatesOpen=releaseGatesOpen()
    const states=approvedStatesFor(m.subject)
    const stateCodes=states.map(s=>s.state)
    const validStates=states.length>=1 && states.length<=3 &&
      states.every(s=>ALLOWED_STATES.includes(s.state) && s.mlo_ref.trim() &&
        s.entity_ref.trim() && s.reviewed_at>0 && s.valid_until>now+3600)
    const monthlyCents=validStates ? monthlyCentsForCount(states.length) : null
    const nextRenewalTimestamp=stripeNextMonthlyRenewalTimestamp(now)
    const nextRenewalLabel=stripeNextMonthlyRenewalLabel(now)
    const consentPrompt=validStates
      ? renderConsentWording({ states: stateCodes, monthlyCents, nextRenewalLabel })
      : null
    const termsVersion=env.TERMS?.trim() || 'WCCM-MLO-2026-12-26-draft'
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
    const pendingStateChanges=all(
      'SELECT id, current_states, requested_states, proposed_monthly_cents, status, requested_at FROM state_change_requests WHERE subject=? ORDER BY requested_at DESC LIMIT 10',
      m.subject
    )
    const manualCancelRequests=all(
      'SELECT id, channel, requested_at, effective_target_at, status FROM manual_cancel_requests WHERE subject=? ORDER BY requested_at DESC LIMIT 10',
      m.subject
    )
    const notifications=all(
      'SELECT id, kind, channel, status, sent_at FROM notifications WHERE subject=? ORDER BY sent_at DESC LIMIT 10',
      m.subject
    )
    return json(200, {
      approvedStates: states.map(s=>({ state: s.state, reviewedAt: s.reviewed_at, validUntil: s.valid_until })),
      eligibilityUntil: m.eligibility_until,
      monthlyCents,
      monthlyUsd: monthlyCents ? Math.round(monthlyCents/100) : null,
      separateFundedFileUsd: Math.round(tariff.separateFundedFileCents/100),
      automaticFileBilling: tariff.automaticFileBilling,
      termsVersion,
      checkoutEnabled: gatesOpen,
      subscription: {
        active: m.status==='active',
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
    const body=await readJsonBody(req)
    ok(body?.confirmed===true, 400)
    ok(!m.subscription && !m.status, 409)
    const now=clock()
    const states=approvedStatesFor(m.subject)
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
    const monthlyCents=monthlyCentsForCount(states.length)
    const prices=[env.PRICE_1,env.PRICE_2,env.PRICE_3]
    const targetPrice=prices[states.length-1]
    ok(id(targetPrice,'price'), 503)
    // Verify nextRenewalLabel matches actual Stripe calendar month anchor (allow +-5 min clock skew)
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
      states: dbCodes,
      monthlyCents,
      nextRenewalLabel: providedRenewal
    })
    if (typeof body.exactWording === 'string') {
      ok(body.exactWording.trim()===rendered.exactWording, 400)
    }
    const consentRef='cns_'+randomUUID().replace(/-/g,'')
    atomic(db,()=>{
      const row=member(m.subject)
      ok(row && !row.subscription && !row.status && !row.attempt, 409)
      run(
        'INSERT INTO consent_records(consent_ref,subject,approved_states,exact_wording,terms,monthly_cents,currency,cadence,next_renewal_at,consented_at,action) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        consentRef, m.subject, dbCodes.join(','), rendered.exactWording, activeTerms,
        monthlyCents, 'usd', 'month', rendered.nextRenewalLabel, now, 'checkbox_and_submit'
      )
      run(
        'UPDATE members SET consent_states=?, terms=?, consent_at=?, consent_ref=?, price=?, monthly_cents=?, version=version+1 WHERE subject=?',
        dbCodes.join(','), activeTerms, now, consentRef, targetPrice, monthlyCents, m.subject
      )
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
  // Never overwrites active member record or opens a duplicate checkout.
  async function requestStateChange(m, req) {
    const body=await readJsonBody(req)
    const requested=parseStates(body?.states)
    const current=approvedStatesFor(m.subject).map(s=>s.state)
    ok(requested.join(',')!==current.join(','), 409)
    const note=String(body?.note || '').trim().slice(0, 240)
    ok(!/\b\d{3}-\d{2}-\d{4}\b/.test(note), 400)
    const now=clock()
    const changeId='chg_'+randomUUID().replace(/-/g,'')
    const proposedMonthlyCents=monthlyCentsForCount(requested.length)
    atomic(db,()=>{
      run(
        "INSERT INTO state_change_requests(id,subject,current_states,requested_states,proposed_monthly_cents,status,requested_at,note) VALUES (?,?,?,?,?,'pending_review',?,?)",
        changeId, m.subject, current.join(','), requested.join(','), proposedMonthlyCents, now, note
      )
      run('INSERT INTO reviews VALUES (?,?,?)', 'state_change:'+changeId, m.subject, 'state_change_requested')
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
    atomic(db,()=>{
      run(
        "INSERT INTO manual_cancel_requests(id,subject,subscription,channel,requested_at,effective_target_at,status) VALUES (?,?,?,?,?,?,'received')",
        reqId, m.subject, m.subscription, channel, now, m.cancel_at ?? null
      )
      run('INSERT INTO reviews VALUES (?,?,?)', 'manual_cancel:'+reqId, m.subject, 'manual_cancel_requested')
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
  // Never grants access on Stripe redirect; requires webhook-verified active status + valid state approvals.
  function entitlement(subject) {
    const now=clock()
    const m=member(subject)
    if (!m) {
      return json(200, { entitled: false, reason: 'not_found', approvedStates: [], ceStatus: 'pending_approval' })
    }
    const states=approvedStatesFor(m.subject)
    const stateCodes=states.map(s=>s.state)
    const validStates=states.length>=1 && states.length<=3 &&
      states.every(s=>ALLOWED_STATES.includes(s.state) && s.mlo_ref.trim() &&
        s.entity_ref.trim() && s.valid_until>now)
    const scopeMatches=validStates && m.consent_states===stateCodes.join(',')
    if (m.status!=='active' || !id(m.subscription,'sub')) {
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
    allowed(m,clock())
    await verifyMerchant()
    const price=await stripe('prices/'+m.price+'?expand[]=currency_options')
    ok(monthly(price,m) && price.active===true)
    const portal=await stripe('billing_portal/configurations/'+env.PORTAL)
    ok(portal.active && portal.livemode && portal.id===env.PORTAL &&
       portal.features?.subscription_cancel?.enabled===true &&
       portal.features.subscription_cancel.mode==='at_period_end' &&
       portal.features.subscription_update?.enabled===false)
    const attempt=atomic(db,()=>{
      const row=member(m.subject), now=clock()
      ok(row && sameConsent(row,m),409)
      allowed(row,now)
      // Never open a second session after an ambiguous timeout or expired attempt.
      // A human must reconcile in Stripe before releasing an abandoned reservation.
      if(!row.attempt) {
        ok(row.eligibility_until>now+3600,403)
        run('UPDATE members SET attempt=?,started=?,expires=?,reserved_consent=? WHERE subject=?',
            randomUUID(),now,now+3600,snapshot(row),m.subject)
      }
      const reserved=member(m.subject)
      ok(reserved.reserved_consent===snapshot(reserved) && reserved.expires>now && reserved.eligibility_until>=reserved.expires,409)
      return reserved
    })
    const session=await stripe('checkout/sessions',{
      mode:'subscription',customer:m.customer,'line_items[0][price]':m.price,
      'line_items[0][quantity]':'1', success_url:home, cancel_url:home,
      'subscription_data[metadata][wccm_attempt]':attempt.attempt,
      'consent_collection[terms_of_service]':'required',
      expires_at:String(attempt.expires)
    },'wccm-'+attempt.attempt)
    const latest=member(m.subject)
    ok(latest && latest.attempt===attempt.attempt && sameConsent(latest,m),409)
    allowed(latest,clock())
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
    const seen=()=>get('SELECT 1 FROM receipts WHERE event=?',e.id)
    if(seen()) return json(200)
    const o=e.data?.object
    ok(o?.object==='subscription' && id(o.id,'sub') && id(o.customer,'cus'),400)
    const m=get('SELECT * FROM members WHERE customer=?',o.customer)
    if(!m || !m.attempt) return json(200)
    await verifyMerchant()
    if(m.subscription && m.subscription!==o.id) {
      atomic(db,()=>{
        if(seen()) return
        run('INSERT INTO receipts VALUES (?,?)',e.id,clock())
        run('INSERT INTO reviews VALUES (?,?,?)',e.id,m.subject,'unexpected_subscription')
      })
      return json(200)
    }
    // A fresh read prevents late deliveries undoing cancellation.
    const s=await stripe('subscriptions/'+o.id)
    ok(s.livemode && s.id===o.id && s.customer===m.customer,502)
    const item=s.items?.data?.[0]
    const matches=m.reserved_consent===snapshot(m) && s.metadata?.wccm_attempt===m.attempt &&
      s.items?.data?.length===1 && !s.items.has_more && item.quantity===1 && monthly(item.price,m)
    let noticeEvent = null
    atomic(db,()=>{
      if(seen()) return
      const row=member(m.subject)
      ok(row && row.version===m.version && row.customer===m.customer &&
         row.attempt===m.attempt && row.price===m.price && row.monthly_cents===m.monthly_cents,503)
      run('INSERT INTO receipts VALUES (?,?)',e.id,clock())
      const canceled=s.status==='canceled' || m.status==='canceled'
      const status=canceled?'canceled':matches?s.status:'review'
      const cancelAt=s.cancel_at || (s.cancel_at_period_end?s.current_period_end:null)
      if(matches || m.subscription===s.id) {
        run('UPDATE members SET subscription=?, status=?, cancel_at=?, version=version+1 WHERE subject=?',
          s.id,status,cancelAt??null,m.subject)
      } else {
        run("UPDATE members SET status='review', version=version+1 WHERE subject=?",m.subject)
      }
      run('INSERT INTO reviews VALUES (?,?,?)',e.id,m.subject,
          !matches?'mismatch':canceled?'canceled':cancelAt?'cancel_scheduled':status)
      if (canceled && m.status !== 'canceled') {
        noticeEvent = { kind: 'subscription_canceled', subject: m.subject, effectiveAt: cancelAt || clock() }
      } else if (cancelAt && !m.cancel_at) {
        noticeEvent = { kind: 'subscription_cancel_scheduled', subject: m.subject, effectiveAt: cancelAt }
      } else if (status === 'active' && m.status !== 'active') {
        noticeEvent = {
          kind: 'subscription_activated',
          subject: m.subject,
          states: m.consent_states,
          monthlyUsd: Math.round(m.monthly_cents / 100)
        }
      }
    })
    if (noticeEvent) {
      await recordAndNotify(noticeEvent)
    }
    return json(200)
  }
  // authenticate must return a server-verified, WCCM-scoped session subject.
  // Neither a CRM email nor an ID passed by the browser is authorization.
  return async req=>{
    try {
      const url=new URL(req.url)
      const path=url.pathname
      ok(env.RUNTIME==='production' && env.MERCHANT==='WCCM')

      // Public Supabase Auth configuration for private portal login UI (publishable key only, no secrets)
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

      // Internal server-to-server or member-authenticated OurMTG entitlement check
      if (path==='/billing/entitlement') {
        ok(req.method==='GET', 405)
        const internalKey=req.headers.get('x-wccm-internal-key')
        if (internalKey) {
          ok(env.INTERNAL_API_KEY && safeEqual(internalKey, env.INTERNAL_API_KEY), 401)
          const subject=url.searchParams.get('subject')
          ok(typeof subject==='string' && subject.length>0 && subject.length<=128, 400)
          return entitlement(subject)
        }
        ok(/^Bearer \S+$/.test(req.headers.get('authorization') || ''), 401)
        const subject=await authenticate(req.headers.get('authorization'))
        ok(typeof subject==='string' && subject.length>0, 401)
        return entitlement(subject)
      }

      if (path==='/billing/me') {
        ok(req.method==='GET', 405)
        ok(req.headers.get('origin')==='https://westcoastcapitalmortgage.com' &&
           /^Bearer \S+$/.test(req.headers.get('authorization') || ''), 403)
        const subject=await authenticate(req.headers.get('authorization'))
        ok(typeof subject==='string' && subject.length>0, 401)
        const m=member(subject)
        ok(m && id(m.customer,'cus'), 403)
        return me(m)
      }

      ok(req.method==='POST',405)

      if (['/billing/consent','/billing/state-change','/billing/manual-cancel'].includes(path)) {
        ok(req.headers.get('origin')==='https://westcoastcapitalmortgage.com' &&
           /^Bearer \S+$/.test(req.headers.get('authorization') || ''), 403)
        const subject=await authenticate(req.headers.get('authorization'))
        ok(typeof subject==='string' && subject.length>0, 401)
        const m=member(subject)
        ok(m && id(m.customer,'cus'), 403)
        if (path==='/billing/consent') return await recordConsent(m, req)
        if (path==='/billing/state-change') return await requestStateChange(m, req)
        return await requestManualCancel(m, req)
      }

      // Stripe-facing endpoints require full Stripe configuration
      ok(id(env.ACCOUNT,'acct') &&
         /^rk_live_[A-Za-z0-9]{16,}$/.test(env.RESTRICTED_KEY) &&
         /^whsec_[A-Za-z0-9]{16,}$/.test(env.SIGNING_SECRET))
      if(path==='/billing/webhook') return await webhook(req)
      ok(['/billing/checkout','/billing/cancel'].includes(path),404)
      ok(req.headers.get('origin')==='https://westcoastcapitalmortgage.com' &&
         /^Bearer \S+$/.test(req.headers.get('authorization')) && !req.body,403)
      const subject=await authenticate(req.headers.get('authorization'))
      ok(typeof subject==='string' && subject.length>0,401)
      const m=member(subject)
      ok(m && id(m.customer,'cus'),403)
      return await (path.endsWith('/cancel')?cancel(m):checkout(m))
    } catch(e) {
      return json([400,401,403,404,405,409,413,502].includes(e?.status)?e.status:503,
                  {error:'unavailable'})
    }
  }
}
