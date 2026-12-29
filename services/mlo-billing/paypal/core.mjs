import {wording as consentText,version} from './policy.mjs'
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

export const terms=version
export const origin='https://westcoastcapitalmortgage.com'
export function need(x){if(!x)throw Error('unavailable')}
export function quote(o){
 need(o?.eligible===true&&o.terms===terms&&Number.isSafeInteger(o.ordinal)&&o.ordinal>0&&typeof o.ended==='boolean')
 const s=o.states
 need(Array.isArray(s)&&s.length>0&&s.length<=3&&s.every((v,i)=>['CA','FL','TX'].includes(v)&&(!i||s[i-1]<v)))
 const n=(o.ordinal<=100&&!o.ended?0:3)+s.length-1
 const cents=amounts[n]
 const renewal=Date.parse(/Estimated next charge: (\S+Z)\./.exec(o.wording)?.[1])/1000
 need(renewal>Date.now()/1000&&renewal<Date.now()/1000+32*86400)
 const wording=consentText(s,cents,renewal,n<3)
 return {wording,cents,plan:plans[n]}
}
export async function checkout(o,b,db,api){
 const q=quote(o)
 need(!o.subscription&&o.open===false&&b.confirm===true&&b.ref===o.ref&&b.terms===terms&&b.wording===q.wording&&o.wording===q.wording)
 const p=await api('billing/plans/'+q.plan)
 need(p.status==='ACTIVE'&&checkPlan(q.plan,p)===q.cents)
 const i=await db.accept(o.ref,q.wording,terms)
 need(i.ref===o.ref&&i.cents===q.cents&&i.plan===q.plan)
 const url=origin+'/billing/portal'
 const r=await api('billing/subscriptions',{plan_id:i.plan,custom_id:i.ref,application_context:{shipping_preference:'NO_SHIPPING',user_action:'SUBSCRIBE_NOW',return_url:url,cancel_url:url}},i.ref)
 need(/^I-[A-Z0-9]+$/.test(r.id)&&r.status==='APPROVAL_PENDING'&&(!r.plan_id||r.plan_id===i.plan)&&(!r.custom_id||r.custom_id===i.ref))
 const link=new URL(r.links.find(x=>x.rel==='approve'&&x.method==='GET').href)
 need(link.origin==='https://www.paypal.com'&&!link.username&&!link.password&&link.pathname==='/webapps/billing/subscriptions'&&link.searchParams.get('ba_token'))
 need(await db.bind(i.ref,r.id,i.plan,product))
 return {redirect:link.href}
}
export async function cancel(o,b,db,api){
 need(o.subscription&&o.ref===b.ref&&b.cancel===true&&/^I-[A-Z0-9]+$/.test(o.subscription))
 const path='billing/subscriptions/'+o.subscription
 const s=await api(path)
 need(s.id===o.subscription&&s.custom_id===o.ref&&s.plan_id===o.plan&&plans.includes(s.plan_id))
 const id=await db.cancel(o.ref)
 need(id)
 if(s.status!=='CANCELLED'){
  need(['ACTIVE','SUSPENDED'].includes(s.status))
  await api(path+'/cancel',{reason:'Member requested cancellation'},id)
 }
 return {cancelled:true}
}
// Entry only after signature verification, listener readback and durable inbox receipt.
export async function reconcile(e,api,settle){
 const r=e.resource, kind=e.event_type
 const completed=kind==='PAYMENT.SALE.COMPLETED'
 const refund=['PAYMENT.SALE.REFUNDED','PAYMENT.SALE.REVERSED'].includes(kind)
 let sale=refund?r.sale_id||r.parent_payment_sale_id:null
 if(kind==='PAYMENT.SALE.REVERSED')sale=r.sale_id||r.id
 if(refund)need(typeof sale==="string"&&/^[A-Z0-9]+$/.test(sale||''))
 const source=refund?await api('payments/sale/'+sale):r
 if(refund)need(source.id===sale)
 const sub=kind.startsWith('BILLING.')?r.id:source.billing_agreement_id
 need(/^I-[A-Z0-9]+$/.test(sub))
 const path='billing/subscriptions/'+sub
 const s=await api(path)
 need(s.id===sub&&/^[0-9a-f-]{36}$/.test(s.custom_id)&&plans.includes(s.plan_id)&&s.plan_overridden!==true&&(!s.quantity||s.quantity==='1'))
 const args=[e.id,s.custom_id,sub,r.id,s.plan_id,product]
 if(!completed)return settle(...args,null,null,null,null,sale)
 const cents=checkPlan(s.plan_id,await api('billing/plans/'+s.plan_id))
 const t=Date.parse(r.create_time), end=Date.parse(s.billing_info.next_billing_time)
 need(s.status==='ACTIVE'&&Number.isFinite(t)&&Number.isFinite(end)&&end>t)
 const h=await api(path+'/transactions?start_time='+encodeURIComponent(new Date(t-3600000).toISOString())+'&end_time='+encodeURIComponent(new Date().toISOString()))
 const tx=h.transactions.filter(x=>x.id===r.id)
 need(tx.length===1&&tx[0].status==='COMPLETED'&&!h.links?.some(x=>x.rel==='next'))
 const g=tx[0].amount_with_breakdown.gross_amount
 need(g.currency_code==='USD'&&g.value===(cents/100).toFixed(2)&&r.amount.currency==='USD'&&r.amount.total===g.value)
 return settle(...args,cents,'USD',Date.parse(tx[0].time),end,null)
}
