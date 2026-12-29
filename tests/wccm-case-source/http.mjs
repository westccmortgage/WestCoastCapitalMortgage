import pg from 'pg'
import {intake} from './intake.mjs'
import {spawn} from 'node:child_process'
import {randomBytes,createHmac} from 'node:crypto'
import assert from 'node:assert/strict'
import fs from 'node:fs'
const read=f=>fs.readFileSync(f,'utf8')
const cases=JSON.parse(read('cases.json'))
const c=new pg.Client({host:'127.0.0.1',port:54581,user:'qa',database:'postgres',password:process.env.PGPASSWORD})
assert.equal(process.env.WCCM_DISPOSABLE,'yes')
await c.connect()
assert.equal((await c.query("select to_regclass('public.wccm_mlo_applications') as t")).rows[0].t,null)
const key=randomBytes(40).toString('hex'), pass=randomBytes(24).toString('hex')
const enc=v=>Buffer.from(JSON.stringify(v)).toString('base64url')
function token(role){
 const payload=enc({alg:'HS256',typ:'JWT'})+'.'+enc({role,exp:Math.floor(Date.now()/1000)+180})
 return payload+'.'+createHmac('sha256',key).update(payload).digest('base64url')
}
const host='http://127.0.0.1:54582',rpc='/rpc/wccm_submit_mlo_application'
const call=(path,role,body)=>fetch(host+path,{redirect:'error',signal:AbortSignal.timeout(5000),method:body?'POST':'GET',headers:{'content-type':'application/json',...(role?{authorization:'Bearer '+token(role)}:{})},body:body?JSON.stringify(body):undefined})
const svc='service_role'
const wait=ms=>new Promise(r=>setTimeout(r,ms))
let child
try{
 await c.query('create role service_role;create role anon;create role authenticated;')
 await c.query("create role local_gateway login noinherit password '"+pass+"'; grant anon,authenticated,service_role to local_gateway;")
 await c.query(read('base.sql'))
 child=spawn(process.env.POSTGREST,[],{stdio:'ignore',env:{PGRST_DB_URI:'postgresql://local_gateway:'+pass+'@127.0.0.1:54581/postgres',PGRST_DB_ANON_ROLE:'anon',PGRST_DB_SCHEMAS:'public',PGRST_SERVER_HOST:'127.0.0.1',PGRST_SERVER_PORT:'54582',PGRST_JWT_SECRET:key,PGRST_LOG_LEVEL:'crit'}})
 const args={p_number:'999999901',p_name:'QA ONLY',p_states:['TX'],p_email:'qa@example.invalid'}
 const tagged={...args,p_source:'first100_email_fix'}
 for(let n=0;n<60;n++){if(await call('/',svc).then(r=>r.ok).catch(()=>false))break;await wait(100)}
 assert.equal((await call(rpc+'_tagged',svc,tagged)).status,404)
 assert.equal((await call(rpc,svc,args)).status,200)
 await c.query(read('source.sql'))
 await c.query(read('rollback.sql'))
 assert.equal((await c.query("select to_regclass('public.wccm_mlo_case_source') t")).rows[0].t,null)
 await c.query(read('source.sql'))
 let res
 for(let i=0;i<40;i++){res=await call(rpc+'_tagged',svc,tagged);if(res.status===200)break;await wait(100)}
 assert.equal(res.status,200);assert.equal(await res.json(),true)
 console.log('PASS pre-migration legacy 200, tagged 404 -> 200 via schema reload')
 for(let role of [null,'authenticated',svc]){
  let codes=[]
  for(const t of ['/wccm_mlo_applications','/wccm_mlo_case_source']) {
   let code=(await call(t,role)).status;codes.push(code);assert.ok([401,403].includes(code))
  }
  for(const [p,b] of [[rpc,args],[rpc+'_tagged',tagged]]){
   let code=(await call(p,role,b)).status;codes.push(code);assert.equal(code,role===svc?200:role?403:401)
  }
  console.log(role||'anon',codes)
 }
 const env={WCCM_MERCHANT:'WCCM',CONTEXT:'production',WCCM_SUPABASE_SERVICE_ROLE_KEY:'stub',WCCM_SUPABASE_URL:'https://diqukqhbmqcheffhensp.supabase.co'}
 const origin='https://westcoastcapitalmortgage.com'
 async function run(i,n,change={}){
  const [body,source]=cases[i]
  const r=await intake(new Request(origin+'/local',{method:'POST',headers:{origin,'Content-Type':'application/json',...(source?{'X-WCCM-Campaign':source}:{})},body:JSON.stringify({...body,nmls:String(n),...change})}),env,(url,init)=>call(new URL(url).pathname.replace('/rest/v1',''),svc,JSON.parse(init.body)))
  assert.equal(r.status,202);assert.deepEqual(await r.json(),{received:true})
 }
 async function rows(id){return (await c.query('select campaign_source from public.wccm_mlo_applications a left join public.wccm_mlo_case_source s on a.id=s.application_id where nmls_id=$1 order by campaign_source',[String(id)])).rows.map(x=>x.campaign_source)}
 assert.deepEqual(await rows(args.p_number),[null])
 for(let i=0;i<5;i++){
  const id=910+i;await run(i,id);await run((i+1)%5,id)
  assert.deepEqual(await rows(id),[cases[i][1]])
  await run(0,id,{name:'QA changed'});assert.deepEqual(await rows(id),[cases[i][1],null])
 }
 console.log('PASS browser consent / no consent / absent / invalid / original wins / changed payload')
 for(const [i,j] of [[0,1],[1,0],[0,2],[2,1]]){
  const id=950+i*5+j
  await c.query('begin');await c.query('select pg_advisory_xact_lock(48217,$1)',[id])
  const count=async()=>Number((await c.query("select count(distinct pid) n from pg_locks where locktype='advisory' and not granted and classid=48217 and objid=$1",[id])).rows[0].n)
  const pending=[]
  for(const k of [i,j]){
   pending.push(run(k,id))
   for(let n=0;n<80&&await count()<pending.length;n++)await wait(15)
   assert.equal(await count(),pending.length)
  }
  await c.query('rollback');await Promise.all(pending)
  assert.deepEqual(await rows(id),[cases[i][1]])
 }
 console.log('PASS 4 collision pairs, 2 observed blocked DB sessions per pair')
 const bad={...tagged,p_number:'999999999',p_source:'unlisted'}
 assert.equal((await call(rpc+'_tagged',svc,bad)).status,400)
 assert.deepEqual(await rows(bad.p_number),[])
 await run(0,bad.p_number);assert.deepEqual(await rows(bad.p_number),[cases[0][1]])
 console.log('PASS invalid source rollback and successful retry')
 const acl=await c.query("select has_function_privilege('anon',oid,'execute') a,has_function_privilege('authenticated',oid,'execute') b,has_function_privilege('service_role',oid,'execute') s from pg_proc where pronamespace='public'::regnamespace and proname in ('wccm_submit_mlo_application','wccm_submit_mlo_application_tagged')")
 assert.equal(acl.rows.length,2)
 assert.ok(acl.rows.every(x=>!x.a&&!x.b&&x.s))
 const snapshot=await rows(910)
 assert.deepEqual(snapshot,['first100_email_fix',null])
 await c.query(read('rollback.sql'))
 assert.deepEqual(await rows(910),snapshot)
 assert.equal((await c.query("select to_regprocedure('public.wccm_submit_mlo_application_tagged(text,text,text,text[],text)') t")).rows[0].t,null)
 assert.equal((await call(rpc,svc,{...args,p_number:'999999992'})).status,200)
 assert.deepEqual(await rows(999999992),[null])
 console.log('PASS empty and populated rollback, legacy RPC and history retained')
}finally{child?.kill();await c.end()}
