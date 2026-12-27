// Durable serverless Netlify Function adapter for WCCM MLO Billing & Private Portal.
// Backed EXCLUSIVELY by persistent Supabase Postgres (zero ephemeral /tmp SQLite, zero extra cost).
// Payments remain fail-closed until all Stripe, legal, and compliance release gates are enabled.

import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { billing } from './billing.mjs'
import { createSupabaseStore } from './store.mjs'
import { identity } from './server.mjs'
import { PORTAL_ASSETS } from './portal/assets.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const PORTAL_FILES = Object.freeze({
  '/billing/portal': { file: 'portal/index.html', type: 'text/html; charset=utf-8' },
  '/billing/portal/': { file: 'portal/index.html', type: 'text/html; charset=utf-8' },
  '/billing/portal/portal.js': { file: 'portal/portal.js', type: 'application/javascript; charset=utf-8' },
})

const NO_STORE_JSON = (status, body) => Response.json(body, {
  status,
  headers: {
    'Cache-Control': 'private, no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Robots-Tag': 'noindex, nofollow'
  }
})

export function createNetlifyBillingHandler(envSource = process.env, { store: injectedStore, transport = fetch, authenticate, clock, notifier } = {}) {
  const env = Object.fromEntries(
    Object.entries(envSource)
      .filter(([key]) => key.startsWith('WCCM_'))
      .map(([k, v]) => [k.slice(5), v])
  )
  if (!env.CONTEXT && envSource.CONTEXT) env.CONTEXT = envSource.CONTEXT

  const supabaseUrl = env.SUPABASE_URL || env.AUTH_ORIGIN || ''
  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY || ''

  let store = injectedStore || null
  if (!store && supabaseUrl && serviceRoleKey) {
    store = createSupabaseStore({ url: supabaseUrl, serviceRoleKey, transport })
  }

  const apiHandler = store
    ? billing({
        store,
        env,
        authenticate: authenticate || identity(env, transport),
        transport,
        clock,
        notifier
      })
    : null

  return async function handleRequest(req) {
    const url = new URL(req.url)
    const pathname = url.pathname

    // Serve private portal static assets (never mounted under public wccm-corporate/)
    if (req.method === 'GET' && PORTAL_FILES[pathname]) {
      const asset = PORTAL_FILES[pathname]
      let content
      try {
        content = await readFile(join(HERE, asset.file), 'utf8')
      } catch {
        try {
          content = await readFile(join(process.cwd(), 'services/mlo-billing', asset.file), 'utf8')
        } catch {
          content = PORTAL_ASSETS[asset.file]
        }
      }
      return new Response(content, {
        status: 200,
        headers: {
          'Content-Type': asset.type,
          'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' https://westcoastcapitalmortgage.com https://*.netlify.app https://*.supabase.co; frame-ancestors 'none'",
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
          'X-Robots-Tag': 'noindex, nofollow'
        }
      })
    }

    if (!apiHandler) {
      return NO_STORE_JSON(503, { error: 'persistent_supabase_store_not_configured' })
    }

    return apiHandler(req)
  }
}

let cached = null
export default async function handler(req) {
  if (!cached) cached = createNetlifyBillingHandler(process.env)
  return cached(req)
}
