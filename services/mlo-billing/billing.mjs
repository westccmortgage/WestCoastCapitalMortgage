// Private WCCM server module. Never mount under the static publish directory.
import { createHmac, timingSafeEqual, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

// Commercial decision 2026-12-26 PT. No file fee in any Stripe request.
export const tariff=Object.freeze({baseCents:12900,extraStateCents:5000,
  separateFundedFileCents:49500,automaticFileBilling:false})
const home = 'https://westcoastcapitalmortgage.com/partner-with-us.html#mlo'
const ok = (test, status = 503) => { if (!test) throw Object.assign(new Error('closed'), { status }) }
const id = (x, prefix) => typeof x === 'string' && new RegExp('^'+prefix+'_[a-zA-Z0-9]+$').test(x)
const utc = () => Math.floor(Date.now()/1000)
const json = (status, value = {}) => Response.json(value, { status, headers: {
  'Cache-Control':'private, no-store', 'Referrer-Policy':'no-referrer'
}})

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

export function billing({db, env, authenticate, transport=fetch, clock=utc}) {
  const get = (sql,...args)=>db.prepare(sql).get(...args)
  const run = (sql,...args)=>db.prepare(sql).run(...args)
  const member = sub=>get('SELECT * FROM members WHERE subject=?',sub)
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
  function allowed(m,now) {
    ok(env.CHECKOUT==='enabled' && env.STRIPE_APPROVED==='yes' &&
       env.LEGAL_APPROVED==='yes' && env.TARIFF_APPROVED==='yes' &&
       env.STRIPE_REVIEW_REF?.trim() && env.TERMS?.trim() &&
       id(env.PORTAL,'bpc'))
    const prices=[env.PRICE_1,env.PRICE_2,env.PRICE_3]
    ok(prices.every(p=>id(p,'price')) && new Set(prices).size===3)
    const states=db.prepare('SELECT * FROM approved_states WHERE subject=? ORDER BY state').all(m.subject)
    // Never silently downgrade or bill a stale jurisdiction.
    const until=m.expires || now+3600
    ok(states.length>=1 && states.length<=3 &&
       states.every(s=>['CA','FL','TX'].includes(s.state) && s.mlo_ref.trim() &&
         s.entity_ref.trim() && s.reviewed_at>0 && s.reviewed_at<=m.consent_at &&
         s.valid_until>until),403)
    const cents=tariff.baseCents+(states.length-1)*tariff.extraStateCents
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
    })
    return json(200)
  }
  // authenticate must return a server-verified, WCCM-scoped session subject.
  // Neither a CRM email nor an ID passed by the browser is authorization.
  return async req=>{
    try {
      ok(req.method==='POST',405)
      ok(id(env.ACCOUNT,'acct') && env.RUNTIME==='production' && env.MERCHANT==='WCCM' &&
         /^rk_live_[A-Za-z0-9]{16,}$/.test(env.RESTRICTED_KEY) &&
         /^whsec_[A-Za-z0-9]{16,}$/.test(env.SIGNING_SECRET))
      const path=new URL(req.url).pathname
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
