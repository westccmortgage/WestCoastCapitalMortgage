// Temporary pre-launch lock. Keep servicing verified webhooks and cancellations.
// Do not let old environment flags override the hold or quote legacy plans.
import { createNetlifyBillingHandler } from '../../services/mlo-billing/netlify-function.mjs'
import { boundCatalog } from '../../services/mlo-billing/catalog.mjs'
let handler
export default async function locked(req) {
  const path = new URL(req.url).pathname
  if (['/billing/checkout','/billing/consent','/billing/state-change','/billing/me'].includes(path)) {
    return Response.json({error:'enrollment_paused'}, {status:503, headers:{'Cache-Control':'no-store'}})
  }
  handler ??= createNetlifyBillingHandler({...process.env,WCCM_CHECKOUT:'disabled'})
  const response=await handler(req)
  if(path==='/billing/portal' || path==='/billing/portal/') {
    response.headers.set('X-WCCM-Enrollment','paused')
    if(boundCatalog(process.env) && process.env.WCCM_CHECKOUT==='disabled' &&
       process.env.WCCM_STRIPE_APPROVED==='no') response.headers.set('X-WCCM-Offer','2026-12-27')
  }
  return response
}
