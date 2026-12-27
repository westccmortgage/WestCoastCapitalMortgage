const origin='https://westcoastcapitalmortgage.com'
const reply=(status,data={})=>Response.json(data,{status,headers:{
 'cache-control':'private, no-store','x-content-type-options':'nosniff',
 'cross-origin-resource-policy':'same-origin','referrer-policy':'no-referrer'
}})
// Independently guarded staff API.
export async function review(req,env,transport=fetch){
 const host=env.WCCM_SUPABASE_URL
 if(env.WCCM_REVIEW_ENABLED!=='staff-only' ||
   !host || !env.WCCM_SUPABASE_SERVICE_ROLE_KEY) return reply(503)
 const h=req.headers
 if(req.url!==origin+'/staff/mlo/review'||req.method!=='POST'||h.get('origin')!==origin||
   h.get('sec-fetch-site')!=='same-origin'||h.get('content-type')!=='application/json'||
   h.get('x-wccm-review')!=='1') return reply(403)
 const cookies=(h.get('cookie')||'').split(';').map(c=>c.trim()).filter(c=>c.startsWith('__Host-wccm_staff='))
 if(cookies.length!==1||h.has('authorization'))return reply(401)
 const token=cookies[0].slice('__Host-wccm_staff='.length)
 if(!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token))return reply(401)
 try{
  const me=await transport('https://westccmortgage.netlify.app/.netlify/identity/user',{headers:{Authorization:'Bearer '+token},redirect:'error',cache:'no-store',signal:AbortSignal.timeout(6000)})
  if(!me.ok)return reply(403)
  const user=await me.json()
  if(!user.id||!user.email||!user.confirmed_at||!user.invited_at)return reply(403)
  const raw=await req.text()
  if(raw.length>1500)return reply(413)
  const input=JSON.parse(raw)
  if(!['check','list','decide'].includes(input?.op))return reply(400)
  const key=env.WCCM_SUPABASE_SERVICE_ROLE_KEY
  const res=await transport(host+'/rest/v1/rpc/wccm_identity_review',{
    method:'POST',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(6000),
    headers:{apikey:key,...(key.startsWith('sb_secret_')?{}:{Authorization:'Bearer '+key}),'Content-Type':'application/json'},
    body:JSON.stringify({p_identity:user.id,p_address:user.email,p_input:input})
  })
  const data=await res.json()
  if(!res.ok)return reply(['40001','23505'].includes(data.code)?409:403)
  return Array.isArray(data)?reply(200,data):reply(503)
 }catch{return reply(503)}
}
