/**
 * SUBAI Gmail Email Notification Service
 *
 * Calls the Vercel Serverless Gmail SMTP endpoint (/api/send-email) so:
 *  1. Company inquiries & manual payment submissions are delivered to BOTH
 *     Firestore (in-system) AND the Developer's Gmail account.
 *  2. Developer replies & subscription approvals/rejections are delivered to
 *     BOTH Firestore (in-system notifications) AND the Company's Gmail account.
 */

const EMAIL_ENDPOINT = '/api/send-email';

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function wrapBrandedEmail({ badge, title, bodyHtml, footerNote }) {
  return `
    <div style="font-family:'Segoe UI',Arial,sans-serif;background:#F8FAFC;padding:28px 16px;color:#0F172A;">
      <div style="max-width:580px;margin:0 auto;background:#FFFFFF;border:1px solid #E2E8F0;border-radius:14px;overflow:hidden;box-shadow:0 6px 20px rgba(15,23,42,0.06);">
        <div style="background:linear-gradient(135deg,#0F172A 0%,#1E3A8A 60%,#1E5ADB 100%);padding:22px 24px;color:#FFFFFF;">
          <div style="display:inline-block;font-size:10.5px;font-weight:800;letter-spacing:0.08em;text-transform:uppercase;background:rgba(56,189,248,0.22);border:1px solid rgba(125,211,252,0.4);color:#BAE6FD;padding:3px 10px;border-radius:999px;">
            ${escapeHtml(badge)}
          </div>
          <h2 style="margin:10px 0 0;font-size:20px;font-weight:800;line-height:1.25;">${escapeHtml(title)}</h2>
        </div>
        <div style="padding:22px 24px;font-size:14px;line-height:1.6;color:#334155;">
          ${bodyHtml}
        </div>
        <div style="padding:14px 24px;background:#F8FAFC;border-top:1px solid #E2E8F0;font-size:11.5px;color:#64748B;">
          ${escapeHtml(footerNote || 'SUBAI Workforce Monitoring • Automated System Provider Notification')}
        </div>
      </div>
    </div>
  `;
}

export async function dispatchGmailNotification(payload) {
  if (!payload?.to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(payload.to).trim())) {
    return { ok: false, sent: false, skipped: true, reason: 'Invalid or missing recipient email' };
  }
  try {
    const res = await fetch(EMAIL_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    return {
      ok: Boolean(data?.ok),
      sent: Boolean(data?.sent),
      notConfigured: Boolean(data?.notConfigured),
      error: data?.error || data?.message || '',
    };
  } catch (err) {
    return {
      ok: false,
      sent: false,
      error: err?.message || 'Could not reach email service.',
    };
  }
}

/**
 * 1. Notify Developer Gmail when a company submits an inquiry or renewal request
 */
export async function notifyDeveloperOfInquiry({
  developerEmail,
  companyName,
  contactName,
  contactEmail,
  contactPhone,
  type,
  requestedPlan,
  message,
  source,
}) {
  if (!developerEmail) return { ok: false, sent: false, skipped: true };
  const subject = `[SUBAI Inquiry] ${type || 'Subscription Inquiry'} — ${companyName || contactName || 'Client'}`;
  const bodyHtml = `
    <p style="margin:0 0 14px;">A new inquiry has been submitted through <strong>${escapeHtml(source || 'SUBAI Portal')}</strong> and logged in your System Admin Portal:</p>
    <table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:16px;">
      <tr><td style="padding:7px 10px;background:#F8FAFC;border:1px solid #E2E8F0;font-weight:700;width:36%;">Company</td><td style="padding:7px 10px;border:1px solid #E2E8F0;">${escapeHtml(companyName || 'Prospective Company')}</td></tr>
      <tr><td style="padding:7px 10px;background:#F8FAFC;border:1px solid #E2E8F0;font-weight:700;">Contact Person</td><td style="padding:7px 10px;border:1px solid #E2E8F0;">${escapeHtml(contactName || '—')}</td></tr>
      <tr><td style="padding:7px 10px;background:#F8FAFC;border:1px solid #E2E8F0;font-weight:700;">Company Email</td><td style="padding:7px 10px;border:1px solid #E2E8F0;">${escapeHtml(contactEmail || '—')}</td></tr>
      ${contactPhone ? `<tr><td style="padding:7px 10px;background:#F8FAFC;border:1px solid #E2E8F0;font-weight:700;">Phone</td><td style="padding:7px 10px;border:1px solid #E2E8F0;">${escapeHtml(contactPhone)}</td></tr>` : ''}
      <tr><td style="padding:7px 10px;background:#F8FAFC;border:1px solid #E2E8F0;font-weight:700;">Inquiry Type</td><td style="padding:7px 10px;border:1px solid #E2E8F0;">${escapeHtml(type || 'Subscription Inquiry')}</td></tr>
      ${requestedPlan ? `<tr><td style="padding:7px 10px;background:#F8FAFC;border:1px solid #E2E8F0;font-weight:700;">Plan</td><td style="padding:7px 10px;border:1px solid #E2E8F0;">${escapeHtml(requestedPlan)}</td></tr>` : ''}
    </table>
    <div style="padding:14px 16px;background:#EFF6FF;border:1px solid #BFDBFE;border-radius:10px;color:#0F172A;">
      <div style="font-size:11px;font-weight:800;color:#1D4ED8;text-transform:uppercase;margin-bottom:5px;">Message</div>
      <div style="white-space:pre-wrap;">${escapeHtml(message || '')}</div>
    </div>
    <p style="margin:16px 0 0;font-size:12.5px;color:#64748B;">You can reply directly to this email or respond from the <strong>System Admin Portal → Inquiries &amp; Renewals</strong> tab.</p>
  `;

  return dispatchGmailNotification({
    to: developerEmail,
    replyTo: contactEmail || '',
    senderName: 'SUBAI System Notifications',
    subject,
    text: `New ${type || 'Inquiry'} from ${companyName || contactName} (${contactEmail || 'N/A'}): ${message}`,
    html: wrapBrandedEmail({
      badge: 'New Customer Inquiry',
      title: `${type || 'Subscription Inquiry'} from ${companyName || contactName || 'Client'}`,
      bodyHtml,
    }),
  });
}

/**
 * 2. Notify Developer Gmail when a Company Owner uploads a manual subscription payment receipt
 */
export async function notifyDeveloperOfPaymentSubmission({
  developerEmail,
  companyName,
  ownerName,
  ownerEmail,
  planName,
  billingAmount,
  paymentMethodName,
  paymentReferenceNo,
  transactionRefNo,
  requestType,
}) {
  if (!developerEmail) return { ok: false, sent: false, skipped: true };
  const amountStr = `₱${Number(billingAmount || 0).toLocaleString('en-PH')}`;
  const subject = `[SUBAI Payment Verification] ${companyName} — ${planName} (${amountStr})`;
  const bodyHtml = `
    <p style="margin:0 0 14px;">A company owner submitted a manual subscription payment receipt requiring your verification in the <strong>System Admin Portal</strong>:</p>
    <table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:14px;">
      <tr><td style="padding:7px 10px;background:#F8FAFC;border:1px solid #E2E8F0;font-weight:700;width:38%;">Company</td><td style="padding:7px 10px;border:1px solid #E2E8F0;">${escapeHtml(companyName)}</td></tr>
      <tr><td style="padding:7px 10px;background:#F8FAFC;border:1px solid #E2E8F0;font-weight:700;">Owner / Contact</td><td style="padding:7px 10px;border:1px solid #E2E8F0;">${escapeHtml(ownerName || '—')} (${escapeHtml(ownerEmail || '—')})</td></tr>
      <tr><td style="padding:7px 10px;background:#F8FAFC;border:1px solid #E2E8F0;font-weight:700;">Request &amp; Plan</td><td style="padding:7px 10px;border:1px solid #E2E8F0;">${escapeHtml(requestType || 'Renewal')} — <strong>${escapeHtml(planName)}</strong></td></tr>
      <tr><td style="padding:7px 10px;background:#F8FAFC;border:1px solid #E2E8F0;font-weight:700;">Billing Amount</td><td style="padding:7px 10px;border:1px solid #E2E8F0;font-weight:800;color:#059669;">${escapeHtml(amountStr)}</td></tr>
      <tr><td style="padding:7px 10px;background:#F8FAFC;border:1px solid #E2E8F0;font-weight:700;">Payment Method</td><td style="padding:7px 10px;border:1px solid #E2E8F0;">${escapeHtml(paymentMethodName || 'Manual')}</td></tr>
      <tr><td style="padding:7px 10px;background:#F8FAFC;border:1px solid #E2E8F0;font-weight:700;">Payment Ref #</td><td style="padding:7px 10px;border:1px solid #E2E8F0;font-family:monospace;">${escapeHtml(paymentReferenceNo || '—')}</td></tr>
      <tr><td style="padding:7px 10px;background:#F8FAFC;border:1px solid #E2E8F0;font-weight:700;">Transaction Ref #</td><td style="padding:7px 10px;border:1px solid #E2E8F0;font-family:monospace;font-weight:700;">${escapeHtml(transactionRefNo || '—')}</td></tr>
    </table>
    <p style="margin:0;font-size:12.5px;color:#64748B;">Open <strong>System Admin Portal → Subscription Payments</strong> to view the uploaded receipt and approve or reject the payment.</p>
  `;

  return dispatchGmailNotification({
    to: developerEmail,
    replyTo: ownerEmail || '',
    senderName: 'SUBAI Billing Alerts',
    subject,
    text: `Payment submission from ${companyName}: ${planName} (${amountStr}) via ${paymentMethodName}. TxRef: ${transactionRefNo}.`,
    html: wrapBrandedEmail({
      badge: 'Pending Manual Verification',
      title: `Payment Receipt Submitted — ${companyName}`,
      bodyHtml,
    }),
  });
}

/**
 * 3. Notify Company Gmail when the Developer replies to or updates an inquiry
 */
export async function notifyCompanyOfInquiryReply({
  companyEmail,
  developerEmail,
  companyName,
  contactName,
  inquiryType,
  replyMessage,
  status,
}) {
  if (!companyEmail) return { ok: false, sent: false, skipped: true };
  const subject = `[SUBAI Support Reply] ${inquiryType || 'Your Inquiry'} — ${status || 'Updated'}`;
  const bodyHtml = `
    <p style="margin:0 0 12px;">Hello <strong>${escapeHtml(contactName || companyName || 'Valued Client')}</strong>,</p>
    <p style="margin:0 0 14px;">The <strong>SUBAI System Provider</strong> has responded to your <strong>${escapeHtml(inquiryType || 'Subscription Inquiry')}</strong> (Status: <strong>${escapeHtml(status || 'Contacted')}</strong>):</p>
    <div style="padding:14px 16px;background:#F0FDF4;border:1px solid #86EFAC;border-radius:10px;color:#0F172A;margin-bottom:14px;">
      <div style="font-size:11px;font-weight:800;color:#166534;text-transform:uppercase;margin-bottom:5px;">System Provider Reply</div>
      <div style="white-space:pre-wrap;">${escapeHtml(replyMessage)}</div>
    </div>
    <p style="margin:0;font-size:12.5px;color:#64748B;">You can also view this update anytime in your <strong>Company Admin Portal → Subscription &amp; Support</strong> page, or reply directly to this email.</p>
  `;

  return dispatchGmailNotification({
    to: companyEmail,
    replyTo: developerEmail || '',
    senderName: 'SUBAI System Provider',
    subject,
    text: `Hello ${contactName || companyName}, SUBAI System Provider replied to your ${inquiryType || 'inquiry'} (${status}): ${replyMessage}`,
    html: wrapBrandedEmail({
      badge: `Inquiry ${status || 'Updated'}`,
      title: 'Response from SUBAI System Provider',
      bodyHtml,
    }),
  });
}

/**
 * 4. Notify Company Gmail when the Developer approves, rejects, or requests a new receipt
 */
export async function notifyCompanyOfPaymentDecision({
  companyEmail,
  developerEmail,
  companyName,
  planName,
  billingAmount,
  decision, // 'approved' | 'rejected' | 'reupload'
  startDate,
  expirationDate,
  maxEmployees,
  reason,
  paymentReferenceNo,
  transactionRefNo,
}) {
  if (!companyEmail) return { ok: false, sent: false, skipped: true };
  const amountStr = `₱${Number(billingAmount || 0).toLocaleString('en-PH')}`;

  if (decision === 'approved') {
    const subject = `[SUBAI Subscription Activated] ${planName} — ${companyName}`;
    const bodyHtml = `
      <p style="margin:0 0 12px;">Hello <strong>${escapeHtml(companyName)}</strong>,</p>
      <p style="margin:0 0 14px;">Great news! Your manual subscription payment has been <strong>verified and approved</strong> by the SUBAI System Provider. Your subscription is now active:</p>
      <table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:14px;">
        <tr><td style="padding:7px 10px;background:#F8FAFC;border:1px solid #E2E8F0;font-weight:700;width:38%;">Plan</td><td style="padding:7px 10px;border:1px solid #E2E8F0;font-weight:800;color:#1E5ADB;">${escapeHtml(planName)}</td></tr>
        <tr><td style="padding:7px 10px;background:#F8FAFC;border:1px solid #E2E8F0;font-weight:700;">Amount Paid</td><td style="padding:7px 10px;border:1px solid #E2E8F0;font-weight:800;color:#059669;">${escapeHtml(amountStr)} (Paid)</td></tr>
        <tr><td style="padding:7px 10px;background:#F8FAFC;border:1px solid #E2E8F0;font-weight:700;">Start Date</td><td style="padding:7px 10px;border:1px solid #E2E8F0;">${escapeHtml(startDate || '—')}</td></tr>
        <tr><td style="padding:7px 10px;background:#F8FAFC;border:1px solid #E2E8F0;font-weight:700;">Expiration Date</td><td style="padding:7px 10px;border:1px solid #E2E8F0;font-weight:700;">${escapeHtml(expirationDate || '—')}</td></tr>
        <tr><td style="padding:7px 10px;background:#F8FAFC;border:1px solid #E2E8F0;font-weight:700;">Employee Capacity</td><td style="padding:7px 10px;border:1px solid #E2E8F0;">Up to ${escapeHtml(String(maxEmployees || 50))} monitored employees</td></tr>
        <tr><td style="padding:7px 10px;background:#F8FAFC;border:1px solid #E2E8F0;font-weight:700;">Reference #</td><td style="padding:7px 10px;border:1px solid #E2E8F0;font-family:monospace;">${escapeHtml(paymentReferenceNo || transactionRefNo || '—')}</td></tr>
      </table>
      <p style="margin:0;font-size:12.5px;color:#64748B;">Thank you for subscribing to SUBAI Workforce Monitoring!</p>
    `;
    return dispatchGmailNotification({
      to: companyEmail,
      replyTo: developerEmail || '',
      senderName: 'SUBAI System Provider',
      subject,
      text: `Your SUBAI ${planName} payment (${amountStr}) has been approved. Active from ${startDate} to ${expirationDate}.`,
      html: wrapBrandedEmail({
        badge: 'Payment Approved • Active',
        title: `Subscription Activated — ${planName}`,
        bodyHtml,
      }),
    });
  }

  const isReject = decision === 'rejected';
  const subject = isReject
    ? `[SUBAI Payment Rejected] ${planName} — ${companyName}`
    : `[SUBAI Action Required] New Payment Receipt Requested — ${companyName}`;
  const bodyHtml = `
    <p style="margin:0 0 12px;">Hello <strong>${escapeHtml(companyName)}</strong>,</p>
    <p style="margin:0 0 14px;">${
      isReject
        ? `Your manual payment submission for <strong>${escapeHtml(planName)}</strong> (${escapeHtml(amountStr)}, Ref: ${escapeHtml(transactionRefNo || paymentReferenceNo || '—')}) could not be verified and was <strong>rejected</strong>.`
        : `The SUBAI System Provider has requested a <strong>new payment receipt</strong> for your <strong>${escapeHtml(planName)}</strong> submission (Ref: ${escapeHtml(transactionRefNo || paymentReferenceNo || '—')}).`
    }</p>
    <div style="padding:14px 16px;background:${isReject ? '#FEF2F2' : '#F5F3FF'};border:1px solid ${isReject ? '#FECACA' : '#DDD6FE'};border-radius:10px;color:#0F172A;margin-bottom:14px;">
      <div style="font-size:11px;font-weight:800;color:${isReject ? '#DC2626' : '#6D28D9'};text-transform:uppercase;margin-bottom:4px;">${isReject ? 'Rejection Reason' : 'System Provider Note'}</div>
      <div style="white-space:pre-wrap;">${escapeHtml(reason || '')}</div>
    </div>
    <p style="margin:0;font-size:12.5px;color:#64748B;">Please log in to your <strong>Company Admin Portal → Subscription &amp; Support</strong> page to upload an updated receipt or contact support.</p>
  `;

  return dispatchGmailNotification({
    to: companyEmail,
    replyTo: developerEmail || '',
    senderName: 'SUBAI System Provider',
    subject,
    text: `${isReject ? 'Payment Rejected' : 'New Receipt Requested'} for ${planName}: ${reason}`,
    html: wrapBrandedEmail({
      badge: isReject ? 'Payment Rejected' : 'New Receipt Requested',
      title: isReject ? 'Subscription Payment Could Not Be Verified' : 'Please Upload a New Payment Receipt',
      bodyHtml,
    }),
  });
}

export async function sendTestProviderEmail({ toEmail }) {
  return dispatchGmailNotification({
    to: toEmail,
    replyTo: toEmail,
    senderName: 'SUBAI System Provider',
    subject: '[SUBAI Test] Gmail Notification Integration Active',
    text: 'Your SUBAI System Provider Gmail integration is working! Inquiries will now be delivered to this inbox, and replies/approvals will notify company Gmail accounts.',
    html: wrapBrandedEmail({
      badge: 'Gmail Connected',
      title: 'SUBAI Gmail Notification Test Successful',
      bodyHtml:
        '<p style="margin:0;">Your <strong>SUBAI System Provider</strong> Gmail SMTP connection is working properly. Incoming customer inquiries and payment submissions will now be delivered to this inbox, and your replies or payment approvals will automatically email each company&apos;s Gmail account.</p>',
    }),
  });
}

export async function fetchGmailInboxInquiries() {
  try {
    const res = await fetch('/api/sync-gmail-inquiries', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const data = await res.json().catch(() => ({}));
    return {
      ok: Boolean(data?.ok),
      notConfigured: Boolean(data?.notConfigured),
      mailbox: data?.mailbox || '',
      emails: Array.isArray(data?.emails) ? data.emails : [],
      error: data?.error || data?.message || '',
    };
  } catch (err) {
    return {
      ok: false,
      emails: [],
      error: err?.message || 'Could not reach Gmail inbox sync endpoint.',
    };
  }
}

