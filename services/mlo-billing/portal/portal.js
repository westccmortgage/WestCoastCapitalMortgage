(() => {
  const $ = (id) => document.getElementById(id)
  const SESSION_KEY = 'wccm_mlo_refresh_token'
  let authConfig = null
  let session = null
  let currentData = null

  function showBanner(text, kind = '') {
    const el = $('status-banner')
    el.textContent = text
    el.className = 'banner' + (kind ? ' ' + kind : '')
    el.hidden = !text
  }

  function formatUnix(ts) {
    if (!ts) return '—'
    return new Date(ts * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
  }

  function setSignedOutUi() {
    session = null
    currentData = null
    try { sessionStorage.removeItem(SESSION_KEY) } catch {}
    $('auth-card').hidden = false
    $('summary-card').hidden = true
    $('checkout-card').hidden = true
    $('manage-card').hidden = true
    $('state-change-card').hidden = true
    $('signout-btn').hidden = true
    $('user-email-badge').hidden = true
    $('user-email-badge').textContent = ''
  }

  async function loadAuthConfig() {
    const res = await fetch('/billing/auth/config', { cache: 'no-store', credentials: 'omit' })
    authConfig = await res.json().catch(() => ({ configured: false }))
    if (!authConfig?.configured) {
      showBanner('Supabase Auth is not yet configured on this host. Sign-in is unavailable.', 'err')
      $('signin-btn').disabled = true
      $('magiclink-btn').disabled = true
    }
    return authConfig
  }

  async function supabaseRequest(path, body, bearer) {
    if (!authConfig?.configured) throw new Error('Supabase Auth not configured')
    const headers = {
      apikey: authConfig.authPublicKey,
      'Content-Type': 'application/json'
    }
    if (bearer) headers.Authorization = 'Bearer ' + bearer
    const res = await fetch(authConfig.authOrigin + path, {
      method: 'POST',
      headers,
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
      credentials: 'omit'
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error_description || data.msg || data.error || `Auth failed (${res.status})`)
    return data
  }

  async function saveSession(next) {
    session = {
      accessToken: next.access_token,
      refreshToken: next.refresh_token || null,
      email: next.user?.email || ''
    }
    if (session.refreshToken) {
      try { sessionStorage.setItem(SESSION_KEY, session.refreshToken) } catch {}
    }
    $('auth-card').hidden = true
    $('signout-btn').hidden = false
    if (session.email) {
      $('user-email-badge').textContent = session.email
      $('user-email-badge').hidden = false
    }
    await loadProfile()
  }

  async function api(path, { method = 'GET', body } = {}) {
    if (!session?.accessToken) throw new Error('Please sign in first.')
    const headers = { Authorization: 'Bearer ' + session.accessToken }
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const res = await fetch(path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      credentials: 'omit',
      cache: 'no-store'
    })
    const data = await res.json().catch(() => ({}))
    if (res.status === 401) {
      setSignedOutUi()
      throw new Error('Session expired. Please sign in again.')
    }
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`)
    return data
  }

  function updatePayButton() {
    const checked = $('consent-checkbox').checked
    const canCollect = Boolean(currentData?.consent?.canCollect && currentData?.consent?.prompt)
    $('pay-btn').disabled = !(checked && canCollect)
  }

  function updateTierPreview() {
    const selected = [...document.querySelectorAll('#state-checks input:checked')].map((i) => i.value)
    if (!selected.length) {
      $('proposed-tier-preview').textContent = 'Select 1–3 states to preview monthly tier.'
      return
    }
    if (!currentData?.pricingAssigned) {
      $('proposed-tier-preview').textContent = 'Awaiting individual pricing review.'
      return
    }
    const usd = (currentData.founding ? 99 : 199) + (selected.length - 1) * 50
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
      const canCollect = Boolean(data.consent?.canCollect)
      $('checkout-disabled-note').hidden = canCollect
      const prompt = data.consent?.prompt
      $('consent-checkbox').checked = false
      $('consent-checkbox').disabled = !canCollect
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
      const notices = data.notifications || []
      $('notifications-list').innerHTML = notices.length
        ? '<strong>Notification audit log:</strong><ul class="clean">' +
          notices.map((n) => `<li>${n.kind} · ${n.channel}/${n.status} · ${formatUnix(n.sent_at)}</li>`).join('') + '</ul>'
        : ''
    }

    const changeList = data.pendingStateChanges || []
    $('state-change-list').innerHTML = changeList.length
      ? '<strong>State-change review queue:</strong><ul class="clean">' +
        changeList.map((c) => `<li>${c.id}: ${c.current_states || 'none'} → ${c.requested_states} ($${Math.round(c.proposed_monthly_cents / 100)}/mo) · <em>${c.status}</em> · ${formatUnix(c.requested_at)}</li>`).join('') + '</ul>'
      : ''
  }

  async function loadProfile() {
    showBanner('Loading membership status…')
    try {
      const data = await api('/billing/me')
      showBanner('')
      render(data)
    } catch (err) {
      showBanner(`Unable to load membership: ${err.message}`, 'err')
    }
  }

  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault()
    const email = $('auth-email').value.trim()
    const password = $('auth-password').value
    if (!email || !password) {
      showBanner('Enter your email and password, or click "Email me a magic link".', 'err')
      return
    }
    showBanner('Signing in via Supabase Auth…')
    try {
      const data = await supabaseRequest('/auth/v1/token?grant_type=password', { email, password })
      $('auth-password').value = ''
      await saveSession(data)
    } catch (err) {
      showBanner(`Sign-in failed: ${err.message}`, 'err')
    }
  })

  $('magiclink-btn').addEventListener('click', async () => {
    const email = $('auth-email').value.trim()
    if (!email) {
      showBanner('Enter your email address first to receive a magic link.', 'err')
      return
    }
    showBanner('Sending sign-in magic link…')
    try {
      await supabaseRequest('/auth/v1/otp', {
        email,
        create_user: false,
        email_redirect_to: window.location.origin + '/billing/portal'
      })
      showBanner('Magic link sent. Check your inbox and open the link in this browser.', 'ok')
    } catch (err) {
      showBanner(`Could not send magic link: ${err.message}`, 'err')
    }
  })

  $('signout-btn').addEventListener('click', async () => {
    const token = session?.accessToken
    setSignedOutUi()
    if (token && authConfig?.configured) {
      try { await supabaseRequest('/auth/v1/logout', null, token) } catch {}
    }
    showBanner('Signed out.', 'ok')
  })

  $('consent-checkbox').addEventListener('change', updatePayButton)
  document.querySelectorAll('#state-checks input').forEach((el) => el.addEventListener('change', updateTierPreview))

  $('pay-btn').addEventListener('click', async () => {
    if (!currentData?.consent?.canCollect || !currentData?.consent?.prompt || !$('consent-checkbox').checked) return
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
      showBanner(`Manual cancellation recorded (${res.id}) at ${formatUnix(res.requestedAt)}. Confirmation notice queued.`, 'ok')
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

  async function bootstrap() {
    await loadAuthConfig()
    if (!authConfig?.configured) return

    // 1. Handle Supabase magic-link redirect (#access_token=...&refresh_token=...)
    if (window.location.hash && window.location.hash.includes('access_token=')) {
      const params = new URLSearchParams(window.location.hash.slice(1))
      const accessToken = params.get('access_token')
      const refreshToken = params.get('refresh_token')
      window.history.replaceState(null, '', window.location.pathname)
      if (accessToken) {
        await saveSession({ access_token: accessToken, refresh_token: refreshToken })
        return
      }
    }

    // 2. Restore active browser session via refresh_token in sessionStorage
    let savedRefresh = null
    try { savedRefresh = sessionStorage.getItem(SESSION_KEY) } catch {}
    if (savedRefresh) {
      try {
        const refreshed = await supabaseRequest('/auth/v1/token?grant_type=refresh_token', { refresh_token: savedRefresh })
        await saveSession(refreshed)
      } catch {
        setSignedOutUi()
      }
    }
  }

  bootstrap()
})()
