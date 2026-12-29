import postgres from '../../../tools/wccm-db-check/node_modules/postgres/src/index.js'
import {createHash} from 'node:crypto'
async function connection(task){
 const password=Netlify.env.get('WCCM_PAYPAL_DB_PASSWORD')
 need(password)
 const ca=await (await fetch('https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt',{redirect:'error',signal:AbortSignal.timeout(4000)})).text()
 if(createHash('sha256').update(ca).digest('hex')!=='700723581420dd1ac98fd7e9ac529f0ef210eadcaf87fc868a3ad7d114c2f3b7')throw Error()
 const host='aws-1-us-west-1.pooler.supabase.com'
 const sql=postgres({host,port:6543,database:'postgres',user:'wccm_paypal_runtime.diqukqhbmqcheffhensp',password,
   max:1,prepare:false,connect_timeout:6,fetch_types:false,onnotice:()=>{},debug:false,
   ssl:{ca,servername:host,rejectUnauthorized:true}})
 try{return await task(sql)}finally{await sql.end({timeout:1})}
}
import {identity} from '../server.mjs'
import {need,terms,origin,quote,checkout,cancel,reconcile} from './core.mjs'
// Two deliberately independent switches. Never enable billing by inheriting a legacy flag.
export const released=false
export const ledgerReady=true
const env=k=>Netlify.env.get('WCCM_'+k)
function guard(context){
 need(context?.site?.id==='7719aeab-0c85-4f7c-96a9-d4850227b1e7'&&context.deploy?.published===true&&context.deploy.context==='production'&&env('MERCHANT')==='WCCM')
}
async function client(){
 const base='https://api-m.paypal.com/v1/'
 const id=env('PAYPAL_LIVE_CLIENT_ID'),secret=env('PAYPAL_LIVE_CLIENT_SECRET')
 need(id&&secret)
 const opts={redirect:'error',cache:'no-store',signal:AbortSignal.timeout(8000)}
 const res=await fetch(base+'oauth2/token',{...opts,method:'POST',headers:{authorization:'Basic '+Buffer.from(id+':'+secret).toString('base64'),'content-type':'application/x-www-form-urlencoded'},body:'grant_type=client_credentials'})
 need(res.status===200)
 const auth=await res.json()
 need(auth.app_id&&auth.token_type==='Bearer'&&auth.access_token)
 return async(path,data,key)=>{
  need(/^(billing\/(plans|subscriptions)|payments\/sale)\//.test(path)||path==='billing/subscriptions')
  if(data)need(key&&(path.endsWith('/cancel')||released&&path==='billing/subscriptions'))
  const r=await fetch(base+path,{...opts,method:data?'POST':'GET',headers:{authorization:'Bearer '+auth.access_token,...(data?{'Content-Type':'application/json','PayPal-Request-Id':key,Prefer:'return=representation'}:{})},body:data?JSON.stringify(data):undefined})
  need(r.status===(data?path.endsWith('/cancel')?204:201:200))
  return r.status===204?true:r.json()
 }
}
export async function consume(event,context){
 if(!ledgerReady)return
 guard(context)
 const api=await client()
 const result=await reconcile(event,api,(...args)=>connection(async sql=>{
  const [x]=await sql.unsafe('select wccm_paypal.settle($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) as result',args)
  return x.result
 }))
 need(['duplicate','recorded'].includes(result))
}
export async function portal(req,context){
 const reply=(status,body={error:'unavailable'})=>Response.json(body,{status,headers:{'cache-control':'private, no-store','referrer-policy':'no-referrer'}})
 if(!ledgerReady)return reply(503)
 try{
  guard(context)
  const u=new URL(req.url),action=u.pathname.split('/').pop()
  if(!released&&action==='subscribe')return reply(503)
  if(u.href===origin+'/billing/paypal/config'&&req.method==='GET'){
   if(!released)return reply(200,{accepting:false})
   const publicKey=env('AUTH_PUBLIC_KEY')
   if(!/^sb_publishable_[\w-]+$/.test(publicKey))return reply(503)
   return reply(200,{publicKey,accepting:released})
  }
  need(u.origin===origin&&!u.search&&req.method==='POST'&&req.headers.get('origin')===origin&&req.headers.get('content-type')==='application/json')
  const auth=req.headers.get('authorization')
  if(!/^Bearer [A-Za-z0-9._-]{20,4096}$/.test(auth))return reply(401)
  const sub=await identity({AUTH_ORIGIN:'https://diqukqhbmqcheffhensp.supabase.co',AUTH_PUBLIC_KEY:env('AUTH_PUBLIC_KEY')})(auth)
  if(!sub)return reply(403)
  const raw=await req.text()
  need(raw.length<2048)
  const b=JSON.parse(raw)
  need(Object.keys(b).sort().join(',')===({offer:'',subscribe:'confirm,ref,terms,wording',unsubscribe:'cancel,ref'})[action])
  return await connection(async sql=>{
   const one=async(stmt,args)=> (await sql.unsafe('select wccm_paypal.'+stmt+' as result',[sub,...args]))[0].result
   const db={accept:(...a)=>one('accept_offer($1,$2,$3,$4,true)',a),bind:(...a)=>one('bind_subscription($1,$2,$3,$4,$5)',a),cancel:r=>one('request_cancel($1,$2)',[r])}
   const o=await one('member_state($1)',[])
   need(o)
   if(action==='unsubscribe')return reply(200,await cancel(o,b,db,await client()))
   if(o.open)return reply(200,{ref:o.ref,active:await one('entitled($1)',[]),canCancel:!!o.subscription&&!o.cancelled})
   if(!released)return reply(503)
   const q=quote(o)
   need(q.wording===o.wording&&o.hook===env('PAYPAL_LIVE_WEBHOOK_ID'))
   if(action==='offer')return reply(200,{ref:o.ref,terms,wording:q.wording})
   return reply(200,await checkout(o,b,db,await client()))
  })
 }catch{return reply(409)}
}

// The front door and function origin are the same WCCM Netlify site. Preserve
// authentication on the origin. Never forward cookies, passwords, or redirects.
const worker='https://westccmortgage.netlify.app/.netlify/functions/mlo-billing'
const reject=status=>Response.json({error:'unavailable'},{status,headers:{'cache-control':'private, no-store'}})
export async function route(req,context,send=fetch){
 try{
  const u=new URL(req.url)
  const backend=u.origin+u.pathname===worker
  const op=backend?u.searchParams.get('op'):u.pathname.split('/').pop()
  if(!['config','offer','subscribe','unsubscribe'].includes(op))return reject(404)
  const canonical=origin+'/billing/paypal/'+op
  if(u.href!==(backend?worker+'?op='+op:canonical))return reject(404)
  if(req.method!==(op==='config'?'GET':'POST'))return reject(405)
  if(op==='subscribe'&&!released)return reject(503)
  const options={method:req.method,headers:{},redirect:'error',cache:'no-store'}
  if(op!=='config'){
   if(req.headers.get('origin')!==origin||req.headers.get('content-type')!=='application/json')return reject(403)
   const auth=req.headers.get('authorization')
   if(!/^Bearer [A-Za-z0-9._-]{20,4096}$/.test(auth))return reject(401)
   const reader=req.body?.getReader()
   if(!reader)return reject(400)
   let n=0,parts=[]
   for(;;){
    const {value,done}=await reader.read()
    if(done)break
    if((n+=value.length)>2048){await reader.cancel();return reject(413)}
    parts.push(value)
   }
   const body=JSON.parse(Buffer.concat(parts).toString('utf8'))
   if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).sort().join(',')!==({offer:'',subscribe:'confirm,ref,terms,wording',unsubscribe:'cancel,ref'})[op])return reject(400)
   options.body=JSON.stringify(body)
   options.headers={'content-type':'application/json',origin,authorization:auth}
  }
  if(backend){
   guard(context)
   const response=await portal(new Request(canonical,options),context)
   response.headers.set('X-WCCM-Member','v1')
   return response
  }
  const res=await send(worker+'?op='+op,{...options,signal:AbortSignal.timeout(20000)})
  if(res.headers.get('X-WCCM-Member')!=='v1'||![200,401,403,409,503].includes(res.status))return reject(503)
  return Response.json(await res.json(),{status:res.status,headers:{'cache-control':'private, no-store','referrer-policy':'no-referrer'}})
 }catch{return reject(503)}
}
