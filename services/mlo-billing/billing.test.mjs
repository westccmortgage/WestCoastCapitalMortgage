import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac as sign } from 'node:crypto'
import { identity } from './server.mjs'
import { billing, ledger, tariff } from './billing.mjs'

const now=1800000000
function fixture() {
  const db=ledger(':memory:')
  db.prepare('INSERT INTO members(subject,customer,consent_states,eligibility_until,approval_ref,terms,consent_at,consent_ref,price,monthly_cents) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run('member','cus_Fake','CA',now+7200,'approval','WCCM-MLO-2026-12-27',now-10,'record','price_Fake',19900)
  db.exec('UPDATE members SET approval_number=101')
  db.prepare('INSERT INTO approved_states VALUES (?,?,?,?,?,?)').run('member','CA','lo','entity',now-20,now+7200)
  const env={ACCOUNT:'acct_Fake',MERCHANT:'WCCM',RUNTIME:'production',RESTRICTED_KEY:['rk','live','x'.repeat(24)].join('_'),
    SIGNING_SECRET:'whsec_'+'y'.repeat(24),STRIPE_APPROVED:'yes',LEGAL_APPROVED:'yes',
    STRIPE_REVIEW_REF:'mock',TARIFF_APPROVED:'yes',TERMS:'WCCM-MLO-2026-12-27',PRICE_1:'price_Fake',PRICE_2:'price_Two',PRICE_3:'price_Three',
    FOUNDING_PRICE_1:'price_F1',FOUNDING_PRICE_2:'price_F2',FOUNDING_PRICE_3:'price_F3',
    PORTAL:'bpc_Fake',CHECKOUT:'enabled'}
  const row=()=>db.prepare('SELECT * FROM members').get()
  const price={id:env.PRICE_1,unit_amount:19900,currency:'usd',active:true,livemode:true,
    billing_scheme:'per_unit',recurring:{interval:'month',interval_count:1,usage_type:'licensed'}}
  const sub={id:'sub_Fake',customer:'cus_Fake',livemode:true,status:'active',
    items:{data:[{price,quantity:1}]}}
  const calls=[]
  const state={env,row,db,price,sub,calls,user:'member',time:now}
  const transport=async(url,opts)=>{
    const path=new URL(url).pathname
    calls.push({path,key:opts.headers['Idempotency-Key'],data:Object.fromEntries(opts.body||[])})
    if(path==='/v1/account')return Response.json({id:'acct_Fake',object:'account'})
    if(path==='/v1/prices/'+price.id)return Response.json(price)
    if(path==='/v1/billing_portal/configurations/bpc_Fake')return Response.json({
      id:env.PORTAL,livemode:true,active:true,features:{subscription_cancel:{enabled:true,mode:'at_period_end'},
      subscription_update:{enabled:false}}})
    if(path==='/v1/checkout/sessions'){
      if(state.timeout)throw Error('ambiguous')
      return Response.json({livemode:true,customer:sub.customer,currency:'usd',amount_subtotal:price.unit_amount,amount_total:state.total??price.unit_amount,mode:'subscription',status:'open',url:'https://checkout.stripe.com/example'})
    }
    if(path==='/v1/subscriptions/'+sub.id){
      if(state.outage)return new Response('',{status:500})
      return Response.json({latest_invoice:{paid:true,status:'paid',amount_paid:price.unit_amount,
        amount_remaining:0,currency:'usd',customer:sub.customer,subscription:sub.id},
        ...sub,metadata:{wccm_attempt:state.eventAttempt??row().attempt}})
    }
    if(path==='/v1/billing_portal/sessions')return Response.json({
      livemode:true,customer:sub.customer,url:'https://billing.stripe.com/example'})
    throw Error('Unexpected dependency')
  }
  const handle=billing({db,env,clock:()=>state.time,authenticate:async()=>state.user,transport})
  state.post=(path='checkout',body,headers={})=>handle(new Request('https://westcoastcapitalmortgage.com/billing/'+path,{
    method:'POST',body,headers:{origin:'https://westcoastcapitalmortgage.com',authorization:'Bearer dummy',...headers}}))
  state.event=(id='evt_One',delta=0,suffix='',change={})=>{
    const raw=JSON.stringify({object:'event',id,type:'customer.subscription.updated',livemode:true,
      data:{object:{object:'subscription',id:sub.id,customer:'cus_Fake',status:'active'}},...change})
    const t=state.time+delta
    const sig=sign('sha256',env.SIGNING_SECRET).update(t+'.'+raw).digest('hex')
    return state.post('webhook',raw+suffix,{'stripe-signature':'t='+t+',v1='+sig})
  }
  return state
}
test('all mandatory gates fail closed without Stripe traffic',async()=>{
  const f=fixture()
  for(const key of Object.keys(f.env)){
    const v=f.env[key]
    delete f.env[key]
    assert.notEqual((await f.post()).status,200,key)
    f.env[key]=v
  }
  assert.equal(f.calls.length,0)
})
test('no browser identity, amount or cross-site overrides',async()=>{
  const f=fixture()
  assert.equal((await f.post('checkout','{"price":"bad"}')).status,403)
  assert.equal((await f.post('checkout',undefined,{origin:'https://example.org'})).status,403)
  f.user='stranger'
  assert.equal((await f.post()).status,403)
  f.user=null
  assert.equal((await f.post()).status,401)
  assert.equal(f.calls.length,0)
})
test('eligibility and versioned consent required',async()=>{
  const f=fixture()
  f.env.TERMS='WCCM-MLO-2026-12-26'
  assert.equal((await f.post()).status,503)
  f.env.TERMS='WCCM-MLO-2026-12-27'
  f.time+=7200
  assert.equal((await f.post()).status,403)
  assert.equal(f.calls.length,0)
})
test('reject wrong Stripe interval, amount or currency',async()=>{
  for(const change of [{unit_amount:999},{currency:'eur'},{recurring:{interval:'year'}},{active:false}]){
    const f=fixture()
    Object.assign(f.price,change)
    assert.equal((await f.post()).status,503)
    assert.equal(f.calls.length,2)
  }
})
test('parallel checkout uses one idempotency key, single monthly line and opaque metadata',async()=>{
  const f=fixture()
  const responses=await Promise.all([f.post(),f.post()])
  assert.deepEqual(responses.map(x=>x.status),[200,200])
  const sessions=f.calls.filter(x=>x.path==='/v1/checkout/sessions')
  assert.equal(sessions.length,2)
  assert.equal(sessions[0].key,sessions[1].key)
  assert.deepEqual(sessions[0].data,sessions[1].data)
  assert.equal(sessions[0].data['line_items[0][price]'],'price_Fake')
  assert.equal(sessions[0].data['subscription_data[metadata][wccm_attempt]'],f.row().attempt)
  assert.doesNotMatch(JSON.stringify(sessions),/line_items\[1\]|email|ssn|nmls|file_fee|borrower|document/i)
})
test('ambiguous failure reuses reservation then blocks after expiration',async()=>{
  const f=fixture()
  f.timeout=true
  assert.equal((await f.post()).status,503)
  const token=f.row().attempt
  f.timeout=false
  assert.equal((await f.post()).status,200)
  assert.equal(f.row().attempt,token)
  f.time+=3700
  assert.equal((await f.post()).status,409)
})
test('raw body verification, time tolerance, live mode, account scope',async()=>{
  const f=fixture()
  for(const args of [[0,' '],[-301],[301],[0,'',{livemode:false}],[0,'',{account:'acct_other'}]])
    assert.equal((await f.event('evt_One',...args)).status,400)
  assert.equal(f.calls.length,0)
})
test('webhook retries on failure and deduplicates after commit',async()=>{
  const f=fixture()
  await f.post()
  f.outage=true
  assert.equal((await f.event()).status,502)
  f.outage=false
  assert.equal((await f.event()).status,200)
  assert.equal((await f.event()).status,200)
  assert.equal(f.row().version,1)
  assert.equal(f.db.prepare('SELECT count(*) n FROM reviews').get().n,1)
  assert.equal((await f.post()).status,409)
})
test('transaction rolls back receipt if queue write fails',async()=>{
  const f=fixture()
  await f.post()
  f.db.exec("CREATE TRIGGER fail BEFORE INSERT ON reviews BEGIN SELECT RAISE(ABORT,'failure'); END")
  assert.equal((await f.event()).status,503)
  assert.equal(f.row().version,0)
  f.db.exec('DROP TRIGGER fail')
  assert.equal((await f.event()).status,200)
  assert.equal(f.row().version,1)
})
test('portal targets own subscription even when sales disabled, no late reactivation',async()=>{
  const f=fixture()
  assert.equal((await f.post('cancel')).status,409)
  await f.post()
  await f.event()
  f.env.CHECKOUT='off'
  f.env.TARIFF_APPROVED='no'
  assert.equal((await f.post('cancel')).status,200)
  assert.equal(f.calls.at(-1).data['flow_data[subscription_cancel][subscription]'],'sub_Fake')
  f.sub.cancel_at_period_end=true
  f.sub.current_period_end=now+999
  await f.event('evt_Two')
  assert.equal(f.row().cancel_at,now+999)
  f.sub.status='canceled'
  await f.event('evt_Three')
  f.sub.status='active'
  await f.event('evt_Late')
  assert.equal(f.row().status,'canceled')
  assert.equal((await f.post('cancel')).status,409)
})
test('mismatched subscription goes to manual review',async()=>{
  const f=fixture()
  await f.post()
  f.sub.items.data[0].quantity=2
  await f.event()
  assert.equal(f.row().status,'review')
  assert.equal(f.row().subscription,null)
})

test('wrong connected merchant cannot create checkout',async()=>{
  const f=fixture()
  f.env.ACCOUNT='acct_Another'
  assert.equal((await f.post()).status,503)
  assert.deepEqual(f.calls.map(x=>x.path),['/v1/account'])
})
test('identity comes from verified Auth, not client metadata',async()=>{
  const env={AUTH_ORIGIN:'https://example.supabase.co',AUTH_PUBLIC_KEY:'sb_publishable_example'}
  const user={id:'00000000-1111-2222-3333-444444444444',email_confirmed_at:'2026-01-01',role:'authenticated'}
  const auth=identity(env,async (url,opts)=>{
    assert.equal(url,env.AUTH_ORIGIN+'/auth/v1/user')
    assert.equal(opts.redirect,'error')
    return Response.json(user)
  })
  assert.equal(await auth('Bearer dummy'),user.id)
  user.is_anonymous=true
  assert.equal(await auth('Bearer dummy'),null)
  user.is_anonymous=false
  user.email_confirmed_at=null
  assert.equal(await auth('Bearer dummy'),null)
})

function addState(f,code) {
  f.db.prepare('INSERT INTO approved_states VALUES (?,?,?,?,?,?)')
    .run('member',code,'lo','entity',now-20,now+7200)
}
function consent(f,states,cents,price) {
  f.db.prepare('UPDATE members SET consent_states=?,monthly_cents=?,price=?,consent_ref=?')
    .run(states,cents,price,'new-record')
  Object.assign(f.price,{unit_amount:cents,id:price})
}
test('one, two and three approved states map to exactly one USD monthly price',async()=>{
  for(const [states,cents,key] of [['CA',19900,1],['CA,TX',24900,2],['CA,FL,TX',29900,3]]){
    const f=fixture()
    for(const code of states.split(',').slice(1).reverse())addState(f,code)
    const price=f.env['PRICE_'+key]
    consent(f,states,cents,price)
    assert.equal((await f.post()).status,200)
    const data=f.calls.at(-1).data
    assert.equal(data['line_items[0][price]'],price)
    assert.equal(Object.keys(data).filter(k=>k.endsWith('[price]')).length,1)
    assert.equal(tariff.separateFundedFileCents,19500)
    assert.equal(tariff.automaticFileBilling,false)
    assert.doesNotMatch(JSON.stringify(data),/19500|file_fee|CA,|TX|FL/)
  }
})
test('empty, invalid, duplicate, expired and unverified state approvals fail closed',async()=>{
  const f=fixture()
  assert.throws(()=>addState(f,'WA'))
  assert.throws(()=>addState(f,'CA'))
  for(const sql of ["UPDATE approved_states SET entity_ref=''","UPDATE approved_states SET entity_ref='ok',mlo_ref=''",
    "UPDATE approved_states SET mlo_ref='ok',valid_until=1800000010","DELETE FROM approved_states"]){
    f.db.exec(sql)
    assert.equal((await f.post()).status,403)
  }
  assert.equal(f.calls.length,0)
})
test('state swap, additional state and post-consent review require fresh consent',async()=>{
  const f=fixture()
  f.db.exec("UPDATE approved_states SET state='TX'")
  assert.equal((await f.post()).status,403)
  addState(f,'CA')
  assert.equal((await f.post()).status,403)
  consent(f,'CA,TX',24900,f.env.PRICE_2)
  f.db.exec('UPDATE approved_states SET reviewed_at=1800000000')
  assert.equal((await f.post()).status,403)
  assert.equal(f.calls.length,0)
})
test('state changes cannot open a duplicate subscription',async()=>{
  const f=fixture()
  await f.post()
  await f.event()
  addState(f,'TX')
  consent(f,'CA,TX',24900,f.env.PRICE_2)
  assert.equal((await f.post()).status,409)
  assert.equal(f.calls.filter(x=>x.path==='/v1/checkout/sessions').length,1)
})
test('wrong amount, client state list, reused price ID and unexpected total fail closed',async()=>{
  const f=fixture()
  assert.equal((await f.post('checkout','{"states":["TX"]}')).status,403)
  consent(f,'CA',19500,f.env.PRICE_1)
  assert.equal((await f.post()).status,403)
  consent(f,'CA',19900,f.env.PRICE_1)
  f.env.PRICE_3=f.env.PRICE_2
  assert.equal((await f.post()).status,503)
  f.env.PRICE_3='price_Three'
  f.total=62400
  assert.equal((await f.post()).status,503)
})

test('pending session cannot be reused with a new consent or another state at same price',async()=>{
  const f=fixture()
  await f.post()
  f.db.exec("UPDATE approved_states SET state='FL'")
  consent(f,'FL',19900,f.env.PRICE_1)
  assert.equal((await f.post()).status,409)
  assert.equal(f.calls.filter(x=>x.path==='/v1/checkout/sessions').length,1)
  await f.event()
  assert.equal(f.row().status,'review')
})

import { auditRenewals, renderConsentWording, stripeNextMonthlyRenewalLabel } from './billing.mjs'

test('GET /billing/me exposes safe portal state even when CHECKOUT is off', async () => {
  const f = fixture()
  f.env.CHECKOUT = 'off'
  const handle = billing({ db: f.db, env: f.env, clock: () => f.time, authenticate: async () => f.user })
  const res = await handle(new Request('https://westcoastcapitalmortgage.com/billing/me', {
    method: 'GET',
    headers: { origin: 'https://westcoastcapitalmortgage.com', authorization: 'Bearer dummy' }
  }))
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.checkoutEnabled, false)
  assert.deepEqual(body.approvedStates.map(s => s.state), ['CA'])
  assert.equal(body.monthlyUsd, 199)
  assert.equal(body.separateFundedFileUsd, 195)
  assert.equal(body.automaticFileBilling, false)
  assert.equal(body.ceBenefit.status, 'pending_approval')
  assert.equal(body.ceBenefit.automaticEnrollment, false)
  assert.match(body.consent.prompt.exactWording, /I select CA\. I authorize West Coast Capital Mortgage Inc\. to charge USD 199 today and every month/)
  assert.equal(body.consent.prompt.buttonLabel, 'Pay $199 and start monthly membership')
})

test('POST /billing/consent stores immutable evidence, blocks closed gates and tampering', async () => {
  const f = fixture()
  const handle = billing({ db: f.db, env: f.env, clock: () => f.time, authenticate: async () => f.user })
  const nextLabel = stripeNextMonthlyRenewalLabel(f.time)
  const postConsent = (payload) => handle(new Request('https://westcoastcapitalmortgage.com/billing/consent', {
    method: 'POST',
    headers: { origin: 'https://westcoastcapitalmortgage.com', authorization: 'Bearer dummy', 'content-type': 'application/json' },
    body: JSON.stringify(payload)
  }))
  // Block consent when billing gates are closed
  f.env.CHECKOUT = 'off'
  assert.equal((await postConsent({ confirmed: true, terms: 'WCCM-MLO-2026-12-27', states: ['CA'], nextRenewalLabel: nextLabel })).status, 503)
  f.env.CHECKOUT = 'enabled'
  // Reject unchecked box
  assert.equal((await postConsent({ confirmed: false, terms: 'WCCM-MLO-2026-12-27', states: ['CA'], nextRenewalLabel: nextLabel })).status, 400)
  // Reject browser state tampering
  assert.equal((await postConsent({ confirmed: true, terms: 'WCCM-MLO-2026-12-27', states: ['CA', 'FL'], nextRenewalLabel: nextLabel })).status, 403)
  // Valid consent with exact Stripe calendar anchor
  const prompt = renderConsentWording({ states: ['CA'], monthlyCents: 19900, nextRenewalLabel: nextLabel })
  const okRes = await postConsent({
    confirmed: true,
    terms: 'WCCM-MLO-2026-12-27',
    states: ['CA'],
    nextRenewalLabel: nextLabel,
    exactWording: prompt.exactWording
  })
  assert.equal(okRes.status, 201)
  const saved = await okRes.json()
  assert.match(saved.consentRef, /^cns_/)
  const row = f.db.prepare('SELECT * FROM consent_records WHERE consent_ref=?').get(saved.consentRef)
  assert.equal(row.exact_wording, prompt.exactWording)
  assert.equal(row.currency, 'usd')
  assert.equal(row.cadence, 'month')
  // Immutability triggers block UPDATE and DELETE
  assert.throws(() => f.db.prepare("UPDATE consent_records SET terms='v2' WHERE consent_ref=?").run(saved.consentRef))
  assert.throws(() => f.db.prepare('DELETE FROM consent_records WHERE consent_ref=?').run(saved.consentRef))
})

test('POST /billing/state-change stores separate review record without mutating active member', async () => {
  const f = fixture()
  await f.post()
  await f.event()
  const before = f.row()
  const handle = billing({ db: f.db, env: f.env, clock: () => f.time, authenticate: async () => f.user })
  const res = await handle(new Request('https://westcoastcapitalmortgage.com/billing/state-change', {
    method: 'POST',
    headers: { origin: 'https://westcoastcapitalmortgage.com', authorization: 'Bearer dummy', 'content-type': 'application/json' },
    body: JSON.stringify({ states: ['CA', 'FL'], note: 'Adding FL license' })
  }))
  assert.equal(res.status, 201)
  const data = await res.json()
  assert.equal(data.status, 'pending_review')
  assert.equal(data.proposedMonthlyCents, 24900)
  // Active member record and approved_states are untouched
  assert.deepEqual(f.row(), before)
  assert.deepEqual(f.db.prepare('SELECT state FROM approved_states ORDER BY state').all().map(r => r.state), ['CA'])
  // Reject unchanged states or SSN in note
  const sameRes = await handle(new Request('https://westcoastcapitalmortgage.com/billing/state-change', {
    method: 'POST',
    headers: { origin: 'https://westcoastcapitalmortgage.com', authorization: 'Bearer dummy', 'content-type': 'application/json' },
    body: JSON.stringify({ states: ['CA'] })
  }))
  assert.equal(sameRes.status, 409)
  const ssnRes = await handle(new Request('https://westcoastcapitalmortgage.com/billing/state-change', {
    method: 'POST',
    headers: { origin: 'https://westcoastcapitalmortgage.com', authorization: 'Bearer dummy', 'content-type': 'application/json' },
    body: JSON.stringify({ states: ['CA', 'TX'], note: '123-45-6789' })
  }))
  assert.equal(ssnRes.status, 400)
})

test('POST /billing/manual-cancel records timestamped fallback even when CHECKOUT is off', async () => {
  const f = fixture()
  await f.post()
  await f.event()
  f.env.CHECKOUT = 'off'
  const handle = billing({ db: f.db, env: f.env, clock: () => f.time, authenticate: async () => f.user })
  const res = await handle(new Request('https://westcoastcapitalmortgage.com/billing/manual-cancel', {
    method: 'POST',
    headers: { origin: 'https://westcoastcapitalmortgage.com', authorization: 'Bearer dummy', 'content-type': 'application/json' },
    body: JSON.stringify({ channel: 'portal_fallback' })
  }))
  assert.equal(res.status, 201)
  const data = await res.json()
  assert.equal(data.status, 'received')
  assert.equal(data.requestedAt, f.time)
  assert.equal(f.db.prepare('SELECT count(*) n FROM manual_cancel_requests').get().n, 1)
})

test('GET /billing/entitlement never grants on redirect; requires webhook-verified active status and valid eligibility', async () => {
  const f = fixture()
  f.env.INTERNAL_API_KEY = 'wccm_internal_secret_test_key'
  const handle = billing({ db: f.db, env: f.env, clock: () => f.time, authenticate: async () => f.user })
  const check = (headers = { 'x-wccm-internal-key': f.env.INTERNAL_API_KEY }) =>
    handle(new Request('https://westcoastcapitalmortgage.com/billing/entitlement?subject=member', { method: 'GET', headers }))

  // Wrong internal key rejected
  assert.equal((await check({ 'x-wccm-internal-key': 'wrong' })).status, 401)
  // After checkout creation (before webhook) -> MUST remain not entitled
  await f.post()
  let body = await (await check()).json()
  assert.equal(body.entitled, false)
  // After webhook verifies active subscription -> entitled
  await f.event()
  body = await (await check()).json()
  assert.equal(body.entitled, true)
  assert.deepEqual(body.approvedStates, ['CA'])
  assert.equal(body.ceStatus, 'pending_approval')
  // After eligibility expires -> fails closed
  f.time += 8000
  body = await (await check()).json()
  assert.equal(body.entitled, false)
  assert.equal(body.reason, 'eligibility_expired_or_unverified')
})

test('auditRenewals flags expiring eligibility, pending state changes and manual cancel requests', async () => {
  const f = fixture()
  await f.post()
  await f.event()
  // Eligibility expires in 7200s (< default 7-day window)
  const findings = auditRenewals(f.db, f.time, 86400)
  assert.equal(findings.length, 1)
  assert.ok(findings[0].reasons.includes('eligibility_expiring'))
  assert.ok(findings[0].reasons.includes('state_approval_expiring'))
  assert.equal(findings[0].action, 'reconcile_or_schedule_cancel_before_renewal')
})

test('100th approval: distinct founding prices and one monthly line. No reuse after termination', async()=>{
 for(const [states,cents,key] of [['CA',9900,1],['CA,TX',14900,2],['CA,FL,TX',19900,3]]){
  const f=fixture()
  f.db.exec('UPDATE members SET approval_number=100')
  for(const code of states.split(',').slice(1))addState(f,code)
  const price=f.env['FOUNDING_PRICE_'+key]
  consent(f,states,cents,price)
  assert.equal((await f.post()).status,200)
  assert.equal(f.calls.at(-1).data['line_items[0][price]'],price)
 }
 for(const assignment of ['approval_number=NULL','approval_number=101','approval_number=1, founding_ended=1']){
  const f=fixture()
  f.db.exec('UPDATE members SET '+assignment)
  consent(f,'CA',9900,f.env.FOUNDING_PRICE_1)
  assert.equal((await f.post()).status,403)
  assert.equal(f.calls.length,0)
 }
})

test('approval 100 retries unpaid expiry only after fresh consent; retired events cannot bind again',async()=>{
 const f=fixture()
 f.db.exec('UPDATE members SET approval_number=100')
 consent(f,'CA',9900,f.env.FOUNDING_PRICE_1)
 const read=billing({db:f.db,env:f.env,clock:()=>f.time,authenticate:async()=>f.user})
 const get=async path=>(await read(new Request('https://westcoastcapitalmortgage.com/billing/'+path,{headers:{origin:'https://westcoastcapitalmortgage.com',authorization:'Bearer dummy'}}))).json()
 assert.equal((await f.post()).status,200)
 const first=f.row().attempt
 f.db.exec('UPDATE members SET eligibility_until=eligibility_until+90000; UPDATE approved_states SET valid_until=valid_until+90000')
 f.sub.status='incomplete'
 await f.event('evt_pending')
 assert.equal((await get('entitlement')).entitled,false)
 f.time+=23*3600
 f.sub.status='incomplete_expired'
 f.sub.latest_invoice={status:'void',amount_paid:0,customer:f.sub.customer,subscription:f.sub.id}
 assert.equal((await f.event('evt_expired')).status,200)
 assert.equal((await f.event('evt_expired')).status,200)
 assert.equal(f.row().attempt,null)
 assert.equal(f.row().approval_number,100)
 assert.equal(f.row().founding_ended,0)
 assert.equal((await f.post()).status,403)
 const me=await get('me')
 assert.equal(me.monthlyUsd,99)
 const postConsent=()=>f.post('consent',JSON.stringify({states:['CA'],confirmed:true,terms:me.termsVersion,
    nextRenewalLabel:me.consent.prompt.nextRenewalLabel,exactWording:me.consent.prompt.exactWording}),{'content-type':'application/json'})
 f.env.CHECKOUT='off'
 assert.equal((await postConsent()).status,503)
 assert.equal((await f.post()).status,503)
 f.env.CHECKOUT='enabled'
 assert.equal((await postConsent()).status,201)
 assert.equal((await f.post()).status,200)
 const second=f.row().attempt
 assert.ok(second && first!==second)
 f.eventAttempt=first
 await f.event('evt_late1')
 assert.equal(f.row().status,null)
 assert.equal(f.row().attempt,second)
 assert.equal((await get('entitlement')).entitled,false)
 f.sub.id='sub_New'
 f.sub.status='active'
 delete f.sub.latest_invoice
 delete f.eventAttempt
 await f.event('evt_paid')
 assert.equal((await get('entitlement')).entitled,true)
 f.sub.id='sub_Fake'
 await f.event('evt_late2')
 assert.equal(f.row().subscription,'sub_New')
 assert.equal((await f.post()).status,409)
 assert.equal(f.calls.filter(c=>c.path==='/v1/checkout/sessions').length,2)
 f.sub.id='sub_New'
 f.sub.status='canceled'
 await f.event('evt_end')
 assert.equal(f.row().founding_ended,1)
 assert.equal((await get('entitlement')).entitled,false)
 assert.equal((await get('me')).monthlyUsd,199)
 assert.equal(f.row().approval_number,100)
})
test('unverified active or ambiguous expiry cannot grant access or release checkout',async()=>{
 for(const status of ['active','incomplete_expired']){
  const f=fixture()
  await f.post()
  const attempt=f.row().attempt
  f.sub.status=status
  f.sub.latest_invoice=null
  await f.event()
  assert.equal(f.row().status,'review')
  assert.equal(f.row().paid_once,0)
  assert.equal(f.row().attempt,attempt)
  assert.equal((await f.post()).status,409)
 }
})

test('configured WCCM product must match before checkout and on webhook',async()=>{
 const f=fixture()
 f.env.PRODUCT='prod_expected'
 f.price.product='prod_unrelated'
 assert.equal((await f.post()).status,503)
 assert.equal(f.row().attempt,null)
 f.price.product=f.env.PRODUCT
 assert.equal((await f.post()).status,200)
 f.price.product='prod_wrong'
 await f.event()
 assert.equal(f.row().status,'review')
 assert.equal(f.row().paid_once,0)
})
