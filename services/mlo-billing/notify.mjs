// Zero-dependency notification dispatcher for WCCM MLO Membership lifecycle events.
// Supports Resend API (existing zero-cost tier) or generic webhook relay, and always
// records an auditable status without ever including borrower data, loan files, or card numbers.

export const SUPPORT_EMAIL = 'westccmortgage@gmail.com'

function buildTemplate(event) {
  const effective = event.effectiveAt
    ? new Date(event.effectiveAt * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
    : 'end of current paid period'
  switch (event.kind) {
    case 'subscription_activated':
      return {
        subject: 'WCCM MLO Membership — Confirmation & Cancellation Instructions',
        text: [
          'Your WCCM MLO Professional Membership is active.',
          `Approved states: ${event.states || 'see private portal'}`,
          `Monthly amount: USD ${event.monthlyUsd || '—'}`,
          '',
          'How to cancel before renewal:',
          '1) Use Manage membership -> Cancel subscription in the private billing portal, or',
          `2) Email ${SUPPORT_EMAIL} with subject "Cancel MLO membership" from your registered address.`,
          '',
          'Do not include loan files, borrower data, bank details, or card numbers in email.'
        ].join('\n')
      }
    case 'subscription_cancel_scheduled':
      return {
        subject: 'WCCM MLO Membership — Cancellation Scheduled',
        text: [
          'Your WCCM MLO Professional Membership renewal has been stopped.',
          `Effective end date: ${effective}`,
          'Access continues through the end of the paid period subject to continuing legal eligibility.'
        ].join('\n')
      }
    case 'subscription_canceled':
      return {
        subject: 'WCCM MLO Membership — Cancellation Confirmed',
        text: [
          'Your WCCM MLO Professional Membership is now canceled.',
          `Effective date: ${effective}`,
          'No further monthly membership charges will occur.'
        ].join('\n')
      }
    case 'manual_cancel_received':
      return {
        subject: 'WCCM MLO Membership — Manual Cancellation Request Received',
        text: [
          `We received your manual cancellation request (${event.requestId || 'recorded'}).`,
          `Receipt timestamp: ${new Date((event.receivedAt || Math.floor(Date.now() / 1000)) * 1000).toISOString()}`,
          `Target effective date: ${effective}`,
          `Support: ${SUPPORT_EMAIL}`
        ].join('\n')
      }
    case 'state_change_requested':
      return {
        subject: 'WCCM MLO Membership — State-Change Review Queued',
        text: [
          `Your state-change review request (${event.requestId || 'recorded'}) was queued without altering your active membership.`,
          `Requested states: ${event.states || 'see portal'}`,
          'Changes take effect only after eligibility review, fresh consent, and renewal reconciliation without proration.'
        ].join('\n')
      }
    default:
      return {
        subject: 'WCCM MLO Membership Notice',
        text: `Membership event recorded: ${event.kind}. Support: ${SUPPORT_EMAIL}`
      }
  }
}

export function createNotifier(env = {}, transport = fetch) {
  return async function notify(event) {
    const tpl = buildTemplate(event)
    const opsRecipient = env.SUPPORT_EMAIL || SUPPORT_EMAIL
    const resendKey = String(env.RESEND_API_KEY || '').trim()
    const fromAddr = String(env.NOTIFY_FROM || 'WCCM Membership <no-reply@westcoastcapitalmortgage.com>').trim()
    const webhookUrl = String(env.NOTIFY_WEBHOOK_URL || '').trim()

    if (resendKey) {
      const res = await transport('https://api.resend.com/emails', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(6000),
        headers: {
          Authorization: 'Bearer ' + resendKey,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          from: fromAddr,
          to: [opsRecipient],
          subject: `[WCCM MLO] ${tpl.subject}`,
          text: `${tpl.text}\n\nMember ref: ${event.subject}`
        })
      })
      return { delivered: res.ok, channel: 'resend', status: res.ok ? 'sent' : `http_${res.status}` }
    }

    if (webhookUrl) {
      const res = await transport(webhookUrl, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(6000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'wccm_mlo_notice',
          kind: event.kind,
          subjectRef: event.subject,
          title: tpl.subject,
          body: tpl.text,
          opsRecipient
        })
      })
      return { delivered: res.ok, channel: 'webhook', status: res.ok ? 'sent' : `http_${res.status}` }
    }

    return { delivered: false, channel: 'audit_only', status: 'queued_no_transport' }
  }
}
