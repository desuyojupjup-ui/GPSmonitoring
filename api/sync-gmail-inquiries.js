import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';

/**
 * Vercel Serverless Function: POST /api/sync-gmail-inquiries
 *
 * Connects to the Developer's Gmail inbox via IMAP (imap.gmail.com:993) using
 * GMAIL_USER and GMAIL_APP_PASSWORD, reads recent incoming emails, filters out
 * automated system mailers & self-sent [SUBAI ...] alerts, and returns clean
 * inquiry objects ready to be imported into Firestore `customer_inquiries`.
 */
const IGNORED_SENDER_PATTERNS = [
  /no-?reply@/i,
  /noreply@/i,
  /mailer-daemon@/i,
  /postmaster@/i,
  /@accounts\.google\.com$/i,
  /@google\.com$/i,
  /@vercel\.com$/i,
  /@github\.com$/i,
  /@firebase\.com$/i,
  /notifications@/i,
];

function stripQuotedReply(text) {
  const clean = String(text || '').replace(/\r\n/g, '\n').trim();
  const lines = clean.split('\n');
  const kept = [];
  for (const line of lines) {
    if (/^On .+ wrote:$/i.test(line.trim())) break;
    if (/^-{2,}\s*Forwarded message/i.test(line.trim())) break;
    if (line.trim().startsWith('>')) continue;
    kept.push(line);
  }
  return kept.join('\n').trim().slice(0, 1200);
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const gmailUser = (process.env.GMAIL_USER || '').trim();
  const gmailPass = (process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '').trim();

  if (!gmailUser || !gmailPass) {
    return res.status(200).json({
      ok: false,
      notConfigured: true,
      emails: [],
      message: 'Gmail IMAP is not configured. Set GMAIL_USER and GMAIL_APP_PASSWORD in environment variables.',
    });
  }

  const client = new ImapFlow({
    host: 'imap.gmail.com',
    port: 993,
    secure: true,
    auth: {
      user: gmailUser,
      pass: gmailPass,
    },
    logger: false,
  });

  try {
    await client.connect();
    const lock = await client.getMailboxLock('INBOX');
    const results = [];

    try {
      const total = client.mailbox?.exists || 0;
      if (total > 0) {
        const startSeq = Math.max(1, total - 24); // Latest 25 inbox messages
        const range = `${startSeq}:${total}`;

        for await (const msg of client.fetch(range, { uid: true, envelope: true, source: true })) {
          try {
            const parsed = await simpleParser(msg.source);
            const fromObj = parsed.from?.value?.[0] || {};
            const fromEmail = String(fromObj.address || '').trim().toLowerCase();
            const fromName = String(fromObj.name || '').trim() || fromEmail.split('@')[0] || 'Gmail Sender';
            const subject = String(parsed.subject || '(No Subject)').trim();

            if (!fromEmail) continue;
            // Skip self-sent emails and automated system alerts
            if (fromEmail === gmailUser.toLowerCase()) continue;
            if (/^\[SUBAI\s/i.test(subject)) continue;
            if (IGNORED_SENDER_PATTERNS.some((rx) => rx.test(fromEmail))) continue;

            const bodyText = stripQuotedReply(parsed.text || '');
            const gmailMessageId = String(parsed.messageId || `gmail_uid_${msg.uid}`).trim();
            const dateMs = parsed.date ? parsed.date.getTime() : Date.now();

            results.push({
              gmailMessageId,
              uid: msg.uid,
              fromName,
              fromEmail,
              subject,
              message: bodyText ? `${subject}\n\n${bodyText}` : subject,
              snippet: bodyText || subject,
              dateMs,
            });
          } catch (_) {
            // Skip malformed individual message
          }
        }
      }
    } finally {
      lock.release();
    }

    await client.logout().catch(() => {});

    // Newest first
    results.sort((a, b) => (b.dateMs || 0) - (a.dateMs || 0));

    return res.status(200).json({
      ok: true,
      mailbox: gmailUser,
      count: results.length,
      emails: results,
    });
  } catch (err) {
    console.error('[/api/sync-gmail-inquiries] Gmail IMAP error:', err);
    try { await client.logout(); } catch (_) {}
    return res.status(500).json({
      ok: false,
      emails: [],
      error: err?.message || 'Failed to sync Gmail inbox.',
    });
  }
}

