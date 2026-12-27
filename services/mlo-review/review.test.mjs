import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {PGlite} from '@electric-sql/pglite'
import {review} from './handler.mjs'
const uid='11111111-1111-4111-8111-111111111111',sid=crypto.randomUUID()
const read=p=>readFileSync(new URL(p,import.meta.url),'utf8')
test('closed by default; CSRF, Netlify Identity, confirmed invitation and actor binding',async()=>{
 const origin='https://westcoastcapitalmortgage.com',host='https://example.supabase.co'
 const env={WCCM_AUTH_ORIGIN:host,WCCM_SUPABASE_URL:host,WCCM_REVIEW_ENABLED:'staff-only',
  WCCM_AUTH_PUBLIC_KEY:'sb_publishable_fixture',WCCM_SUPABASE_SERVICE_ROLE_KEY:'fixture'}
 const token=aal=>'Bearer test.'+Buffer.from(JSON.stringify({sub:uid,aal,session_id:sid,iss:host+'/auth/v1',exp:Date.now()/1000+60|0})).toString('base64url')+'.test'
 const req=(extra={})=>new Request(origin+'/staff/mlo/review',{method:'POST',headers:{
  origin,'sec-fetch-site':'same-origin','x-wccm-review':'1','content-type':'application/json',cookie:'__Host-wccm_staff=fixture.test.mock',...extra},
  body:JSON.stringify({op:'list',p_user:'ignored'})})
 let rpc=0
 const mock=async(url,init)=>{
  if(url==='https://westccmortgage.netlify.app/.netlify/identity/user'){
   assert.equal(init.headers.Authorization,'Bearer fixture.test.mock')
   return Response.json({id:uid,confirmed_at:'ok',invited_at:'ok',email:'staff@example.test'})
  }
  assert.equal(url,host+'/rest/v1/rpc/wccm_identity_review')
  rpc++;assert.equal(JSON.parse(init.body).p_identity,uid);return Response.json([])
 }
 assert.equal((await review(req(),{},mock)).status,503)
 for(const h of [{origin:'https://elsewhere.invalid'},{'sec-fetch-site':'cross-site'},{'x-wccm-review':''}]){
  assert.equal((await review(req(h),env,mock)).status,403)
 }
 assert.equal((await review(req({authorization:token('aal2')}),env,mock)).status,401)
 assert.equal((await review(req({cookie:''}),env,mock)).status,401)
 assert.equal((await review(req(),env,async()=>new Response(null,{status:401}))).status,403)
 assert.equal(rpc,0)
 assert.equal((await review(req(),env,mock)).status,200);assert.equal(rpc,1)
})
test('isolated Postgres: tenant, MFA, RLS, checklist, confirmation, replay, audit and per-state closure',async()=>{
 const db=new PGlite()
 try{
 await db.exec(`create role anon;create role authenticated;create role service_role;create schema auth;
 create table auth.users(id uuid,email_confirmed_at timestamptz,deleted_at timestamptz,is_anonymous boolean,banned_until timestamptz);
 create table auth.sessions(id uuid,user_id uuid,factor_id int,aal text,oauth_client_id uuid,not_after timestamptz);
 create table auth.mfa_factors(id int,user_id uuid,status text);
 create table public.commercial_organization_members(user_id uuid,organization_id int,role text,status text);
 create table public.commercial_organizations(id int,slug text,nmls_company text,status text);
 insert into auth.users values('${uid}',now(),null,false,null);
 insert into auth.sessions values('${sid}','${uid}',1,'aal2',null,null);
 insert into auth.mfa_factors values(1,'${uid}','verified');
 insert into commercial_organization_members values('${uid}',1,'owner','active');
 insert into commercial_organizations values(1,'wccm','2817729','pilot');`)
 await db.exec(read('../mlo-billing/supabase/migrations/20261227_wccm_intake.sql'))
 await db.exec(read('review.sql'))
 await db.exec(read('identity.sql'))
 const check=async(id=sid,email='staff@example.test')=>db.query("select wccm_identity_review($1,$2,'{\"op\":\"check\"}') as ok",[id,email])
 await assert.rejects(check())
 await db.query("insert into wccm_staff_identity(identity_id,owner_id,verified_address) values ($1,$2,'staff@example.test')",[sid,uid])
 await assert.rejects(check(uid))
 await assert.rejects(check(sid,'other@example.test'))
 assert.deepEqual((await check()).rows[0].ok,[])
 await db.exec("update wccm_staff_identity set active=false")
 await assert.rejects(check())
 await db.exec("update wccm_staff_identity set active=true")
 await db.exec("select wccm_submit_mlo_application('123','Example','sample@example.com',array['CA','TX']);select wccm_submit_mlo_application('124','QA','qa@example.invalid',array['FL'])")
 const run=async(input={op:'list'})=>(await db.query('select wccm_staff_review($1,$2,$3) as result',[uid,sid,JSON.stringify(input)])).rows[0].result
 for(const role of ['anon','authenticated']){
  await db.exec('set role '+role);await assert.rejects(check(),/permission denied/);await assert.rejects(run(),/permission denied/);await assert.rejects(db.query('select * from wccm_review_log'),/permission denied/);await db.exec('reset role')
 }
 for(const [table,col,bad,good] of [['commercial_organizations','slug','sandbox','wccm'],['commercial_organization_members','role','loan_officer','admin'],['commercial_organization_members','status','removed','active'],['auth.sessions','aal','aal1','aal2'],['auth.mfa_factors','status','unverified','verified']]){
  await db.exec("update "+table+" set "+col+"='"+bad+"'");await assert.rejects(run(),e=>e.code==='42501');await db.exec("update "+table+" set "+col+"='"+good+"'")
 }
 await db.exec('set role service_role')
 await assert.rejects(check());
 const rows=await run();assert.equal(rows.length,1)
 const d={op:'decide',id:rows[0].id,state:'CA',nonce:crypto.randomUUID(),confirmed:true,decision:'approve',revision:0,checks:Array(6).fill(true),evidence:'REV-12'}
 for(const bad of [{state:'FL'},{confirmed:false},{checks:[true]},{checks:Array(6).fill(false)},{evidence:''}]){
  await assert.rejects(run({...d,...bad}),e=>e.code==='22023')
 }
 await run({...d,decision:'documents'})
 await assert.rejects(run(d),e=>e.code==='40001')
 await assert.rejects(run({...d,revision:1}),e=>e.code==='23505')
 await run({...d,revision:1,nonce:crypto.randomUUID()})
 await assert.rejects(run({...d,revision:2,nonce:crypto.randomUUID()}),e=>e.code==='40001')
 const result=await run({...d,state:'TX',nonce:crypto.randomUUID(),decision:'reject'})
 assert.deepEqual(result[0].history.map(x=>x.decision),['documents','approve','reject'])
 await db.exec('reset role')
 assert.equal((await db.query('select count(*) n from wccm_mlo_qualification')).rows[0].n,0)
 }finally{await db.close()}
})

import {identity} from './identity.mjs'
test('staff identity restricts origin, paths and cookies, never returns bearer credentials',async()=>{
 const origin='https://westcoastcapitalmortgage.com'
 const invoke=(action,extra={},data={token:'fake',password:'example-only-123'})=>identity(new Request(origin+'/staff/mlo/review',{method:'POST',headers:{origin,'sec-fetch-site':'same-origin','content-type':'application/json','x-wccm-identity':action,...extra},body:JSON.stringify(data)}),async(url,init)=>{
   assert.equal(url,'https://westccmortgage.netlify.app/.netlify/identity/verify')
   assert.equal(init.redirect,'error')
   assert.deepEqual(JSON.parse(init.body),{type:'signup',token:'fake',password:'example-only-123'})
   return Response.json({access_token:'mock.access.only',refresh_token:'hidden'})
 })
 for(const headers of [{origin:'https://other.invalid'},{'sec-fetch-site':'cross-site'},{authorization:'no'},{'x-wccm-review':'1'}])assert.equal((await invoke('invite',headers)).status,403)
 assert.equal((await invoke('admin')).status,400)
 assert.equal((await invoke('invite',{},{token:'fake',password:'short'})).status,422)
 const r=await invoke('invite')
 assert.equal(r.status,200)
 assert.equal(r.headers.get('set-cookie'),null)
 assert.deepEqual(await r.json(),{ok:true})
})
