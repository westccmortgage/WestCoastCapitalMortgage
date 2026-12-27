(() => {
  const $ = (id) => document.getElementById(id)
  let currentData = null
  let bearerToken = ''

  function showBanner(text, kind = '') {
    const el = $('status-banner')
    el.textContent = text
    el.className = 'banner' + (kind ? ' ' + kind : '')
    el.hidden = !text
  }

  async function api(path, { method = 'GET', body } = {}) {
    const headers = { Authorization: 'Bearer ' + bearerToken }
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const res = await fetch(path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      credentials: 'omit',
      cache: 'no-store'
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`)
    return data
  }

  function formatUnix(ts) {
    if (!ts) return '—'
    return new Date(ts * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
  }

  function updatePayButton() {
    const checked = $('consent-checkbox').checked
    const enabled = Boolean(currentData?.checkoutEnabled && currentData?.consent?.prompt && !currentData?.subscription?.active)
    $('pay-btn').disabled = !(checked && enabled)
  }

  function updateTierPreview() {
    const selected = [...document.querySelectorAll('#state-checks input:checked')].map((i) => i.value)
    if (!selected.length) {
      $('proposed-tier-preview').textContent = 'Select 1–3 states to preview monthly tier.'
      return
    }
    const usd = 129 + (selected.length - 1) * 50
    $('proposed-tier-preview').textContent = `Proposed scope: ${selected.join(', ')} → $${usd}/month (effective at next renewal after review & fresh consent).`
  }

  function render(data) {
    currentData = data
    $('summary-card').hidden = false
    $('state-change-card').hidden = false

    const gate = $('gate-badge')
    gate.textContent = data.checkoutEnabled ? 'Billing: Live gates open' : 'Billing: Paused (awaiting approval)'
    gate.className = 'badge ' + (data.checkoutEnabled ? 'active' : 'pending')

    const states = (data.approvedStates || []).map((s) => s.state)
    $('approved-states').textContent = states.length ? states.join(', ') : 'Pending verification'
    $('monthly-total').textContent = data.monthlyUsd ? `$${data.monthlyUsd}/mo` : 'Pending approval'
    $('terms-version').textContent = data.termsVersion || '—'
    $('ce-status').textContent = data.ceBenefit?.status === 'pending_approval'
      ? 'Unavailable · pending approval'
      : String(data.ceBenefit?.status || 'Unavailable')

    const subStatus = data.subscription?.status || 'none'
    const subBadge = $('sub-status-badge')
    subBadge.textContent = subStatus === 'active'
      ? (data.subscription.cancelAt ? `Active · cancels ${formatUnix(data.subscription.cancelAt)}` : 'Active')
      : subStatus.toUpperCase()
    subBadge.className = 'badge ' + (subStatus === 'active' ? 'active' : 'pending')

    const isActiveOrManaged = Boolean(data.subscription?.active || subStatus === 'past_due' || subStatus === 'paused')
    $('checkout-card').hidden = isActiveOrManaged
    $('manage-card').hidden = !isActiveOrManaged

    if (!isActiveOrManaged) {
      $('checkout-disabled-note').hidden = Boolean(data.checkoutEnabled)
      const prompt = data.consent?.prompt
      $('consent-checkbox').checked = false
      if (prompt) {
        $('consent-wording').textContent = prompt.exactWording
        $('pay-btn').textContent = prompt.buttonLabel
      } else {
        $('consent-wording').textContent = 'State approvals or eligibility evidence are incomplete or expired. Checkout is blocked.'
        $('pay-btn').textContent = 'Checkout unavailable'
      }
      updatePayButton()
    }

    if (isActiveOrManaged) {
      const cancelList = data.manualCancelRequests || []
      $('manual-cancel-list').innerHTML = cancelList.length
        ? '<strong>Recorded manual cancellation requests:</strong><ul class="clean">' +
          cancelList.map((r) => `<li>${r.id} · ${r.status} · received ${formatUnix(r.requested_at)}</li>`).join('') + '</ul>'
        : ''
    }

    const changeList = data.pendingStateChanges || []
    $('state-change-list').innerHTML = changeList.length
      ? '<strong>State-change review queue:</strong><ul class="clean">' +
        changeList.map((c) => `<li>${c.id}: ${c.current_states || 'none'} → ${c.requested_states} ($${Math.round(c.proposed_monthly_cents / 100)}/mo) · <em>${c.status}</em> · ${formatUnix(c.requested_at)}</li>`).join('') + '</ul>'
      : ''
  }

  async function loadProfile() {
    bearerToken = $('token-input').value.trim()
    if (!bearerToken) {
      showBanner('Enter your verified Supabase session token first.', 'err')
      return
    }
    showBanner('Loading membership status…')
    try {
      const data = await api('/billing/me')
      showBanner('')
      render(data)
    } catch (err) {
      showBanner(`Unable to load membership: ${err.message}`, 'err')
    }
  }

  $('load-btn').addEventListener('click', loadProfile)
  $('consent-checkbox').addEventListener('change', updatePayButton)
  document.querySelectorAll('#state-checks input').forEach((el) => el.addEventListener('change', updateTierPreview))

  $('pay-btn').addEventListener('click', async () => {
    if (!currentData?.consent?.prompt || !$('consent-checkbox').checked) return
    showBanner('Recording immutable consent evidence…')
    try {
      const states = currentData.approvedStates.map((s) => s.state)
      await api('/billing/consent', {
        method: 'POST',
        body: {
          confirmed: true,
          terms: currentData.termsVersion,
          states,
          nextRenewalLabel: currentData.consent.prompt.nextRenewalLabel,
          exactWording: currentData.consent.prompt.exactWording
        }
      })
      showBanner('Opening Stripe checkout…')
      const checkout = await api('/billing/checkout', { method: 'POST' })
      if (checkout.url) window.location.assign(checkout.url)
    } catch (err) {
      showBanner(`Checkout blocked: ${err.message}`, 'err')
    }
  })

  $('portal-cancel-btn').addEventListener('click', async () => {
    showBanner('Opening Stripe billing portal…')
    try {
      const portal = await api('/billing/cancel', { method: 'POST' })
      if (portal.url) window.location.assign(portal.url)
    } catch (err) {
      showBanner(`Portal unavailable (${err.message}). Use the timestamped manual cancellation button or email westccmortgage@gmail.com.`, 'err')
    }
  })

  $('manual-cancel-btn').addEventListener('click', async () => {
    showBanner('Recording timestamped manual cancellation request…')
    try {
      const res = await api('/billing/manual-cancel', {
        method: 'POST',
        body: { channel: 'portal_fallback' }
      })
      showBanner(`Manual cancellation recorded (${res.id}) at ${formatUnix(res.requestedAt)}. Confirmation will be sent to your registered email.`, 'ok')
      await loadProfile()
    } catch (err) {
      showBanner(`Could not record manual cancellation: ${err.message}`, 'err')
    }
  })

  $('state-change-btn').addEventListener('click', async () => {
    const states = [...document.querySelectorAll('#state-checks input:checked')].map((i) => i.value)
    if (!states.length) {
      showBanner('Select at least one state (CA, FL, or TX).', 'err')
      return
    }
    showBanner('Submitting state-change review request…')
    try {
      const res = await api('/billing/state-change', {
        method: 'POST',
        body: { states, note: $('state-change-note').value.trim() }
      })
      showBanner(`State-change request ${res.id} queued for compliance review (${res.requestedStates.join(', ')}). Active membership unchanged.`, 'ok')
      $('state-change-note').value = ''
      await loadProfile()
    } catch (err) {
      showBanner(`State-change request rejected: ${err.message}`, 'err')
    }
  })
})()
