// Non-secret WCCM price allowlist. Never accept a plan ID or amount from the browser.
export const membershipProduct='prod_VszC8h6i8Nh21K'
const prices=Object.freeze({
  "WCCM_PRICE_1": "price_1UrLSXKeQ0GT2uUq8ADU0tAC",
  "WCCM_PRICE_2": "price_1UrLSpKeQ0GT2uUqHeNSn6vf",
  "WCCM_PRICE_3": "price_1UrLT7KeQ0GT2uUq5f3gVxTY",
  "WCCM_FOUNDING_PRICE_1": "price_1UrLTPKeQ0GT2uUqyBg55Jrt",
  "WCCM_FOUNDING_PRICE_2": "price_1UrLTiKeQ0GT2uUqUNurQrBF",
  "WCCM_FOUNDING_PRICE_3": "price_1UrLU0KeQ0GT2uUq9n6GuoWm"
})
export function boundCatalog(env) {
  return env.WCCM_MERCHANT==='WCCM' && env.WCCM_ACCOUNT==='acct_1UKPL6KeQ0GT2uUq' &&
    Object.entries(prices).every(([field,id])=>env[field]===id)
}

export function pinWccmCatalog(source) {
  if(source.WCCM_ACCOUNT!=='acct_1UKPL6KeQ0GT2uUq' || source.WCCM_MERCHANT!=='WCCM') return null
  // The edge host and Netlify can have different environment snapshots.
  // Use the same approved, immutable price IDs for this WCCM account only.
  return {...source,...prices,WCCM_PRODUCT:membershipProduct}
}

export async function inspectCatalog(env,transport=fetch) {
  if(!env || !boundCatalog(env) || env.WCCM_RUNTIME!=='production' ||
     !/^rk_live_[A-Za-z0-9]+$/.test(env.WCCM_RESTRICTED_KEY||'')) return null
  const read=async path=>{
    const r=await transport('https://api.stripe.com/v1/'+path,{method:'GET',redirect:'error',
      signal:AbortSignal.timeout(4500),headers:{Authorization:'Bearer '+env.WCCM_RESTRICTED_KEY,'Stripe-Version':'2024-06-20'}})
    return {status:r.status,data:await r.json()}
  }
  const account=await read('account')
  if(account.status!==200||account.data.id!==env.WCCM_ACCOUNT)return null
  const rows=await read('prices?active=true&limit=100&product='+membershipProduct)
  const expected=[19900,24900,29900,9900,14900,19900]
  const verified=rows.status===200 && Object.values(prices).every((id,i)=>
    rows.data.data?.some(p=>p.id===id && p.livemode===true && p.active===true &&
     p.product===membershipProduct && p.currency==='usd' && p.unit_amount===expected[i] &&
     p.billing_scheme==='per_unit' && p.recurring?.interval==='month' &&
     p.recurring.interval_count===1 && p.recurring.usage_type==='licensed' &&
     !p.transform_quantity && !p.custom_unit_amount))
  const result={verified}
  try {
    const hook=await read('webhook_endpoints/we_1UrDGxKeQ0GT2uUqH8rmCNqT')
    if(hook.status===403 && /permission|access|scope/i.test(hook.data.error?.message||'')) result.deliveryConfig='restricted-read'
    if(hook.status===200 && hook.data.status==='enabled' && hook.data.livemode &&
       hook.data.url==='https://westcoastcapitalmortgage.com/billing/webhook' &&
       ['created','updated','deleted','paused','resumed'].every(k=>hook.data.enabled_events?.includes('customer.subscription.'+k))) result.deliveryConfig='configured'
  }catch{}
  return result
}
