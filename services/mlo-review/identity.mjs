// Fixed WCCM tenant only. No arbitrary forwarding, browser bearer tokens or refresh storage.
const site='https://westcoastcapitalmortgage.com'
const service='https://westccmortgage.netlify.app/.netlify/identity'
const cookie='__Host-wccm_staff='
export async function identity(req,send=fetch){
 const h=req.headers, action=h.get('x-wccm-identity')
 const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'}
 const reply=(status,reason)=>Response.json({ok:status===200,reason},{status,headers})
 if(req.url!==site+'/staff/mlo/review'||req.method!=='POST'||h.get('origin')!==site||
    h.get('sec-fetch-site')!=='same-origin'||h.get('content-type')!=='application/json'||
    h.has('authorization')||h.has('x-wccm-review'))return reply(403)
 const session=(value,seconds)=>{headers['Set-Cookie']=cookie+value+'; Path=/; Secure; SameSite=Strict; HttpOnly; Max-Age='+seconds}
 const call=(path,body,bearer)=>send(service+path,{
   method:path==='/user'?'PUT':'POST',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(6500),
   headers:{'Content-Type':path==='/token'?'application/x-www-form-urlencoded':'application/json',
      ...(bearer?{Authorization:'Bearer '+bearer}:{})},
   body:typeof body==='string'?body:JSON.stringify(body)
 })
 const failure=async r=>{
   const status=r.status
   if(status===429)return reply(429)
   if(![400,401,403,404,422].includes(status))return reply(503)
   const details=await r.json().catch(()=>null)
   if(!details)return reply(503)
   const password=/password/i.test(details.msg||details.error_description||'')
   return reply(status,password?'password':action==='invite'||action==='recovery'?'invalid token':'denied')
 }
 try{
   const raw=await req.text()
   if(raw.length>2048)return reply(413)
   const data=JSON.parse(raw)
   if(!data||typeof data!=='object'||Array.isArray(data))return reply(400)
   const {email,token,password}=data
   if(action==='logout'){
     session('',0)
     const old=(h.get('cookie')||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(cookie))?.slice(cookie.length)
     if(old&&/^[\w-]+\.[\w-]+\.[\w-]+$/.test(old))await call('/logout',{},old).catch(()=>{})
     return reply(200)
   }
   if(action==='request'||action==='login'){
     if(typeof email!=='string'||email.length>254||!/^[^\s@]+@[^\s@]+$/.test(email))return reply(400)
     if(action==='request'){
       const r=await call('/recover',{email})
       return r.ok||[400,404,422].includes(r.status)?reply(200):failure(r)
     }
   }else if(!['invite','recovery'].includes(action)||typeof token!=='string'||!/^[\w.-]{1,512}$/.test(token))return reply(400)
   if(typeof password!=='string'||password.length<12||password.length>512)return reply(422,'password')
   const r=action==='login'?await call('/token',new URLSearchParams({grant_type:'password',username:email,password}).toString()):
     await call('/verify',action==='invite'?{type:'signup',token,password}:{type:'recovery',token})
   if(!r.ok)return failure(r)
   const jwt=(await r.json()).access_token
   if(typeof jwt!=='string'||!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(jwt))return reply(503)
   if(action==='login')session(jwt,1800)
   else{
     try{
       if(action==='recovery'){
         const updated=await call('/user',{password},jwt)
         if(!updated.ok)return failure(updated)
       }
     }finally{await call('/logout',{},jwt).catch(()=>{})}
   }
   return reply(200)
 }catch{return reply(503)}
}
