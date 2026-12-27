import {review} from '../../services/mlo-review/handler.mjs'
import {page} from '../../services/mlo-review/page.mjs'
import {randomBytes} from 'node:crypto'
const origin='https://westcoastcapitalmortgage.com'
const db='https://diqukqhbmqcheffhensp.supabase.co'
export async function staff(req,env,send=fetch){
 const url=new URL(req.url)
 const headers={'Cache-Control':'private, no-store','X-Frame-Options':'DENY','Referrer-Policy':'same-origin','X-Robots-Tag':'noindex, nofollow','X-Content-Type-Options':'nosniff'}
 const deny=status=>new Response(null,{status,headers})
 if(url.origin!==origin||env.CONTEXT!=='production'||env.WCCM_MERCHANT!=='WCCM')return deny(404)
 if(url.search&&!(req.method==='GET'&&url.pathname==='/staff/mlo'&&url.searchParams.size===1&&/^[a-zA-Z0-9_-]{16,180}$/.test(url.searchParams.get('code')||''))){
  if(req.method!=='GET'||!['/staff/mlo','/staff/mlo/'].includes(url.pathname))return deny(404)
  return new Response(null,{status:303,headers:{...headers,Location:origin+'/staff/mlo'}})
 }
 if(env.WCCM_AUTH_ORIGIN!==db||env.WCCM_SUPABASE_URL?.replace(/\/$/,'')!==db||!env.WCCM_SUPABASE_SERVICE_ROLE_KEY)return deny(503)
 if(req.method==='GET'&&['/staff/mlo','/staff/mlo/'].includes(url.pathname)){
  const nonce=randomBytes(20).toString('base64')
  headers['Content-Type']='text/html; charset=utf-8'
  headers['Content-Security-Policy']="default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'; connect-src 'self' "+db+"; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
  return new Response(page.replace('<script>','<script nonce="'+nonce+'">').replace('<style>','<style nonce="'+nonce+'">'),{headers})
 }
 if(url.pathname!=='/staff/mlo/review'||req.method!=='POST')return deny(404)
 if(Number(req.headers.get('content-length'))>2048)return deny(413)
 return review(req,{...env,WCCM_SUPABASE_URL:db,WCCM_REVIEW_ENABLED:'staff-only'},send)
}
export default req=>staff(req,process.env)
export const config={rateLimit:{windowLimit:40,windowSize:60,aggregateBy:['ip','domain']}}
