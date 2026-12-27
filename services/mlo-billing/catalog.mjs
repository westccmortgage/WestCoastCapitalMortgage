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
