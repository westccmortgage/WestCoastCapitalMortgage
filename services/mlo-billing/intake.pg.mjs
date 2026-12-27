import {intake} from '../../netlify/functions/mlo-application.mjs'
import {PGlite} from '@electric-sql/pglite'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const db=new PGlite()
await db.exec('create role service_role;create role authenticated;create role anon;')
await db.exec(readFileSync(new URL('./supabase/migrations/20261227_wccm_intake.sql',import.meta.url),'utf8'))
const origin='https://westcoastcapitalmortgage.com'
const body={name:'QA DO NOT CONTACT',email:'qa@example.invalid',nmls:'999999997',states:['TX','CA']}
const env={WCCM_MERCHANT:'WCCM',CONTEXT:'production',WCCM_SUPABASE_SERVICE_ROLE_KEY:'local',WCCM_SUPABASE_URL:'https://diqukqhbmqcheffhensp.supabase.co'}
const test=async (x,options=env)=>intake(new Request(origin+'/.netlify/functions/mlo-application',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({...body,...x})}),options,async(_,opts)=>{
 const {p_number,p_name,p_email,p_states}=JSON.parse(opts.body)
 const r=await db.query('select wccm_submit_mlo_application($1,$2,$3,$4) v',[p_number,p_name,p_email,p_states])
 return Response.json(r.rows[0].v)
})
for(const x of [{nmls:''},{nmls:'0'},{nmls:1234},{nmls:'2817729'},{nmls:'ab'},{states:['WA']},{states:[]},{approved:true}])assert.equal((await test(x)).status,400)
assert.equal((await test({},{})).status,503)
await db.exec('set role service_role')
for(let x of [{},{states:['CA','TX']},{email:'other@example.invalid'}])assert.equal((await test(x)).status,202)
await db.exec('reset role')
assert.deepEqual((await db.query('select count(*)::int n,count(distinct nmls_id)::int cases from wccm_mlo_applications where qa')).rows,[{n:2,cases:1}])
await db.exec('set role anon')
await assert.rejects(db.query('select * from wccm_mlo_applications'),/permission denied/)
assert.equal((await test({})).status,503)
await db.close()
console.log('intake, scoped role, QA, dedupe and privacy passed')