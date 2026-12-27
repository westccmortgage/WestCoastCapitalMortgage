// Draft wrapper. No live sales until published legal terms, written processor
// clearance, a reviewed database migration and a separate release of this lock.
import {createNetlifyBillingHandler} from '../../services/mlo-billing/netlify-function.mjs'
import {boundCatalog,membershipProduct} from '../../services/mlo-billing/catalog.mjs'
let handler
export default async function locked(req) {
  const path=new URL(req.url).pathname
  if (['/billing/checkout','/billing/consent','/billing/state-change'].includes(path))
    return Response.json({error:'enrollment_paused'}, {status:503,headers:{'Cache-Control':'no-store'}})
  if (!boundCatalog(process.env) && path==='/billing/me')
    return Response.json({error:'catalog_unavailable'}, {status:503,headers:{'Cache-Control':'no-store'}})
  handler ??= createNetlifyBillingHandler({...process.env,WCCM_CHECKOUT:'disabled',WCCM_PRODUCT:membershipProduct})
  return handler(req)
}
