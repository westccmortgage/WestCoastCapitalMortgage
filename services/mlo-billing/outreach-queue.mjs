// Shared WCCM MLO Recruiting Outreach Queue (deduplicated, hard daily cap = 50/day).
// Strictly separate from borrower & investor pipelines; zero automated blasts.

export const DAILY_LIMIT = 50
const ALLOWED_STATES = new Set(['CA', 'FL', 'TX'])

export function dedupKeyFor(contact) {
  const nmls = String(contact?.nmls || '').replace(/\D+/g, '')
  if (nmls && nmls !== '0') return `nmls:${nmls}`
  const profile = String(contact?.profile_url || contact?.url || '').trim().toLowerCase().replace(/\/+$/, '')
  if (profile) return `url:${profile}`
  const email = String(contact?.email || '').trim().toLowerCase()
  if (email) return `email:${email}`
  return `name:${String(contact?.full_name || contact?.name || '').trim().toLowerCase()}|${String(contact?.state || '').toUpperCase()}`
}

function addDaysIso(isoDate, days) {
  const d = new Date(isoDate + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

export function planSharedQueue(contacts, {
  existingContactIds = new Set(),
  existingDedupKeys = new Set(),
  dailyCounts = new Map(),
  startDate = new Date().toISOString().slice(0, 10),
  dailyLimit = DAILY_LIMIT
} = {}) {
  const cap = Math.min(Math.max(Number(dailyLimit) || DAILY_LIMIT, 1), DAILY_LIMIT)
  const seenIds = new Set(existingContactIds)
  const seenKeys = new Set(existingDedupKeys)
  const counts = new Map(dailyCounts)

  const queued = []
  const skippedDuplicates = []
  let dayOffset = 0

  for (const raw of contacts) {
    const contactId = String(raw.grcrm_contact_id || raw.contactId || '').trim()
    const state = String(raw.state || '').trim().toUpperCase()
    if (!contactId || !ALLOWED_STATES.has(state)) continue
    const dKey = dedupKeyFor(raw)
    if (seenIds.has(contactId) || seenKeys.has(dKey)) {
      skippedDuplicates.push({ grcrm_contact_id: contactId, dedup_key: dKey, full_name: raw.full_name || raw.name })
      continue
    }
    seenIds.add(contactId)
    seenKeys.add(dKey)

    let targetDate = addDaysIso(startDate, dayOffset)
    while ((counts.get(targetDate) || 0) >= cap) {
      dayOffset += 1
      targetDate = addDaysIso(startDate, dayOffset)
    }
    const slot = (counts.get(targetDate) || 0) + 1
    counts.set(targetDate, slot)

    queued.push({
      id: `mloq_${contactId.slice(0, 12)}`,
      grcrm_contact_id: contactId,
      dedup_key: dKey,
      full_name: String(raw.full_name || raw.name || '').trim(),
      state,
      company: String(raw.company || '').trim(),
      nmls: String(raw.nmls || '').trim(),
      profile_url: String(raw.profile_url || raw.url || '').trim(),
      scheduled_date: targetDate,
      daily_slot: slot,
      status: 'queued'
    })
  }

  return {
    dailyLimit: cap,
    queuedCount: queued.length,
    duplicateCount: skippedDuplicates.length,
    queued,
    skippedDuplicates
  }
}

export async function pushQueueToSupabase(items, { url, serviceRoleKey, transport = fetch }) {
  const base = String(url || '').replace(/\/+$/, '')
  const res = await transport(`${base}/rest/v1/wccm_mlo_outreach_queue?on_conflict=grcrm_contact_id`, {
    method: 'POST',
    redirect: 'error',
    headers: {
      apikey: serviceRoleKey,
      Authorization: 'Bearer ' + serviceRoleKey,
      'Content-Type': 'application/json',
      Prefer: 'resolution=ignore-duplicates,return=representation'
    },
    body: JSON.stringify(items)
  })
  if (!res.ok) throw new Error(`Supabase queue insert failed (${res.status})`)
  return res.json()
}
