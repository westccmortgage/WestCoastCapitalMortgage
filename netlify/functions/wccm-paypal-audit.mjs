import postgres from '../../tools/wccm-db-check/node_modules/postgres/src/index.js'
import {createHash} from 'node:crypto'
async function auditDB(report){
 const password=Netlify.env.get('WCCM_PAYPAL_DB_PASSWORD')
 if(!password)return
 const ca=await (await fetch('https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt',{redirect:'error',signal:AbortSignal.timeout(4000)})).text()
 if(createHash('sha256').update(ca).digest('hex')!=='700723581420dd1ac98fd7e9ac529f0ef210eadcaf87fc868a3ad7d114c2f3b7')return
 const host='aws-1-us-west-1.pooler.supabase.com'
 const sql=postgres({host,port:6543,database:'postgres',user:'wccm_paypal_runtime.diqukqhbmqcheffhensp',password,
   max:1,prepare:false,connect_timeout:6,fetch_types:false,onnotice:()=>{},debug:false,
   ssl:{ca,servername:host,rejectUnauthorized:true}})
 try{
  await sql.begin('read only',async tx=>{
   await tx.unsafe("set local statement_timeout='3000ms'")
   const [row]=await tx.unsafe(`
select current_user='wccm_paypal_runtime' as identity_ok,current_database()='postgres' as database_ok,
 has_schema_privilege(current_user,'wccm_paypal','usage') as usage_ok,
 (select array_agg(proname::text order by proname) from pg_proc where pronamespace='wccm_paypal'::regnamespace and has_function_privilege(current_user,oid,'execute')) =
 array['accept_offer','bind_subscription','entitled','member_state','request_cancel','settle'] as exact_api,
 not exists(select from pg_proc where pronamespace='public'::regnamespace and prosecdef and has_function_privilege(current_user,oid,'execute')) as no_legacy,
 not exists(select from pg_class where relnamespace in ('public'::regnamespace,'wccm_paypal'::regnamespace,'wccm_paypal_inbox'::regnamespace)
 and relkind in ('r','p','v','m') and has_table_privilege(current_user,oid,'select,insert,update,delete,truncate,references,trigger')) as no_tables,
 (select not (rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication or rolinherit) from pg_roles where rolname=current_user) as limited`)
   report.db=Object.keys(row).length===7&&Object.values(row).every(v=>v===true)
   if(report.db){
     const [test]=await tx.unsafe("select wccm_paypal.entitled('WCCM-SMOKE-NONMEMBER') is false and wccm_paypal.member_state('WCCM-SMOKE-NONMEMBER') is null as denied")
     report.denied=test.denied===true
   }
  })
 }finally{await sql.end({timeout:1})}
}
const product='PROD-16W22398270114812'
const plans=Object.freeze(["P-17C574096U625670JNMZROAA","P-60U34612SG122500WNMZROHY","P-65776338CR235013RNMZROKA","P-1KE006236G038424PNMZROLY","P-6DF192561W737283LNMZROOA","P-34M82587PD990483FNMZROQI"])
const amounts=Object.freeze([9900,14900,19900,19900,24900,29900])
const zero=v=>typeof v==='string'&&/^0(?:\.0{1,4})?$/.test(v)
function checkPlan(id,p){
 const index=plans.indexOf(id)
 const fail=()=>{throw new Error('catalog-mismatch')}
 if(index<0||p?.id!==id||p.product_id!==product||!['CREATED','INACTIVE','ACTIVE','DRAFT'].includes(p.status)||p.quantity_supported!==false||
    !Array.isArray(p.billing_cycles)||p.billing_cycles.length!==1)fail()
 const [c]=p.billing_cycles, pref=p.payment_preferences,price=c?.pricing_scheme?.fixed_price
 if(c?.sequence!==1||c.tenure_type!=='REGULAR'||c.frequency?.interval_unit!=='MONTH'||
    c.frequency.interval_count!==1||c.total_cycles!==0||price?.currency_code!=='USD'||
    typeof price.value!=='string'||!/^\d{1,3}(?:\.\d{1,2})?$/.test(price.value)||
    Number(price.value)*100!==amounts[index]||c.pricing_scheme.tiers!==undefined||
    c.pricing_scheme.pricing_model!==undefined||pref?.payment_failure_threshold!==1||
    pref.auto_bill_outstanding!==false||
    (pref.setup_fee!==undefined&&(!zero(pref.setup_fee?.value)||pref.setup_fee.currency_code!=='USD'))||
    (p.taxes!==undefined&&!zero(p.taxes?.percentage)))fail()
 return amounts[index]
}
// One scheduled catalog-only run. No HTTP invocation, customer or subscription operations.
export const config={schedule:'55 15 29 12 *'}
export default async function run(req,context){
 if(context?.site?.id!=='7719aeab-0c85-4f7c-96a9-d4850227b1e7'||context.site.name!=='westccmortgage'||context.deploy?.context!=='production'||context.deploy.published!==true||Date.now()<Date.parse('2026-12-29T15:55:00.000Z')||Date.now()>=Date.parse('2026-12-29T15:56:59.000Z'))return
 const report={oauth:0,app:false,plans:0,valid:0,active:0,webhooks:0,exact:0,stage:'env'}
 try{
  report.db=false
  try{await auditDB(report)}catch(e){report.dbError=['28P01','42501','ENETUNREACH','CONNECT_TIMEOUT','ECONNRESET','ENOTFOUND','ERR_TLS_CERT_ALTNAME_INVALID'].includes(e?.code)?e.code:'failed'}
  const id=Netlify.env.get('WCCM_PAYPAL_LIVE_CLIENT_ID'), secret=Netlify.env.get('WCCM_PAYPAL_LIVE_CLIENT_SECRET')
  if(!id||!secret)return
  const base='https://api-m.paypal.com/v1/'
  const options={redirect:'error',signal:AbortSignal.timeout(7000)}
  report.stage='oauth'
  const r=await fetch(base+'oauth2/token',{...options,method:'POST',headers:{authorization:'Basic '+Buffer.from(id+':'+secret).toString('base64'),'content-type':'application/x-www-form-urlencoded'},body:'grant_type=client_credentials'})
  report.oauth=r.status
  if(r.status!==200)return
  const data=await r.json()
  report.app=!!data.app_id
  if(!data.access_token||data.token_type!=='Bearer')return
  const get=async path=>{
   const response=await fetch(base+path,{...options,headers:{authorization:'Bearer '+data.access_token}})
   if(response.status!==200)throw Error()
   return response.json()
  }
  report.stage='catalog'
  const entries=await Promise.all(plans.map(p=>get('billing/plans/'+p)))
  for(const [i,p] of entries.entries()){
   if(p.id!==plans[i]||p.product_id!==product)return
   report.plans++
   if(p.status==='ACTIVE')report.active++
   try{checkPlan(plans[i],p);report.valid++}catch{}
  }
  report.stage='listeners'
  const {webhooks}=await get('notifications/webhooks')
  const events=Object.freeze(['PAYMENT.SALE.COMPLETED','PAYMENT.SALE.REFUNDED','PAYMENT.SALE.REVERSED',
 'BILLING.SUBSCRIPTION.CANCELLED','BILLING.SUBSCRIPTION.SUSPENDED','BILLING.SUBSCRIPTION.EXPIRED','BILLING.SUBSCRIPTION.PAYMENT.FAILED'])
  for(const h of webhooks)if(h.url==='https://westcoastcapitalmortgage.com/billing/paypal/webhook'){
   report.webhooks++
   report.bound=h.id===Netlify.env.get('WCCM_PAYPAL_LIVE_WEBHOOK_ID')
   report.config=Netlify.env.get('WCCM_MERCHANT')==='WCCM'&&!!Netlify.env.get('WCCM_SUPABASE_SERVICE_ROLE_KEY')&&Netlify.env.get('WCCM_SUPABASE_URL')?.replace(/\/$/,'')==='https://diqukqhbmqcheffhensp.supabase.co'
   if(report.bound&&/^[A-Z0-9]{17}$/.test(h.id)){
    const saved=await get('notifications/webhooks/'+h.id)
    report.readback=saved.id===h.id&&saved.url===h.url&&saved.event_types.length===7&&events.every(n=>saved.event_types.some(t=>t.name===n))
   }
   if(h.event_types.length===7&&events.every(name=>h.event_types.some(t=>t.name===name)))report.exact++
  }
  if(!report.db||!report.denied||!report.app||report.valid!==6||report.plans!==6||
    report.webhooks!==1||report.exact!==1||!report.bound||!report.config||!report.readback)return
  report.stage='activate'
  for(const id of plans){
    const path='billing/plans/'+id
    const before=await get(path)
    checkPlan(id,before)
    if(before.status==='ACTIVE')continue
    if(!['CREATED','INACTIVE','DRAFT'].includes(before.status)||Date.now()>=Date.parse('2026-12-29T15:56:59.000Z'))return
    const result=await fetch(base+path+'/activate',{method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
      headers:{authorization:'Bearer '+data.access_token,'Content-Type':'application/json','PayPal-Request-Id':'wccm-act-'+id}})
    report.status=result.status
    if(result.status!==204)return
    const after=await get(path)
    checkPlan(id,after)
    if(after.status!=='ACTIVE')return
    report.active++
  }
  report.stage='done'
 }catch{}finally{console.log(JSON.stringify(report))}
}
