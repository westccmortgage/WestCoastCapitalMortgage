// Draft wrapper. No live sales until published legal terms, written processor
// clearance, a reviewed database migration and a separate release of this lock.
import {createNetlifyBillingHandler} from '../../services/mlo-billing/netlify-function.mjs'
import {pinWccmCatalog} from '../../services/mlo-billing/catalog.mjs'
let handler
export default async function locked(req) {
  const path=new URL(req.url).pathname
  if (['/billing/checkout','/billing/consent','/billing/state-change'].includes(path))
    return Response.json({error:'enrollment_paused'}, {status:503,headers:{'Cache-Control':'no-store'}})
  const catalog=pinWccmCatalog(process.env)
  if (!catalog)
    return Response.json({error:'catalog_unavailable'}, {status:503,headers:{'Cache-Control':'no-store'}})
  handler ??= createNetlifyBillingHandler({...catalog,WCCM_CHECKOUT:'disabled'})
  return handler(req)
}
