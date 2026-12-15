import nodemailer from 'nodemailer';

/**
 * Vercel Serverless Function: POST /api/send-email
 *
 * Sends real Gmail notifications using Nodemailer + Gmail SMTP (App Password).
 * Required environment variables in Vercel (and .env.local for local dev):
 *   GMAIL_USER         = your-developer-email@gmail.com
 *   GMAIL_APP_PASSWORD = 16-character Google App Password (no spaces)
 */
export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  const gmailUser = (process.env.GMAIL_USER || '').trim();
  const gmailPass = (process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '').trim();

  if (!gmailUser || !gmailPass) {
    return res.status(200).json({
      ok: false,
      sent: false,
      notConfigured: true,
      message:
        'Gmail SMTP is not configured yet. Set GMAIL_USER and GMAIL_APP_PASSWORD in Vercel Environment Variables.',
    });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const to = String(body.to || '').trim();
    const subject = String(body.subject || '').trim();
    const html = String(body.html || '').trim();
    const text = String(body.text || '').trim();
    const replyTo = String(body.replyTo || '').trim();
    const senderName = String(body.senderName || 'SUBAI System Provider').trim();

    if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
      return res.status(400).json({ ok: false, sent: false, error: 'Valid recipient email address is required.' });
    }
    if (!subject) {
      return res.status(400).json({ ok: false, sent: false, error: 'Email subject is required.' });
    }

    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: gmailUser,
        pass: gmailPass,
      },
    });

    const info = await transporter.sendMail({
      from: `"${senderName}" <${gmailUser}>`,
      to,
      replyTo: replyTo && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(replyTo) ? replyTo : gmailUser,
      subject,
      text: text || subject,
      html: html || `<p>${text || subject}</p>`,
    });

    return res.status(200).json({
      ok: true,
      sent: true,
      messageId: info.messageId || '',
      from: gmailUser,
      to,
    });
  } catch (err) {
    console.error('[/api/send-email] Gmail SMTP error:', err);
    return res.status(500).json({
      ok: false,
      sent: false,
      error: err?.message || 'Failed to send Gmail notification.',
    });
  }
}

