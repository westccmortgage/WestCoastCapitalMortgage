// Server-only application intake. No billing, identity lookup or mail.
const origin='https://westcoastcapitalmortgage.com'
const db='https://diqukqhbmqcheffhensp.supabase.co'
const sources=new Set(['first100_email_fix','mlo_flip_488614651','mlo_flip_488614989','mlo_flip_488615064','mlo_flip_488615155','mlo_flip_488615273','mlo_flip_488615340','mlo_flip_488615661','mlo_flip_488615840','mlo_flip_488615926','mlo_flip_488616021','mlo_flip_488616379'])
function reply(status) {
 return Response.json({received:status===202},{status,headers:{'Cache-Control':'private, no-store','X-Robots-Tag':'noindex'}})
}
export async function intake(req,env,send) {
 if (req.method!=='POST') return reply(405)
 if (req.headers.get('origin')!==origin || new URL(req.url).origin!==origin) return reply(403)
 if (req.headers.get('content-type')?.split(';')[0]!=='application/json') return reply(415)
 if (Number(req.headers.get('content-length'))>2048) return reply(413)
 let input
 try {
  const raw=await req.text()
  if(raw.length>2048)return reply(413)
  input=JSON.parse(raw)
 }catch{return reply(400)}
 if(!input || Object.keys(input).sort().join(',')!=='email,name,nmls,states')return reply(400)
 const {nmls,name,email,states}=input
 if(typeof nmls!=='string'||!/^[1-9][0-9]{0,8}$/.test(nmls)||nmls==='2817729'||
    typeof name!=='string'||name.trim().length<2||name.length>120||/[<>\x00-\x1f]/.test(name)||
    typeof email!=='string'||email.length>254||!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)||
    !Array.isArray(states)||states.length<1||states.length>3||!states.every(s=>['CA','FL','TX'].includes(s))||
    new Set(states).size!==states.length)return reply(400)
 const key=env.WCCM_SUPABASE_SERVICE_ROLE_KEY
 if(env.WCCM_MERCHANT!=='WCCM'||env.CONTEXT!=='production'||!key||env.WCCM_SUPABASE_URL?.replace(/\/$/,'')!==db)return reply(503)
 try {
  const source=req.headers.get('X-WCCM-Campaign')
  const tagged=sources.has(source)
  const response=await send(db+'/rest/v1/rpc/wccm_submit_mlo_application'+(tagged?'_tagged':''),{
   method:'POST',redirect:'error',signal:AbortSignal.timeout(7000),
   headers:{apikey:key,...(key.startsWith('sb_secret_')?{}:{Authorization:'Bearer '+key}),'Content-Type':'application/json'},
   body:JSON.stringify({p_number:nmls,p_name:name.trim(),p_email:email.trim().toLowerCase(),p_states:states.sort(),...(tagged?{p_source:source}:{})})
  })
  if(response.ok && await response.json()===true)return reply(202)
 }catch{}
 return reply(503)
}
export default req=>intake(req,process.env,fetch)
export const config={rateLimit:{windowLimit:8,windowSize:60,aggregateBy:['ip','domain']}}
