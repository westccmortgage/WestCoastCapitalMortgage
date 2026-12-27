// Temporary pre-launch lock. Keep servicing verified webhooks and cancellations.
// Do not let old environment flags override the hold or quote legacy plans.
import { createNetlifyBillingHandler } from '../../services/mlo-billing/netlify-function.mjs'
let handler
export default async function locked(req) {
  const path = new URL(req.url).pathname
  if(path==='/billing/preflight') return preflight(req)
  if (['/billing/checkout','/billing/consent','/billing/state-change','/billing/me'].includes(path)) {
    return Response.json({error:'enrollment_paused'}, {status:503, headers:{'Cache-Control':'no-store'}})
  }
  handler ??= createNetlifyBillingHandler({...process.env,WCCM_CHECKOUT:'disabled'})
  return handler(req)
}
// Short-lived, authenticated operator preflight. Fixed Stripe GETs only.
// No supplied URLs, tokens, account IDs or customer data are forwarded.
import { createHash } from 'node:crypto'
let result
async function catalog(env) {
  const key=env.WCCM_RESTRICTED_KEY
  if(env.WCCM_MERCHANT!=='WCCM' || env.WCCM_RUNTIME!=='production' ||
     !/^rk_live_[a-zA-Z0-9]+$/.test(key) || !/^acct_[a-zA-Z0-9]+$/.test(env.WCCM_ACCOUNT)) return {ready:false}
  async function get(path) {
    try {
      const r=await fetch('https://api.stripe.com/v1/'+path,{method:'GET',redirect:'error',
        headers:{Authorization:'Bearer '+key,'Stripe-Version':'2024-06-20'},signal:AbortSignal.timeout(4500)})
      return r.ok?await r.json():{http:r.status}
    } catch {return {http:0}}
  }
  const a=await get('account')
  if(a.id!==env.WCCM_ACCOUNT) return {match:false,http:a.http}
  const name=[a.business_profile?.name,a.company?.name,a.settings?.dashboard?.display_name]
    .some(n=>/^westcoastcapitalmortgage(inc)?$/.test((n||'').toLowerCase().replace(/[^a-z]/g,'')))
  if(!name)return {match:true,name:false}
  const prices=await Promise.all(['PRICE_1','PRICE_2','PRICE_3','FOUNDING_PRICE_1','FOUNDING_PRICE_2','FOUNDING_PRICE_3'].map(async k=>{
    const id=env['WCCM_'+k]
    if(!/^price_[a-zA-Z0-9]+$/.test(id))return 'missing'
    const p=await get('prices/'+id)
    return p.id===id && p.active && p.livemode && p.currency==='usd' && p.recurring?.interval==='month' &&
      p.recurring.interval_count===1 && p.billing_scheme==='per_unit' ? p.unit_amount : p.http??'invalid'
  }))
  const portal=/^bpc_[a-zA-Z0-9]+$/.test(env.WCCM_PORTAL)?await get('billing_portal/configurations/'+env.WCCM_PORTAL):{}
  const webhook=await get('webhook_endpoints?limit=100')
  const endpoint=webhook.data?.find(w=>w.url==='https://westcoastcapitalmortgage.com/billing/webhook')
  const list=await get('prices?active=true&limit=100')
  return {match:true,name,charges:a.charges_enabled,payouts:a.payouts_enabled,prices,
    portal:portal.http??Boolean(portal.active && portal.livemode && portal.features?.subscription_cancel?.enabled &&
      portal.features.subscription_cancel.mode==='at_period_end' && !portal.features.subscription_update?.enabled),
    endpoint:webhook.http??(endpoint?{enabled:endpoint.status==='enabled' && endpoint.livemode,
      events:['created','updated','deleted','paused','resumed'].filter(k=>!endpoint.enabled_events.includes('*')&&!endpoint.enabled_events.includes('customer.subscription.'+k))}:'not seen'),
    candidates:list.http??list.data?.filter(p=>p.livemode && p.currency==='usd' && p.recurring?.interval==='month'
      && [9900,14900,19900,24900,29900].includes(p.unit_amount)).map(p=>p.unit_amount),more:list.has_more}
}
async function preflight(req){
  if(req.method!=='GET'||process.env.CONTEXT!=='production'||Date.now()>Date.parse('2026-12-27T18:05:00Z')||
    createHash('sha256').update(req.headers.get('x-wccm-preflight')||'').digest('hex')!=='0b04688ae928361563708ff57a2fdf22c85beef6139d1953fd63d9207f391906')
    return new Response(null,{status:404})
  result??=catalog(process.env)
  return Response.json(await result,{headers:{'Cache-Control':'private, no-store'}})
}
