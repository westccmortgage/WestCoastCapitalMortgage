import assert from 'node:assert/strict'
import {route} from './server.mjs'
import {origin} from './core.mjs'
const ctx={site:{id:'7719aeab-0c85-4f7c-96a9-d4850227b1e7',name:'westccmortgage'},deploy:{published:true,context:'production'}}
const worker='https://westccmortgage.netlify.app/.netlify/functions/mlo-billing'
globalThis.Netlify={env:{get:k=>k==='WCCM_MERCHANT'?'WCCM':k==='WCCM_AUTH_PUBLIC_KEY'?'sb_publishable_fixture':undefined}}
let calls=0,authChecks=0
globalThis.fetch=async(url,opts)=>{
 assert.equal(url,'https://diqukqhbmqcheffhensp.supabase.co/auth/v1/user')
 authChecks++
 return new Response(null,{status:401})
}
const mock=async(url,opts)=>{
 assert.equal(opts.redirect,'error')
 assert.equal(opts.headers.cookie,undefined)
 assert.equal(opts.headers['x-forwarded-host'],undefined)
 assert.ok([worker+'?op=config',worker+'?op=offer'].includes(url))
 calls++
 return route(new Request(url,opts),ctx,()=>assert.fail())
}
const request=(op,body={},auth='Bearer '+'a'.repeat(25),source=origin)=>route(new Request(origin+'/billing/paypal/'+op,op==='config'?{}:{method:'POST',headers:{origin:source,'content-type':'application/json',authorization:auth,cookie:'ignored','x-forwarded-host':'ignored'},body:JSON.stringify(body)}),{},mock)
assert.deepEqual(await (await request('config')).json(),{publicKey:'sb_publishable_fixture',accepting:true})
assert.equal((await request('subscribe')).status,400)
assert.equal((await request('subscribe',{},'')).status,401)
assert.equal((await request('offer',{subject:'other'})).status,400)
assert.equal((await request('offer',{password:'ignored'})).status,400)
assert.equal((await request('offer',{},'')).status,401)
assert.equal((await request('offer',{},undefined,'https://example.invalid')).status,403)
assert.equal((await request('offer?op=subscribe')).status,404)
assert.equal(calls,1)
assert.equal((await request('offer')).status,403)
assert.equal(authChecks,1)
assert.equal(calls,2)
assert.equal((await route(new Request(worker+'?op=config'),{...ctx,deploy:{context:'deploy-preview',published:false}})).status,503)
assert.equal((await route(new Request(origin+'/billing/paypal/config'),{},async()=>Response.json({accepting:true}))).status,503)
console.log('PASS WCCM origin, cancelled redirects, no cookies/password/subject forwarding, bearer check, preview blocked, invalid subscriptions denied')
