import {test} from 'node:test'
import assert from 'node:assert/strict'
import {intake} from '../../netlify/functions/mlo-application.mjs'
import {PGlite} from '@electric-sql/pglite'
import {readFileSync} from 'node:fs'
test('legacy intake, validated source, first-touch dedup and no analytics calls',async()=>{
 const db=new PGlite()
 try{
 await db.exec('create role service_role;create role anon;create role authenticated;')
 for(const name of ['intake','campaign'])await db.exec(readFileSync(new URL('../mlo-billing/supabase/migrations/20261227_wccm_'+name+'.sql',import.meta.url),'utf8'))
 const origin='https://westcoastcapitalmortgage.com'
 const env={CONTEXT:'production',WCCM_MERCHANT:'WCCM',WCCM_SUPABASE_URL:'https://diqukqhbmqcheffhensp.supabase.co',WCCM_SUPABASE_SERVICE_ROLE_KEY:'fixture'}
 const submit=async(campaign_source,nmls='100')=>(await intake(new Request(origin+'/.netlify/functions/mlo-application',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({name:'QA Example',email:'qa@example.invalid',states:['CA'],nmls,campaign_source})}),env,async(url,init)=>{
 const p=JSON.parse(init.body),fn=campaign_source?'wccm_submit_mlo_campaign':'wccm_submit_mlo_application'
 assert.equal(url,env.WCCM_SUPABASE_URL+'/rest/v1/rpc/'+fn)
 await db.query('select public.'+fn+'($1,$2,$3,$4'+(campaign_source?',$5':'')+')',Object.values(p))
 return Response.json(true)
 })).status
 assert.equal(await submit(undefined,'101'),202)
 for(const v of ['EN-instagram-story01','RU-email-story02','UA-facebook-story15'])assert.equal(await submit(v),202)
 for(const v of ['EN-instagram-story16','qa@example.invalid','123456','EN-other-story03',null,{}])assert.equal(await submit(v),400)
 assert.deepEqual((await db.query('select campaign_source from wccm_mlo_applications order by nmls_id')).rows.map(x=>x.campaign_source),['EN-instagram-story01',null])
 }finally{await db.close()}
})
