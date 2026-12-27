// Netlify Function entrypoint for WCCM MLO Membership Portal & Billing API (preview/draft).
// Backed by persistent Supabase Postgres; billing stays fail-closed until release approval.
export { default } from '../../services/mlo-billing/netlify-function.mjs'
