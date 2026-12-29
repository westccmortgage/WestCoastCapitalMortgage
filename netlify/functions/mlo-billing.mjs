import {verify} from '../../services/mlo-billing/paypal/readiness.mjs'
import {portal} from '../../services/mlo-billing/paypal/server.mjs'
// Temporary pre-launch lock. Keep servicing verified webhooks and cancellations.
// Do not let old environment flags override the hold or quote legacy plans.
import { createNetlifyBillingHandler } from '../../services/mlo-billing/netlify-function.mjs'
import { boundCatalog, pinWccmCatalog, inspectCatalog } from '../../services/mlo-billing/catalog.mjs'
import paypalEvent from './wccm-paypal-event.mjs'
let handler, smoke
export default async function locked(req,context) {
  const url=new URL(req.url)
  const path=url.pathname
  // The verified WCCM origin is the only runtime for this fixed readback.
  if(url.href==='https://westccmortgage.netlify.app/.netlify/functions/mlo-billing'&&req.method==='GET'&&req.headers.get('X-WCCM-Verify')==='member-state'){
    return new Response(null,{status:204,headers:{'Cache-Control':'no-store','X-WCCM-Readiness':await verify(context)}})
  }
  if (path==='/billing/paypal/webhook') return paypalEvent(req,context)
  if (path.startsWith('/billing/paypal/')) return portal(req,context)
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
    if(req.method==='GET'&&req.headers.get('X-WCCM-Verify')==='member-state'&&['https://westcoastcapitalmortgage.com','https://westccmortgage.netlify.app'].includes(new URL(req.url).origin)){
      let status=await verify(context)
      if(status==='guarded'&&Date.now()<Date.parse('2026-12-29T15:54Z')){
        try{
          smoke??=fetch('https://westccmortgage.netlify.app/.netlify/functions/mlo-billing',{redirect:'error',headers:{'X-WCCM-Verify':'member-state'},signal:AbortSignal.timeout(16000)}).then(r=>r.status===204?r.headers.get('X-WCCM-Readiness'):'blocked')
          const result=await smoke
          if(['verified-held','verified-no-login','verified-recheck','guarded','restricted','ledger','unverified','blocked'].includes(result))status='origin-'+result
        }catch{status='blocked'}
      }
      response.headers.set('X-WCCM-Readiness',status||'paused')
    }
    // Deployment smoke test. Fixed read-only calls, once per warm worker during cutover.
    if(req.headers.get('X-WCCM-Verify')==='catalog' && Date.now()<Date.parse('2026-12-27T18:15:00Z')) {
      smoke ??= inspectCatalog(catalog).catch(()=>null)
      const result=await smoke
      if(result?.verified) response.headers.set('X-WCCM-Catalog','verified-six')
      if(result?.deliveryConfig) response.headers.set('X-WCCM-Endpoint',result.deliveryConfig)
    }
  }
  return response
}
