import {identity} from '../mlo-billing/server.mjs'
const origin='https://westcoastcapitalmortgage.com'
const reply=(status,data={})=>Response.json(data,{status,headers:{
 'cache-control':'private, no-store','x-content-type-options':'nosniff',
 'cross-origin-resource-policy':'same-origin','referrer-policy':'no-referrer'
}})
// No public route. Enable independently of payment configuration after staff acceptance.
export async function review(req,env,transport=fetch){
 const host=env.WCCM_AUTH_ORIGIN
 if(env.WCCM_REVIEW_ENABLED!=='staff-only' || host!==env.WCCM_SUPABASE_URL ||
   !host || !env.WCCM_SUPABASE_SERVICE_ROLE_KEY) return reply(503)
 const h=req.headers
 if(req.url!==origin+'/staff/mlo/review'||req.method!=='POST'||h.get('origin')!==origin||
   h.get('sec-fetch-site')!=='same-origin'||h.get('content-type')!=='application/json'||
   h.get('x-wccm-review')!=='1') return reply(403)
 const token=h.get('authorization')
 if(!/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(token))return reply(401)
 try{
  const user=await identity({AUTH_ORIGIN:host,AUTH_PUBLIC_KEY:env.WCCM_AUTH_PUBLIC_KEY},transport)(token)
  if(!user)return reply(403)
  const jwt=JSON.parse(Buffer.from(token.split('.')[1],'base64url'))
  if(jwt.sub!==user||jwt.aal!=='aal2'||jwt.iss!==host+'/auth/v1'||!jwt.session_id||
     !Number.isInteger(jwt.exp)||jwt.exp<=Date.now()/1000)return reply(403)
  const raw=await req.text()
  if(raw.length>1500)return reply(413)
  const input=JSON.parse(raw)
  if(!['list','decide'].includes(input?.op))return reply(400)
  const key=env.WCCM_SUPABASE_SERVICE_ROLE_KEY
  const res=await transport(host+'/rest/v1/rpc/wccm_staff_review',{
    method:'POST',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(6000),
    headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json'},
    body:JSON.stringify({p_user:user,p_session:jwt.session_id,p_input:input})
  })
  const data=await res.json()
  if(!res.ok)return reply(['40001','23505'].includes(data.code)?409:403)
  return Array.isArray(data)?reply(200,data):reply(503)
 }catch{return reply(503)}
}
