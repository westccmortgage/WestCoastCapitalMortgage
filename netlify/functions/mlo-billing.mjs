import {route} from '../../services/mlo-billing/paypal/server.mjs'
// Temporary pre-launch lock. Keep servicing verified webhooks and cancellations.
// Do not let old environment flags override the hold or quote legacy plans.
import { createNetlifyBillingHandler } from '../../services/mlo-billing/netlify-function.mjs'
import { boundCatalog, pinWccmCatalog } from '../../services/mlo-billing/catalog.mjs'
import paypalEvent from './wccm-paypal-event.mjs'
let handler
export default async function locked(req,context) {
  const path = new URL(req.url).pathname
  if(req.method==='GET'&&req.url==='https://westccmortgage.netlify.app/.netlify/functions/mlo-billing'&&req.headers.get('X-WCCM-Verify')==='member-state'){
    const {verify}=await import('../../services/mlo-billing/paypal/readiness.mjs')
    return new Response(null,{status:204,headers:{'Cache-Control':'no-store','X-WCCM-Readiness':await verify(context)}})
  }
  if (path==='/billing/paypal/webhook') return paypalEvent(req,context)
  if (path.startsWith('/billing/paypal/')||path==='/.netlify/functions/mlo-billing') return route(req,context)
  if (['/billing/checkout','/billing/consent','/billing/state-change','/billing/me'].includes(path)) {
    return Response.json({error:'enrollment_paused'}, {status:503, headers:{'Cache-Control':'no-store'}})
  }
  const catalog=pinWccmCatalog(process.env)
  if(!catalog) return Response.json({error:'unavailable'},{status:503})
  handler ??= createNetlifyBillingHandler({...catalog,WCCM_CHECKOUT:'disabled'})
  const response=await handler(req)
  if(path==='/billing/portal' || path==='/billing/portal/') {
    response.headers.set('X-WCCM-Enrollment','paused')
    if(boundCatalog(catalog)) response.headers.set('X-WCCM-Offer','2026-12-27')
  }
  return response
}
