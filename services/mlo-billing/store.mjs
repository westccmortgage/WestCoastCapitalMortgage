// Zero-dependency durable Supabase Postgres REST client for WCCM MLO Billing.
// Runs on existing Supabase infrastructure with zero additional hosting cost.
// Uses service_role key server-side only; RLS blocks all browser access.

export function createSupabaseStore({ url, serviceRoleKey, transport = fetch }) {
  const base = String(url || '').replace(/\/+$/, '')
  const key = String(serviceRoleKey || '').trim()
  if (!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(base) || !key) {
    throw new Error('Supabase store requires valid SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY')
  }

  async function rest(table, { method = 'GET', query = '', body, prefer } = {}) {
    const headers = {
      apikey: key,
      Authorization: 'Bearer ' + key,
      'Content-Type': 'application/json'
    }
    if (prefer) headers.Prefer = prefer
    const res = await transport(`${base}/rest/v1/${table}${query ? '?' + query : ''}`, {
      method,
      headers,
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
      body: body !== undefined ? JSON.stringify(body) : undefined
    })
    if (!res.ok) {
      const errText = await res.text().catch(() => '')
      throw Object.assign(new Error(`Supabase REST ${table} failed (${res.status}): ${errText.slice(0, 160)}`), { status: 503 })
    }
    if (res.status === 204) return null
    return res.json()
  }

  return {
    async getMember(subject) {
      const rows = await rest('wccm_mlo_members', { query: `subject=eq.${encodeURIComponent(subject)}&limit=1` })
      return rows?.[0] || null
    },
    async getMemberByCustomer(customer) {
      const rows = await rest('wccm_mlo_members', { query: `customer=eq.${encodeURIComponent(customer)}&limit=1` })
      return rows?.[0] || null
    },
    async getApprovedStates(subject) {
      return (await rest('wccm_mlo_approved_states', { query: `subject=eq.${encodeURIComponent(subject)}&order=state.asc` })) || []
    },
    async insertConsentRecord(record) {
      return rest('wccm_mlo_consent_records', { method: 'POST', body: record, prefer: 'return=representation' })
    },
    async insertStateChangeRequest(record) {
      return rest('wccm_mlo_state_change_requests', { method: 'POST', body: record, prefer: 'return=representation' })
    },
    async insertManualCancelRequest(record) {
      return rest('wccm_mlo_manual_cancel_requests', { method: 'POST', body: record, prefer: 'return=representation' })
    },
    async insertNotification(record) {
      return rest('wccm_mlo_notifications', { method: 'POST', body: record, prefer: 'return=minimal' })
    },
    async listActiveMembers() {
      return (await rest('wccm_mlo_members', { query: 'status=eq.active' })) || []
    }
  }
}
