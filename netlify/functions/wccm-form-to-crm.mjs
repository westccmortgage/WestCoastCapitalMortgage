const CRM_ENDPOINT = 'https://grcrm.com/.netlify/functions/lead-inbound'

// The CRM keeps only name, email, phone and message on the contact, so the
// program, the visitor's answers and the ad source are folded into the message.
// Everything else stays in the CRM intake log only.
const NOTE_SKIP = new Set([
  'form-name', 'form_name', 'company', 'wccm_hp', 'full_name', 'name', 'first_name', 'last_name',
  'email', 'phone', 'message', 'program_interest', 'submission_id', 'lead_submission_id',
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'cng_vid',
  'gclid', 'gbraid', 'wbraid', 'fbclid', 'landing_page', 'conversion_page', 'source_path',
  'page_path', 'referrer', 'ip', 'user_agent',
])

function text(value) {
  return value == null ? '' : String(value).trim()
}

function pagePath(data) {
  const raw = text(data.page_path) || text(data.conversion_page) || text(data.landing_page)
  try {
    return raw ? new URL(raw, 'https://westcoastcapitalmortgage.com').pathname : ''
  } catch {
    return ''
  }
}

function leadNote(data) {
  const answers = Object.entries(data)
    .filter(([key, value]) => !NOTE_SKIP.has(key) && text(value))
    .map(([key, value]) => `${key.replace(/_/g, ' ')}: ${text(value)}`)
  const source = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'].map((key) => text(data[key])).filter(Boolean)
  const vid = text(data.cng_vid)
  const page = pagePath(data)
  return [
    'westcoastcapitalmortgage.com · ' + (text(data['form-name'] || data.form_name) || 'inquiry'),
    ['North Dakota','South Dakota','Vermont'].includes(text(data.property_state)) && 'Alternate lender review',
    [text(data.program_interest), ...answers].filter(Boolean).join(' · '),
    [source.length && `Source: ${source.join(' / ')}`, vid && `cng_vid: ${vid}`, page && `Page: ${page}`].filter(Boolean).join(' · '),
    text(data.message),
  ].filter(Boolean).join('\n')
}

function requireEnv(name) {
  const value = Netlify.env.get(name)
  if (!value) throw new Error(`Missing required environment variable: ${name}`)
  return value
}

export default {
  async formSubmitted(event) {
    const data = event?.data

    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('Netlify form event did not include a valid data object')
    }

    // Ignore unfinished entries from cached, pre-migration pages.
    const form = text(data['form-name'] || data.form_name || event?.form_name || event?.formName)
    if (form === 'partial-lead' || text(data.partial_reason) || /^PARTIAL *-/i.test(text(data.status))) return
    // Map the legacy callback fields used by cached /apply pages.
    const payload = { ...data }
    if (data.fn || data.ph || data.em) {
      payload.full_name ||= data.fn
      payload.phone ||= data.ph
      payload.email ||= data.em
      delete payload.fn
      delete payload.ph
      delete payload.em
    }
    const token = requireEnv('WCCM_CRM_LEAD_TOKEN')
    const response = await fetch(CRM_ENDPOINT, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-lead-token': token,
      },
      body: JSON.stringify({ ...payload, message: leadNote(payload) }),
      redirect: 'error',
    })

    if (!response.ok) {
      throw new Error(`CRM lead intake returned HTTP ${response.status}`)
    }
  },
}
