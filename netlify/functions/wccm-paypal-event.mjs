import {consume} from '../../services/mlo-billing/paypal/server.mjs'
// Receipt only. No checkout, activation, mail or payment operations.
const endpoint='https://westcoastcapitalmortgage.com/billing/paypal/webhook'
const verifier='https://westccmortgage.netlify.app/.netlify/functions/wccm-paypal-event'
const db='https://diqukqhbmqcheffhensp.supabase.co'
const host='https://api-m.paypal.com/v1/'
const events=Object.freeze(['PAYMENT.SALE.COMPLETED','PAYMENT.SALE.REFUNDED','PAYMENT.SALE.REVERSED',
 'BILLING.SUBSCRIPTION.CANCELLED','BILLING.SUBSCRIPTION.SUSPENDED','BILLING.SUBSCRIPTION.EXPIRED','BILLING.SUBSCRIPTION.PAYMENT.FAILED'])
const id=x=>typeof x==='string'&&/^[A-Z0-9-]{4,80}$/.test(x)
const respond=status=>new Response(null,{status,headers:{'cache-control':'no-store','x-robots-tag':'noindex','x-wccm-listener':'receipt-v5'}})
export async function receive(req,context,get,send){
 const relay=!context?.site?.id&&req.url===endpoint
 if(!relay){
 if(context?.site?.id!=='7719aeab-0c85-4f7c-96a9-d4850227b1e7')return respond(404)
 if(get('SITE_ID')!==context.site.id)return respond(503)
 if(context.deploy?.context!=='production')return respond(403)
 if(context.deploy.published!==true)return respond(503)
 if(req.url!==endpoint&&req.url!==verifier)return respond(421)
 }
 if(req.method!=='POST')return respond(405)
 if(!/^application\/json(?:;|$)/i.test(req.headers.get('content-type')||''))return respond(415)
 const packet={}
 for(const name of ['auth_algo','cert_url','transmission_id','transmission_sig','transmission_time']){
  const h=req.headers.get('paypal-'+name.replaceAll('_','-'))
  if(!h||h.length>2048||h.includes(','))return respond(401)
  packet[name]=h
 }
 if(packet.auth_algo!=='SHA256withRSA'||!Number.isFinite(Date.parse(packet.transmission_time))||
    !/^https:\/\/api(?:-m)?\.paypal\.com\/v1\/notifications\/certs\/[A-Za-z0-9-]+$/.test(packet.cert_url))return respond(401)
 let event,raw
 try{
  const reader=req.body.getReader(),parts=[]
  let size=0
  for(;;){
   const {done,value}=await reader.read()
   if(done)break
   size+=value.length
   if(size>131072){await reader.cancel();return respond(413)}
   parts.push(value)
  }
  raw=Buffer.concat(parts)
  event=JSON.parse(raw.toString('utf8'))
  if(!id(event?.id)||!events.includes(event.event_type)||!id(event.resource?.id))return respond(400)
 }catch{return respond(400)}
 try{
  if(relay){
   // WCCM front door has no Netlify context. Forward only signed envelope
   // to this same WCCM site's fixed TLS URL. No cookies or other headers.
   const headers={'content-type':'application/json'}
   for(const [k,v] of Object.entries(packet))headers['paypal-'+k.replaceAll('_','-')]=v
   const res=await send(verifier,{method:'POST',headers,body:raw,redirect:'error',signal:AbortSignal.timeout(17000)})
   return respond(res.headers.get('x-wccm-listener')==='receipt-v5'&&[204,400,401,413,415].includes(res.status)?res.status:503)
  }
  const hook=get('WCCM_PAYPAL_LIVE_WEBHOOK_ID'),client=get('WCCM_PAYPAL_LIVE_CLIENT_ID'),secret=get('WCCM_PAYPAL_LIVE_CLIENT_SECRET')
  const key=get('WCCM_SUPABASE_SERVICE_ROLE_KEY')
  if(!id(hook)||!client||!secret||!key||get('WCCM_MERCHANT')!=='WCCM'||get('WCCM_SUPABASE_URL')?.replace(/\/$/,'')!==db)return respond(503)
  const opts={method:'POST',redirect:'error',signal:AbortSignal.timeout(12000)}
  const oauth=await send(host+'oauth2/token',{...opts,headers:{authorization:'Basic '+Buffer.from(client+':'+secret).toString('base64'),'content-type':'application/x-www-form-urlencoded'},body:'grant_type=client_credentials'})
  if(oauth.status!==200)return respond(503)
  const auth=await oauth.json()
  if(auth.token_type!=='Bearer'||!auth.access_token||!auth.app_id)return respond(503)
  const headers={authorization:'Bearer '+auth.access_token,'content-type':'application/json'}
  const proof=await send(host+'notifications/verify-webhook-signature',{...opts,headers,body:JSON.stringify({...packet,webhook_event:event,webhook_id:hook})})
  if(proof.status!==200)return respond(503)
  if((await proof.json()).verification_status!=='SUCCESS')return respond(401)
  const route=await send(host+'notifications/webhooks/'+hook,{...opts,method:'GET',headers})
  if(route.status!==200)return respond(503)
  const h=await route.json()
  if(h.id!==hook||h.url!==endpoint||h.event_types.length!==7||!events.every(n=>h.event_types.some(t=>t.name===n)))return respond(503)
  const result=await send(db+'/rest/v1/rpc/wccm_pp_receive',{...opts,headers:{'content-type':'application/json',apikey:key,...(key.startsWith('sb_secret_')?{}:{authorization:'Bearer '+key})},
   body:JSON.stringify({p_event:event.id,p_kind:event.event_type,p_resource:event.resource.id,p_hook:hook})})
  if(result.status!==200||await result.json()!==true)return respond(503)
  await consume(event,context)
  return respond(204)
 }catch{return respond(503)}
}
export default (req,context)=>receive(req,context,k=>k==='SITE_ID'?process.env.SITE_ID:Netlify.env.get(k),fetch)

export const config={rateLimit:{windowLimit:90,windowSize:60,aggregateBy:['ip','domain']}}
