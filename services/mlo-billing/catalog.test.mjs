import test from 'node:test'
import assert from 'node:assert/strict'
import {membershipProduct,pinWccmCatalog,boundCatalog,inspectCatalog} from './catalog.mjs'
const env=pinWccmCatalog({WCCM_MERCHANT:'WCCM',WCCM_ACCOUNT:'acct_1UKPL6KeQ0GT2uUq',WCCM_PRICE_1:'price_old',
 WCCM_RUNTIME:'production',WCCM_RESTRICTED_KEY:['rk','live','mock'].join('_')})
const fields=['PRICE_1','PRICE_2','PRICE_3','FOUNDING_PRICE_1','FOUNDING_PRICE_2','FOUNDING_PRICE_3']
const items=fields.map((k,i)=>({id:env['WCCM_'+k],active:true,livemode:true,product:membershipProduct,
 unit_amount:[19900,24900,29900,9900,14900,19900][i],currency:'usd',billing_scheme:'per_unit',
 recurring:{interval:'month',interval_count:1,usage_type:'licensed'}}))
const read=async(url,opt)=>{
 assert.equal(opt.method,'GET')
 if(url.endsWith('/account'))return Response.json({id:env.WCCM_ACCOUNT})
 if(url.includes('/prices?'))return Response.json({data:items})
 if(url.includes('/webhook_endpoints/'))return Response.json({error:{message:'insufficient permission'}},{status:403})
 throw Error()
}
test('WCCM only, pin all six plans and reject stale amounts',async()=>{
 assert.equal(pinWccmCatalog({...env,WCCM_ACCOUNT:'acct_Unrelated'}),null)
 assert.equal(boundCatalog(env),true)
 assert.equal(new Set(items.map(i=>i.id)).size,6)
 assert.deepEqual(await inspectCatalog(env,read),{verified:true,deliveryConfig:'restricted-read'})
 items[0].unit_amount=12900
 assert.equal((await inspectCatalog(env,read)).verified,false)
})
