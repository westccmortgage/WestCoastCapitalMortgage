// Unified durable storage adapters for WCCM MLO Billing:
//   1) createSupabaseStore({ url, serviceRoleKey }) — real persistent Supabase Postgres
//      (zero extra cost on existing infrastructure, ACID RPCs, RLS service-role only).
//   2) createSqliteStore(db) — local SQLite WAL ledger for unit tests and single-host loopback.

const fail = (status, msg = 'closed') => { throw Object.assign(new Error(msg), { status }) }

function atomicSqlite(db, operation) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = operation()
    db.exec('COMMIT')
    return result
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

export function memberSnapshot(row) {
  return JSON.stringify([
    row.customer, row.price, row.consent_states, row.consent_ref,
    row.consent_at, row.terms, row.approval_ref, row.monthly_cents
  ])
}

export function createSqliteStore(db) {
  const get = (sql, ...args) => db.prepare(sql).get(...args)
  const all = (sql, ...args) => db.prepare(sql).all(...args)
  const run = (sql, ...args) => db.prepare(sql).run(...args)

  return {
    kind: 'sqlite',
    async wasExpired(subject, subscription) {
      return !!get('SELECT 1 FROM expired_membership_attempts WHERE subject=? AND subscription=?', subject, subscription)
    },
    async getMember(subject) {
      return get('SELECT * FROM members WHERE subject=?', subject) || null
    },
    async getMemberByCustomer(customer) {
      return get('SELECT * FROM members WHERE customer=?', customer) || null
    },
    async getApprovedStates(subject) {
      return all('SELECT * FROM approved_states WHERE subject=? ORDER BY state', subject)
    },
    async hasReceipt(eventId) {
      return Boolean(get('SELECT 1 FROM receipts WHERE event=?', eventId))
    },
    async recordConsentAtomic({
      consentRef, subject, approvedStates, exactWording, terms,
      monthlyCents, nextRenewalAt, consentedAt, action, price
    }) {
      return atomicSqlite(db, () => {
        const row = get('SELECT * FROM members WHERE subject=?', subject)
        if (!row || row.subscription || row.status || row.attempt) fail(409)
        run(
          'INSERT INTO consent_records(consent_ref,subject,approved_states,exact_wording,terms,monthly_cents,currency,cadence,next_renewal_at,consented_at,action) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
          consentRef, subject, approvedStates, exactWording, terms,
          monthlyCents, 'usd', 'month', nextRenewalAt, consentedAt, action
        )
        run(
          'UPDATE members SET consent_states=?, terms=?, consent_at=?, consent_ref=?, price=?, monthly_cents=?, version=version+1 WHERE subject=?',
          approvedStates, terms, consentedAt, consentRef, price, monthlyCents, subject
        )
        return { ok: true }
      })
    },
    async reserveCheckoutAttempt({ subject, attempt, now, expires, expectedSnapshot }) {
      return atomicSqlite(db, () => {
        const row = get('SELECT * FROM members WHERE subject=?', subject)
        if (!row || row.subscription || row.status || memberSnapshot(row) !== expectedSnapshot) fail(409)
        if (!row.attempt) {
          if (row.eligibility_until <= expires) fail(403)
          run(
            'UPDATE members SET attempt=?, started=?, expires=?, reserved_consent=? WHERE subject=?',
            attempt, now, expires, expectedSnapshot, subject
          )
        }
        const reserved = get('SELECT * FROM members WHERE subject=?', subject)
        if (!reserved || reserved.reserved_consent !== expectedSnapshot || reserved.expires <= now || reserved.eligibility_until < reserved.expires) {
          fail(409)
        }
        return reserved
      })
    },
    async recordUnexpectedSubscription({ eventId, receivedAt, subject }) {
      return atomicSqlite(db, () => {
        if (get('SELECT 1 FROM receipts WHERE event=?', eventId)) return { duplicate: true }
        run('INSERT INTO receipts VALUES (?,?)', eventId, receivedAt)
        run('INSERT INTO reviews VALUES (?,?,?)', eventId, subject, 'unexpected_subscription')
        return { duplicate: false }
      })
    },
    async applyWebhookAtomic({
      eventId, receivedAt, subject, expectedVersion, expectedCustomer,
      expectedAttempt, expectedPrice, expectedMonthlyCents,
      subscription, status, cancelAt, updateSub, reviewReason
    }) {
      return atomicSqlite(db, () => {
        if (get('SELECT 1 FROM receipts WHERE event=?', eventId)) return { duplicate: true }
        const row = get('SELECT * FROM members WHERE subject=?', subject)
        if (!row || row.version !== expectedVersion || row.customer !== expectedCustomer ||
            row.attempt !== expectedAttempt || row.price !== expectedPrice || row.monthly_cents !== expectedMonthlyCents) {
          fail(503)
        }
        run('INSERT INTO receipts VALUES (?,?)', eventId, receivedAt)
        if (updateSub && status==='incomplete_expired') {
          if (!row.attempt || row.paid_once || row.founding_ended ||
              (row.subscription && row.subscription!==subscription) ||
              (row.status && row.status!=='incomplete')) fail(409)
          run('INSERT INTO expired_membership_attempts VALUES (?,?,?,?)', subscription,subject,row.attempt,row.consent_ref)
          run(`UPDATE members SET subscription=NULL,status=NULL,cancel_at=NULL,attempt=NULL,
              started=NULL,expires=NULL,reserved_consent=NULL,consent_ref='',consent_at=0,
              consent_states='',terms='',price='pending',version=version+1 WHERE subject=?`,subject)
        } else if (updateSub) {
          if (status==='active') run('UPDATE members SET paid_once=1 WHERE subject=?',subject)
          if (status==='canceled' && row.paid_once) run('UPDATE members SET founding_ended=1 WHERE subject=?',subject)
          run(
            'UPDATE members SET subscription=?, status=?, cancel_at=?, version=version+1 WHERE subject=?',
            subscription, status, cancelAt ?? null, subject
          )
        } else {
          run("UPDATE members SET status='review', version=version+1 WHERE subject=?", subject)
        }
        run('INSERT INTO reviews VALUES (?,?,?)', eventId, subject, reviewReason)
        return { duplicate: false }
      })
    },
    async insertStateChangeAtomic({ id, subject, currentStates, requestedStates, proposedMonthlyCents, requestedAt, note }) {
      return atomicSqlite(db, () => {
        run(
          "INSERT INTO state_change_requests(id,subject,current_states,requested_states,proposed_monthly_cents,status,requested_at,note) VALUES (?,?,?,?,?,'pending_review',?,?)",
          id, subject, currentStates, requestedStates, proposedMonthlyCents, requestedAt, note
        )
        run('INSERT INTO reviews VALUES (?,?,?)', 'state_change:' + id, subject, 'state_change_requested')
        return { ok: true }
      })
    },
    async insertManualCancelAtomic({ id, subject, subscription, channel, requestedAt, effectiveTargetAt }) {
      return atomicSqlite(db, () => {
        run(
          "INSERT INTO manual_cancel_requests(id,subject,subscription,channel,requested_at,effective_target_at,status) VALUES (?,?,?,?,?,?,'received')",
          id, subject, subscription, channel, requestedAt, effectiveTargetAt ?? null
        )
        run('INSERT INTO reviews VALUES (?,?,?)', 'manual_cancel:' + id, subject, 'manual_cancel_requested')
        return { ok: true }
      })
    },
    async insertNotification({ id, subject, kind, channel, status, sentAt }) {
      run(
        'INSERT INTO notifications(id,subject,kind,channel,status,sent_at) VALUES (?,?,?,?,?,?)',
        id, subject, kind, channel, status, sentAt
      )
    },
    async listStateChanges(subject) {
      return all(
        'SELECT id, current_states, requested_states, proposed_monthly_cents, status, requested_at FROM state_change_requests WHERE subject=? ORDER BY requested_at DESC LIMIT 10',
        subject
      )
    },
    async listManualCancels(subject) {
      return all(
        'SELECT id, channel, requested_at, effective_target_at, status FROM manual_cancel_requests WHERE subject=? ORDER BY requested_at DESC LIMIT 10',
        subject
      )
    },
    async listNotifications(subject) {
      return all(
        'SELECT id, kind, channel, status, sent_at FROM notifications WHERE subject=? ORDER BY sent_at DESC LIMIT 10',
        subject
      )
    },
    async listActiveMembers() {
      return all("SELECT * FROM members WHERE status='active'")
    }
  }
}

export function createSupabaseStore({ url, serviceRoleKey, transport = fetch }) {
  const base = String(url || '').replace(/\/+$/, '')
  const key = String(serviceRoleKey || '').trim()
  if (!/^https:\/\/[a-z0-9.-]+/.test(base) || !key) {
    throw new Error('Supabase store requires valid SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY')
  }

  async function rest(path, { method = 'GET', query = '', body, prefer } = {}) {
    const headers = {
      apikey: key,
      Authorization: 'Bearer ' + key,
      'Content-Type': 'application/json'
    }
    if (prefer) headers.Prefer = prefer
    const res = await transport(`${base}/rest/v1/${path}${query ? '?' + query : ''}`, {
      method,
      headers,
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
      body: body !== undefined ? JSON.stringify(body) : undefined
    })
    if (!res.ok) {
      const errText = await res.text().catch(() => '')
      fail(503, `Supabase REST ${path} failed (${res.status}): ${errText.slice(0, 160)}`)
    }
    if (res.status === 204) return null
    const text = await res.text()
    return text ? JSON.parse(text) : null
  }

  async function rpc(fnName, params) {
    const data = await rest('rpc/' + fnName, { method: 'POST', body: params })
    if (data && data.ok === false) {
      fail(data.status || 503, `RPC ${fnName} rejected`)
    }
    return data
  }

  return {
    kind: 'supabase',
    async wasExpired(subject, subscription) {
      const rows=await rest('wccm_mlo_expired_attempts', {
        query: 'select=subscription&subject=eq.'+encodeURIComponent(subject)+'&subscription=eq.'+encodeURIComponent(subscription)+'&limit=1'
      })
      return rows.length>0
    },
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
    async hasReceipt(eventId) {
      const rows = await rest('wccm_mlo_receipts', { query: `select=event&event=eq.${encodeURIComponent(eventId)}&limit=1` })
      return Boolean(rows && rows.length > 0)
    },
    async recordConsentAtomic({
      consentRef, subject, approvedStates, exactWording, terms,
      monthlyCents, nextRenewalAt, consentedAt, action, price
    }) {
      return rpc('wccm_mlo_record_consent', {
        p_consent_ref: consentRef,
        p_subject: subject,
        p_approved_states: approvedStates,
        p_exact_wording: exactWording,
        p_terms: terms,
        p_monthly_cents: monthlyCents,
        p_next_renewal_at: nextRenewalAt,
        p_consented_at: consentedAt,
        p_action: action,
        p_price: price
      })
    },
    async reserveCheckoutAttempt({ subject, attempt, now, expires, expectedSnapshot }) {
      const data = await rpc('wccm_mlo_reserve_checkout', {
        p_subject: subject,
        p_attempt: attempt,
        p_now: now,
        p_expires: expires,
        p_expected_snapshot: expectedSnapshot
      })
      return data.member
    },
    async recordUnexpectedSubscription({ eventId, receivedAt, subject }) {
      return rpc('wccm_mlo_record_unexpected_sub', {
        p_event: eventId,
        p_received: receivedAt,
        p_subject: subject
      })
    },
    async applyWebhookAtomic({
      eventId, receivedAt, subject, expectedVersion, expectedCustomer,
      expectedAttempt, expectedPrice, expectedMonthlyCents,
      subscription, status, cancelAt, updateSub, reviewReason
    }) {
      return rpc('wccm_mlo_apply_webhook', {
        p_event: eventId,
        p_received: receivedAt,
        p_subject: subject,
        p_expected_version: expectedVersion,
        p_expected_customer: expectedCustomer,
        p_expected_attempt: expectedAttempt,
        p_expected_price: expectedPrice,
        p_expected_monthly_cents: expectedMonthlyCents,
        p_subscription: subscription,
        p_status: status,
        p_cancel_at: cancelAt ?? null,
        p_update_sub: updateSub,
        p_review_reason: reviewReason
      })
    },
    async insertStateChangeAtomic({ id, subject, currentStates, requestedStates, proposedMonthlyCents, requestedAt, note }) {
      return rpc('wccm_mlo_request_state_change', {
        p_id: id,
        p_subject: subject,
        p_current_states: currentStates,
        p_requested_states: requestedStates,
        p_proposed_monthly_cents: proposedMonthlyCents,
        p_requested_at: requestedAt,
        p_note: note
      })
    },
    async insertManualCancelAtomic({ id, subject, subscription, channel, requestedAt, effectiveTargetAt }) {
      return rpc('wccm_mlo_request_manual_cancel', {
        p_id: id,
        p_subject: subject,
        p_subscription: subscription,
        p_channel: channel,
        p_requested_at: requestedAt,
        p_effective_target_at: effectiveTargetAt ?? null
      })
    },
    async insertNotification({ id, subject, kind, channel, status, sentAt }) {
      await rest('wccm_mlo_notifications', {
        method: 'POST',
        prefer: 'return=minimal',
        body: { id, subject, kind, channel, status, sent_at: sentAt }
      })
    },
    async listStateChanges(subject) {
      return (await rest('wccm_mlo_state_change_requests', {
        query: `select=id,current_states,requested_states,proposed_monthly_cents,status,requested_at&subject=eq.${encodeURIComponent(subject)}&order=requested_at.desc&limit=10`
      })) || []
    },
    async listManualCancels(subject) {
      return (await rest('wccm_mlo_manual_cancel_requests', {
        query: `select=id,channel,requested_at,effective_target_at,status&subject=eq.${encodeURIComponent(subject)}&order=requested_at.desc&limit=10`
      })) || []
    },
    async listNotifications(subject) {
      return (await rest('wccm_mlo_notifications', {
        query: `select=id,kind,channel,status,sent_at&subject=eq.${encodeURIComponent(subject)}&order=sent_at.desc&limit=10`
      })) || []
    },
    async listActiveMembers() {
      return (await rest('wccm_mlo_members', { query: 'status=eq.active' })) || []
    }
  }
}
