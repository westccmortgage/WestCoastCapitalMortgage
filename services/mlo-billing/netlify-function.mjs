// Ready-to-mount Netlify Function adapter for WCCM MLO Billing (draft only — NOT mounted
// in production until Stripe, legal, and compliance release sign-off).
// Uses existing Netlify + Supabase infrastructure with zero additional hosting cost.
//
// IMPORTANT: For production multi-instance Netlify deploys, back all writes with Supabase
// Postgres (services/mlo-billing/supabase/migrations/20261226_wccm_mlo_billing.sql) or
// run server.mjs on a single persistent volume behind TLS.

import { billing, ledger } from './billing.mjs'
import { identity } from './server.mjs'

let cachedHandler = null

export function createNetlifyBillingHandler(envSource = process.env) {
  const env = Object.fromEntries(
    Object.entries(envSource)
      .filter(([key]) => key.startsWith('WCCM_'))
      .map(([k, v]) => [k.slice(5), v])
  )
  const dbPath = env.DB_PATH || '/tmp/wccm-mlo-billing-draft.sqlite'
  const db = ledger(dbPath)
  return billing({ db, env, authenticate: identity(env) })
}

export default async function handler(req) {
  if (!cachedHandler) cachedHandler = createNetlifyBillingHandler(process.env)
  return cachedHandler(req)
}
