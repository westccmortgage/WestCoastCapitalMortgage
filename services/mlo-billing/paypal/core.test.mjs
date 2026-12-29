import assert from 'node:assert/strict'
import {quote,checkout,reconcile,cancel,terms} from './core.mjs'
import {wording} from './policy.mjs'
const states=['CA','FL','TX'],ref='12345678-1234-4321-8432-123456789012',sub='I-TEST001'
const now=Date.now(), next=Math.floor(now/1000)+30*86400
const plans=new Set()
for(const ordinal of [100,101])for(let count=1;count<=3;count++){
 const cents=(ordinal===100?9900:19900)+(count-1)*5000
 const o={eligible:true,terms,ordinal,ended:false,states:states.slice(0,count),ref,open:false}
 o.wording=wording(o.states,cents,next,ordinal===100)
 const q=quote(o)
 assert.equal(q.cents,cents);assert.equal(q.wording,o.wording);plans.add(q.plan)
 assert.equal(quote({...o,ended:true}).cents,19900+5000*(count-1))
 for(const bad of [{eligible:false},{states:['TX','TX']},{states:['WA']},{ordinal:0},{terms:'old'}])assert.throws(()=>quote({...o,...bad}))
 const b={confirm:true,terms,ref,wording:o.wording}
 const plan={id:q.plan,product_id:'PROD-16W22398270114812',status:'ACTIVE',quantity_supported:false,
 billing_cycles:[{sequence:1,tenure_type:'REGULAR',frequency:{interval_unit:'MONTH',interval_count:1},total_cycles:0,pricing_scheme:{fixed_price:{currency_code:'USD',value:String(cents/100)}}}],
 payment_preferences:{auto_bill_outstanding:false,payment_failure_threshold:1}}
 let accepted=false,bound=false,posts=0
 const db={accept(){assert(!accepted);accepted=true;return {...q,ref}},bind(id,s,p){assert(accepted&&s===sub&&id===ref&&p===q.plan);return bound=true},cancel:()=>ref}
 const api=(path,data,key)=>{
  if(path.includes('/plans/'))return plan
  if(path.includes('/transactions?'))return {transactions:[{id:'SALE',status:'COMPLETED',time:new Date(now).toISOString(),amount_with_breakdown:{gross_amount:{currency_code:'USD',value:(cents/100).toFixed(2)}}}]}
  if(data){assert(accepted&&key===ref);posts++;if(path.endsWith('/cancel'))return true
   return {id:sub,status:'APPROVAL_PENDING',links:[{rel:'approve',method:'GET',href:'https://www.paypal.com/webapps/billing/subscriptions?ba_token=TEST'}]}}
  return {id:sub,status:'ACTIVE',custom_id:ref,plan_id:q.plan,billing_info:{next_billing_time:new Date(next*1000).toISOString()}}
 }
 for(const bad of [{confirm:false},{wording:'altered'},{ref:'other'}])await assert.rejects(checkout(o,{...b,...bad},db,api))
 await assert.rejects(checkout(o,b,db,()=>({...plan,status:'INACTIVE'})))
 assert(!accepted)
 await checkout(o,b,db,api);assert(bound)
 await assert.rejects(checkout({...o,open:true},b,db,api));assert.equal(posts,1)
 const e={id:'WH-TEST',event_type:'PAYMENT.SALE.COMPLETED',resource:{billing_agreement_id:sub,id:'SALE',create_time:new Date(now).toISOString(),amount:{currency:'USD',total:(cents/100).toFixed(2)}}}
 assert.equal(await reconcile(e,api,(...a)=>a[6]),cents)
 e.resource.amount.total='0.01';await assert.rejects(reconcile(e,api,()=>true))
 await cancel({...o,subscription:sub,plan:q.plan},{ref,cancel:true},db,api);assert.equal(posts,2)
}
assert.equal(plans.size,6)
console.log('PASS 6 unique plans, 100/101, rejoin, eligibility, consent, disabled plan, redirect, duplicate, sale, amount, cancellation')
