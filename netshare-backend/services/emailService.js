import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import config, { normalizeSmtpPassword, parseSmtpFrom } from '../config/env.js';
import logger from '../lib/logger.js';

let transporter = null;
let transporterKey = null;

const MAX_RECENT_DELIVERIES = 25;
const emailDiagnostics = {
  acceptedCount: 0,
  failedCount: 0,
  lastVerifiedAt: null,
  lastVerificationOk: null,
  lastVerificationError: null,
  lastAcceptedAt: null,
  lastError: null,
  recentDeliveries: [],
};

const maskRecipient = (email) => {
  const clean = String(email || '').trim();
  const at = clean.indexOf('@');
  if (at <= 1) return clean ? '***' : 'unknown';
  return `${clean.slice(0, 2)}***${clean.slice(at)}`;
};

const escapeHtml = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const resolveDashboardUrl = (link) => {
  const base = String(config.frontendUrl || 'http://localhost:5173').replace(/\/+$/, '');
  if (!link) return base;
  if (/^https?:\/\//i.test(link)) return link;
  const path = String(link).startsWith('/') ? link : `/${link}`;
  return `${base}${path}`;
};

const recordDelivery = ({ templateType, to, subject, mode, status, messageId = null, error = null }) => {
  const at = new Date().toISOString();
  if (status === 'accepted') {
    emailDiagnostics.acceptedCount += 1;
    emailDiagnostics.lastAcceptedAt = at;
    emailDiagnostics.lastError = null;
  } else if (status === 'failed') {
    emailDiagnostics.failedCount += 1;
    emailDiagnostics.lastError = error || 'SMTP dispatch failed';
  }
  emailDiagnostics.recentDeliveries.unshift({
    templateType,
    recipient: maskRecipient(to),
    subject: String(subject || '').slice(0, 120),
    mode,
    status,
    messageId,
    error,
    at,
  });
  if (emailDiagnostics.recentDeliveries.length > MAX_RECENT_DELIVERIES) {
    emailDiagnostics.recentDeliveries.length = MAX_RECENT_DELIVERIES;
  }
};

const TONE_BADGES = {
  emerald: { bg: '#ecfdf5', text: '#047857', border: '#a7f3d0' },
  amber: { bg: '#fffbeb', text: '#b45309', border: '#fde68a' },
  rose: { bg: '#fff1f2', text: '#be123c', border: '#fecdd3' },
  slate: { bg: '#f4f4f5', text: '#27272a', border: '#e4e4e7' },
};

/**
 * Renders a unified NetShare-branded HTML email alongside a clean plain-text body.
 */
const renderNetShareEmail = ({
  badgeText = 'NetShare Platform',
  badgeTone = 'emerald',
  title,
  subtitle = '',
  paragraphs = [],
  otpCode = null,
  details = [],
  actionLabel = '',
  actionUrl = '',
  footerNote = 'NetShare Distributed Web Intelligence Platform',
}) => {
  const badge = TONE_BADGES[badgeTone] || TONE_BADGES.slate;
  const bodyParagraphsHtml = paragraphs
    .filter(Boolean)
    .map((p) => `<p style="margin:0 0 14px;color:#3f3f46;font-size:15px;line-height:1.6;">${escapeHtml(p)}</p>`)
    .join('');

  const otpBlockHtml = otpCode
    ? `
      <div style="margin:20px 0;padding:18px 20px;background:#f4f4f5;border:1px solid #d4d4d8;border-radius:10px;text-align:center;">
        <div style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#71717a;margin-bottom:8px;">One-Time Verification Code</div>
        <div style="font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:32px;font-weight:700;letter-spacing:8px;color:#09090b;">${escapeHtml(otpCode)}</div>
        <div style="margin-top:8px;font-size:12px;color:#52525b;">Expires in <strong>10 minutes</strong></div>
      </div>
    `
    : '';

  const detailsRows = (details || []).filter((item) => item && item.label && item.value !== undefined && item.value !== null && item.value !== '');
  const detailsHtml = detailsRows.length > 0
    ? `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:18px 0;border-collapse:collapse;border:1px solid #e4e4e7;border-radius:8px;overflow:hidden;">
        ${detailsRows
          .map(
            (row, idx) => `
            <tr style="background:${idx % 2 === 0 ? '#fafafa' : '#ffffff'};">
              <td style="padding:10px 14px;font-size:13px;font-weight:600;color:#52525b;width:36%;border-bottom:1px solid #e4e4e7;">${escapeHtml(row.label)}</td>
              <td style="padding:10px 14px;font-size:13px;color:#18181b;border-bottom:1px solid #e4e4e7;">${escapeHtml(row.value)}</td>
            </tr>
          `
          )
          .join('')}
      </table>
    `
    : '';

  const safeActionUrl = actionUrl ? resolveDashboardUrl(actionUrl) : '';
  const ctaHtml = actionLabel && safeActionUrl
    ? `
      <div style="margin:24px 0 8px;">
        <a href="${escapeHtml(safeActionUrl)}" style="display:inline-block;padding:11px 20px;background:#111317;color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;border-radius:8px;">
          ${escapeHtml(actionLabel)}
        </a>
      </div>
    `
    : '';

  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="margin:0;padding:24px 12px;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#18181b;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e4e4e7;border-radius:12px;overflow:hidden;">
    <tr>
      <td style="background:#0a0b0d;padding:18px 24px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr>
            <td style="color:#f4f4f5;font-size:18px;font-weight:700;letter-spacing:-0.01em;">NetShare</td>
            <td align="right">
              <span style="display:inline-block;padding:4px 10px;border-radius:999px;font-size:11px;font-weight:600;background:${badge.bg};color:${badge.text};border:1px solid ${badge.border};">${escapeHtml(badgeText)}</span>
            </td>
          </tr>
        </table>
      </td>
    </tr>
    <tr>
      <td style="padding:26px 24px 22px;">
        <h1 style="margin:0 0 8px;font-size:21px;font-weight:700;line-height:1.3;color:#09090b;">${escapeHtml(title)}</h1>
        ${subtitle ? `<p style="margin:0 0 18px;font-size:13px;color:#71717a;">${escapeHtml(subtitle)}</p>` : ''}
        ${bodyParagraphsHtml}
        ${otpBlockHtml}
        ${detailsHtml}
        ${ctaHtml}
      </td>
    </tr>
    <tr>
      <td style="padding:14px 24px;background:#fafafa;border-top:1px solid #e4e4e7;font-size:12px;color:#71717a;line-height:1.5;">
        ${escapeHtml(footerNote)}
      </td>
    </tr>
  </table>
</body>
</html>`;

  const textLines = [
    `NetShare — ${title}`,
    subtitle ? subtitle : '',
    '',
    ...paragraphs.filter(Boolean),
  ];
  if (otpCode) {
    textLines.push('', `Verification Code: ${otpCode} (expires in 10 minutes)`);
  }
  if (detailsRows.length > 0) {
    textLines.push('', ...detailsRows.map((row) => `${row.label}: ${row.value}`));
  }
  if (actionLabel && safeActionUrl) {
    textLines.push('', `${actionLabel}: ${safeActionUrl}`);
  }
  textLines.push('', footerNote);

  return {
    html,
    text: textLines.filter((line, idx, arr) => !(line === '' && arr[idx - 1] === '')).join('\n'),
  };
};

const isPlaceholderSetting = (value) => {
  const clean = String(value ?? '').trim();
  return !clean || /^(__REQUIRED_|__OPTIONAL_)/i.test(clean);
};

export const getEffectiveEmailSettings = () => {
  const requestedProvider = String(process.env.EMAIL_PROVIDER || 'auto').trim().toLowerCase();
  const resendKey = String(process.env.RESEND_API_KEY || '').trim();
  const brevoKey = String(process.env.BREVO_API_KEY || '').trim();
  const genericApiKey = String(process.env.EMAIL_API_KEY || '').trim();

  const explicitHttpsFromRaw = String(process.env.EMAIL_FROM ?? process.env.SMTP_FROM ?? '').trim();
  const rawFromBase = String(
    process.env.EMAIL_FROM ?? process.env.SMTP_FROM ?? process.env.SMTP_USER ?? config.smtp?.formattedFrom ?? 'noreply@netshare.io'
  ).trim();
  const rawFromName = String(process.env.EMAIL_FROM_NAME ?? process.env.SMTP_FROM_NAME ?? config.smtp?.fromName ?? 'NetShare').trim();
  const parsedApiFrom = parseSmtpFrom(rawFromBase, rawFromName);

  const resolveHttpsProvider = () => {
    if (requestedProvider === 'disabled' || requestedProvider === 'smtp') return null;
    if (requestedProvider === 'resend') {
      return { provider: 'resend', apiKey: resendKey || genericApiKey };
    }
    if (requestedProvider === 'brevo') {
      return { provider: 'brevo', apiKey: brevoKey || genericApiKey };
    }
    if (resendKey) return { provider: 'resend', apiKey: resendKey };
    if (brevoKey) return { provider: 'brevo', apiKey: brevoKey };
    if (genericApiKey) {
      return {
        provider: genericApiKey.startsWith('xkeysib-') ? 'brevo' : 'resend',
        apiKey: genericApiKey,
      };
    }
    return null;
  };

  const httpsCfg = resolveHttpsProvider();
  if (httpsCfg) {
    const validApiKey = !isPlaceholderSetting(httpsCfg.apiKey);
    const validFrom =
      Boolean(explicitHttpsFromRaw) &&
      !isPlaceholderSetting(explicitHttpsFromRaw) &&
      parsedApiFrom.fromEmail.includes('@');
    const configured = Boolean(validApiKey && validFrom);
    return {
      enabled: true,
      configured,
      transportType: 'https_api',
      mode: configured ? 'https_api' : 'disabled',
      provider: httpsCfg.provider,
      apiKey: validApiKey ? httpsCfg.apiKey : '',
      host: httpsCfg.provider === 'brevo' ? 'api.brevo.com' : 'api.resend.com',
      port: 443,
      user: '',
      pass: '',
      from: parsedApiFrom.formattedFrom,
      fromEmail: validFrom ? parsedApiFrom.fromEmail : '',
      fromName: parsedApiFrom.fromName,
      secure: true,
      requireTls: true,
      developmentCapture: false,
    };
  }

  const enabled = requestedProvider !== 'disabled' && (
    process.env.SMTP_ENABLED !== undefined
      ? process.env.SMTP_ENABLED === 'true'
      : config.smtp?.enabled === true
  );
  const host = String(process.env.SMTP_HOST ?? config.smtp?.host ?? '').trim();
  const port = Number.parseInt(String(process.env.SMTP_PORT ?? config.smtp?.port ?? '587'), 10) || 587;
  const user = String(process.env.SMTP_USER ?? config.smtp?.user ?? '').trim();
  const rawPass = process.env.SMTP_PASS !== undefined ? process.env.SMTP_PASS : (config.smtp?.pass ?? '');
  const pass = normalizeSmtpPassword(host, rawPass);
  const rawFrom = String(process.env.SMTP_FROM ?? config.smtp?.formattedFrom ?? config.smtp?.from ?? user ?? 'noreply@netshare.io').trim();
  const parsedFrom = parseSmtpFrom(rawFrom, rawFromName);

  const isProd = process.env.NODE_ENV === 'production';
  const localDevHost = ['127.0.0.1', 'localhost', '::1', 'mailpit'].includes(host.toLowerCase());
  const developmentCapture = !isProd && enabled && localDevHost;
  const configured = Boolean(enabled && host && (developmentCapture || (user && pass)));
  const secure = process.env.SMTP_SECURE !== undefined
    ? process.env.SMTP_SECURE === 'true' || port === 465
    : port === 465;
  const requireTls = !developmentCapture && (
    process.env.SMTP_REQUIRE_TLS !== undefined
      ? process.env.SMTP_REQUIRE_TLS === 'true'
      : !secure
  );
  const mode = !enabled || !configured
    ? 'disabled'
    : (developmentCapture ? 'development_capture' : 'smtp_provider');
  const provider = !enabled || !configured
    ? 'disabled'
    : (developmentCapture ? 'mailpit' : (host.toLowerCase().includes('gmail.com') ? 'gmail' : 'smtp'));

  return {
    enabled,
    configured,
    transportType: 'smtp',
    mode,
    provider,
    apiKey: '',
    host,
    port,
    user,
    pass,
    from: parsedFrom.formattedFrom,
    fromEmail: parsedFrom.fromEmail,
    fromName: parsedFrom.fromName,
    secure,
    requireTls,
    developmentCapture,
  };
};

export const getEffectiveSmtpSettings = getEffectiveEmailSettings;

/**
 * Centralized provider-aware email availability check across Brevo/Resend HTTPS APIs and SMTP.
 */
export const getEmailDeliveryAvailability = () => {
  const effective = getEffectiveEmailSettings();
  if (effective.transportType === 'https_api') {
    const label = effective.provider === 'brevo' ? 'Brevo' : 'Resend';
    if (!effective.configured) {
      return {
        available: false,
        configured: false,
        enabled: true,
        transportType: 'https_api',
        provider: effective.provider,
        mode: effective.mode,
        reasonCode: 'HTTPS_EMAIL_NOT_CONFIGURED',
        reason: `${label} HTTPS email delivery is selected, but EMAIL_API_KEY or EMAIL_FROM is missing or invalid.`,
      };
    }
    return {
      available: true,
      configured: true,
      enabled: true,
      transportType: 'https_api',
      provider: effective.provider,
      mode: effective.mode,
      reasonCode: null,
      reason: null,
    };
  }

  if (effective.enabled && effective.configured) {
    return {
      available: true,
      configured: true,
      enabled: true,
      transportType: 'smtp',
      provider: effective.provider,
      mode: effective.mode,
      reasonCode: null,
      reason: null,
    };
  }

  if (effective.enabled && !effective.configured) {
    return {
      available: false,
      configured: false,
      enabled: true,
      transportType: 'smtp',
      provider: effective.provider,
      mode: effective.mode,
      reasonCode: 'SMTP_NOT_CONFIGURED',
      reason: 'SMTP email delivery is enabled, but SMTP host, sender, or credentials are incomplete.',
    };
  }

  return {
    available: false,
    configured: false,
    enabled: false,
    transportType: 'smtp',
    provider: 'disabled',
    mode: 'disabled',
    reasonCode: 'EMAIL_DELIVERY_DISABLED',
    reason: 'Email delivery is unavailable because no email provider (Brevo, Resend, or SMTP) is enabled and configured.',
  };
};

export const isEmailDeliveryAvailable = () => getEmailDeliveryAvailability().available;

/**
 * Initialize or reuse nodemailer transporter without ever bypassing TLS certificate validation.
 */
const getTransporter = () => {
  const smtp = getEffectiveSmtpSettings();
  const passHash = smtp.pass
    ? crypto.createHash('sha256').update(smtp.pass).digest('hex').slice(0, 8)
    : 'none';
  const key = `${smtp.mode}|${smtp.provider}|${smtp.host}|${smtp.port}|${smtp.user}|${smtp.secure}|${smtp.requireTls}|${passHash}`;

  if (smtp.configured) {
    if (transporter && !transporter.isFallback && transporterKey === key) return { transport: transporter, smtp };
    const transportOpts = {
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      connectionTimeout: smtp.developmentCapture ? 4000 : 10000,
      greetingTimeout: smtp.developmentCapture ? 4000 : 10000,
      socketTimeout: smtp.developmentCapture ? 5000 : 15000,
      ...(smtp.requireTls ? { requireTLS: true } : {}),
      ...(smtp.user && smtp.pass ? { auth: { user: smtp.user, pass: smtp.pass } } : {}),
      ...(smtp.developmentCapture ? {} : { tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' } }),
    };
    transporter = nodemailer.createTransport(transportOpts);
    transporterKey = key;
    logger.info({ host: smtp.host, port: smtp.port, mode: smtp.mode, provider: smtp.provider }, 'SMTP transporter initialized');
    return { transport: transporter, smtp };
  }

  if (!transporter?.isFallback) {
    transporter = {
      isFallback: true,
      sendMail: async (options) => {
        logger.warn({
          to: maskRecipient(options.to),
          subject: options.subject,
        }, '[DevEmail] SMTP is disabled — email was NOT dispatched');
        return { messageId: null, disabledFallback: true };
      },
    };
    transporterKey = 'disabled';
  }
  return { transport: transporter, smtp };
};

const sendViaHttpsApi = async (settings, { to, subject, html, text }) => {
  if (settings.provider === 'brevo') {
    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'api-key': settings.apiKey,
      },
      body: JSON.stringify({
        sender: { name: settings.fromName || 'NetShare', email: settings.fromEmail },
        to: [{ email: to }],
        subject,
        htmlContent: html,
        ...(text ? { textContent: text } : {}),
      }),
      signal: AbortSignal.timeout(12000),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        emailDiagnostics.lastVerifiedAt = new Date().toISOString();
        emailDiagnostics.lastVerificationOk = false;
        emailDiagnostics.lastVerificationError = `Brevo API authentication rejected (${response.status}).`;
      }
      const rawMsg = typeof body?.message === 'string' && !body.message.includes(settings.apiKey)
        ? body.message
        : `Brevo API error (${response.status})`;
      throw Object.assign(new Error(rawMsg), {
        code: 'HTTPS_EMAIL_FAILED',
        status: response.status >= 500 ? 502 : (response.status === 401 || response.status === 403 ? 503 : 400),
      });
    }
    return { messageId: body?.messageId || null };
  }

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${settings.apiKey}`,
    },
    body: JSON.stringify({
      from: settings.from,
      to: [to],
      subject,
      html,
      ...(text ? { text } : {}),
    }),
    signal: AbortSignal.timeout(12000),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      emailDiagnostics.lastVerifiedAt = new Date().toISOString();
      emailDiagnostics.lastVerificationOk = false;
      emailDiagnostics.lastVerificationError = `Resend API authentication rejected (${response.status}).`;
    }
    const rawMsg = typeof body?.message === 'string' && !body.message.includes(settings.apiKey)
      ? body.message
      : `Resend API error (${response.status})`;
    throw Object.assign(new Error(rawMsg), {
      code: 'HTTPS_EMAIL_FAILED',
      status: response.status >= 500 ? 502 : (response.status === 401 || response.status === 403 ? 503 : 400),
    });
  }
  return { messageId: body?.id || null };
};

export const verifySmtpConnection = async () => {
  const email = getEffectiveEmailSettings();
  const checkedAt = new Date().toISOString();
  if (email.transportType === 'https_api') {
    if (!email.configured) {
      const label = email.provider === 'brevo' ? 'Brevo' : 'Resend';
      emailDiagnostics.lastVerifiedAt = checkedAt;
      emailDiagnostics.lastVerificationOk = false;
      emailDiagnostics.lastVerificationError = `${label} HTTPS API key or verified sender address (EMAIL_FROM) is missing or invalid.`;
      return {
        ok: false,
        configured: false,
        available: false,
        providerAccepted: emailDiagnostics.acceptedCount > 0,
        mode: email.mode,
        transportType: 'https_api',
        provider: email.provider,
        host: email.host,
        port: 443,
        checkedAt,
        error: emailDiagnostics.lastVerificationError,
      };
    }

    if (email.provider === 'brevo') {
      try {
        const res = await fetch('https://api.brevo.com/v3/account', {
          method: 'GET',
          headers: { 'api-key': email.apiKey },
          signal: AbortSignal.timeout(8000),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          const msg = res.status === 401 || res.status === 403
            ? `Brevo API key unauthorized (${res.status}).`
            : (body?.message && !String(body.message).includes(email.apiKey)
              ? body.message
              : `Brevo API verification failed (${res.status}).`);
          emailDiagnostics.lastVerifiedAt = checkedAt;
          emailDiagnostics.lastVerificationOk = false;
          emailDiagnostics.lastVerificationError = msg;
          return {
            ok: false,
            configured: true,
            available: false,
            providerAccepted: emailDiagnostics.acceptedCount > 0,
            mode: email.mode,
            transportType: 'https_api',
            provider: 'brevo',
            host: email.host,
            port: 443,
            checkedAt,
            error: msg,
          };
        }
        emailDiagnostics.lastVerifiedAt = checkedAt;
        emailDiagnostics.lastVerificationOk = true;
        emailDiagnostics.lastVerificationError = null;
        return {
          ok: true,
          configured: true,
          available: true,
          providerAccepted: emailDiagnostics.acceptedCount > 0,
          mode: email.mode,
          transportType: 'https_api',
          provider: 'brevo',
          host: email.host,
          port: 443,
          checkedAt,
        };
      } catch (err) {
        const msg = `Brevo API connectivity check failed: ${err.message}`;
        emailDiagnostics.lastVerifiedAt = checkedAt;
        emailDiagnostics.lastVerificationOk = false;
        emailDiagnostics.lastVerificationError = msg;
        return {
          ok: false,
          configured: true,
          available: false,
          providerAccepted: emailDiagnostics.acceptedCount > 0,
          mode: email.mode,
          transportType: 'https_api',
          provider: 'brevo',
          host: email.host,
          port: 443,
          checkedAt,
          error: msg,
        };
      }
    }

    emailDiagnostics.lastVerifiedAt = checkedAt;
    emailDiagnostics.lastVerificationOk = true;
    emailDiagnostics.lastVerificationError = null;
    return {
      ok: true,
      configured: true,
      available: true,
      providerAccepted: emailDiagnostics.acceptedCount > 0,
      mode: email.mode,
      transportType: 'https_api',
      provider: email.provider,
      host: email.host,
      port: 443,
      checkedAt,
    };
  }
  const { transport, smtp } = getTransporter();
  if (!smtp.configured || transport.isFallback) {
    emailDiagnostics.lastVerifiedAt = checkedAt;
    emailDiagnostics.lastVerificationOk = false;
    emailDiagnostics.lastVerificationError = smtp.enabled
      ? 'SMTP is enabled but host, sender, or credentials are incomplete.'
      : 'SMTP email delivery is disabled.';
    return {
      ok: false,
      configured: smtp.configured,
      available: false,
      providerAccepted: emailDiagnostics.acceptedCount > 0,
      mode: smtp.mode,
      transportType: 'smtp',
      provider: smtp.provider,
      checkedAt,
      error: emailDiagnostics.lastVerificationError,
    };
  }

  try {
    await transport.verify();
    emailDiagnostics.lastVerifiedAt = checkedAt;
    emailDiagnostics.lastVerificationOk = true;
    emailDiagnostics.lastVerificationError = null;
    return {
      ok: true,
      configured: true,
      available: true,
      providerAccepted: emailDiagnostics.acceptedCount > 0,
      mode: smtp.mode,
      transportType: 'smtp',
      provider: smtp.provider,
      host: smtp.host,
      port: smtp.port,
      checkedAt,
    };
  } catch (err) {
    emailDiagnostics.lastVerifiedAt = checkedAt;
    emailDiagnostics.lastVerificationOk = false;
    emailDiagnostics.lastVerificationError = err.message;
    return {
      ok: false,
      configured: smtp.configured,
      available: false,
      providerAccepted: emailDiagnostics.acceptedCount > 0,
      mode: smtp.mode,
      transportType: 'smtp',
      provider: smtp.provider,
      host: smtp.host,
      port: smtp.port,
      checkedAt,
      error: err.message,
    };
  }
};

export const verifyEmailConnection = verifySmtpConnection;

export const sendEmailMessage = async ({
  to,
  subject,
  html,
  text,
  templateType = 'notification',
  strictDelivery = false,
}) => {
  const effective = getEffectiveEmailSettings();
  const isVitest = process.env.VITEST === 'true';

  if (effective.transportType === 'https_api') {
    if (!effective.configured) {
      const reason = 'HTTPS email API credentials or sender address are incomplete.';
      recordDelivery({ templateType, to, subject, mode: 'https_api', status: 'failed', error: reason });
      throw Object.assign(new Error(reason), { code: 'SMTP_NOT_CONFIGURED', status: 503 });
    }
    try {
      const result = await sendViaHttpsApi(effective, { to, subject, html, text });
      recordDelivery({
        templateType,
        to,
        subject,
        mode: effective.mode,
        status: 'accepted',
        messageId: result?.messageId || null,
        error: null,
      });
      return {
        ...result,
        acceptedBySmtp: true,
        acceptedByEmailProvider: true,
        mode: effective.mode,
        provider: effective.provider,
      };
    } catch (err) {
      recordDelivery({
        templateType,
        to,
        subject,
        mode: effective.mode,
        status: 'failed',
        error: err.message,
      });
      logger.warn({ err: err.message, provider: effective.provider, templateType, recipient: maskRecipient(to) }, 'HTTPS email delivery failed');
      throw err;
    }
  }

  const { transport, smtp } = getTransporter();

  if (!smtp.configured || transport.isFallback) {
    const mustFailClosed = strictDelivery
      || ((process.env.NODE_ENV === 'production' || smtp.enabled) && !isVitest);
    if (mustFailClosed) {
      const reason = smtp.enabled
        ? 'SMTP is enabled but host, sender, or authentication credentials are incomplete.'
        : 'SMTP email delivery is currently disabled.';
      recordDelivery({
        templateType,
        to,
        subject,
        mode: smtp.mode,
        status: 'failed',
        error: reason,
      });
      throw Object.assign(new Error(reason), { code: 'SMTP_NOT_CONFIGURED', status: 503 });
    }
    const res = await transport.sendMail({ from: smtp.from, to, subject, html, text });
    return {
      ...res,
      acceptedBySmtp: false,
      acceptedByEmailProvider: false,
      disabledFallback: true,
      mode: smtp.mode,
      provider: smtp.provider,
    };
  }

  try {
    const result = await transport.sendMail({
      from: smtp.from,
      to,
      subject,
      html,
      ...(text ? { text } : {}),
    });
    const hasAccepted = Array.isArray(result?.accepted) ? result.accepted.length > 0 : Boolean(result?.messageId);
    const hasRejected = Array.isArray(result?.rejected) && result.rejected.length > 0;
    const accepted = hasAccepted && !hasRejected;

    if (!accepted) {
      const reason = 'SMTP server did not accept the recipient address.';
      recordDelivery({
        templateType,
        to,
        subject,
        mode: smtp.mode,
        status: 'failed',
        messageId: result?.messageId || null,
        error: reason,
      });
      throw Object.assign(new Error(reason), { code: 'SMTP_RECIPIENT_REJECTED', status: 502 });
    }

    recordDelivery({
      templateType,
      to,
      subject,
      mode: smtp.mode,
      status: 'accepted',
      messageId: result?.messageId || null,
      error: null,
    });
    return {
      ...result,
      acceptedBySmtp: true,
      acceptedByEmailProvider: true,
      mode: smtp.mode,
      provider: smtp.provider,
    };
  } catch (err) {
    if (err.code !== 'SMTP_RECIPIENT_REJECTED') {
      recordDelivery({
        templateType,
        to,
        subject,
        mode: smtp.mode,
        status: 'failed',
        error: err.message,
      });
    }
    logger.warn({ err: err.message, templateType, recipient: maskRecipient(to) }, 'SMTP send failed');
    throw err;
  }
};

/**
 * Send OTP email for signup verification or password reset.
 * OTP code is never written to logs or diagnostics.
 */
export const sendOtpEmail = async (to, otp, purpose = 'signup', options = {}) => {
  const templates = {
    signup: {
      subject: 'NetShare — Verify Your Email',
      badgeText: 'Email Verification',
      badgeTone: 'emerald',
      title: 'Verify your NetShare email',
      subtitle: 'Account Registration Security Check',
      paragraphs: [
        'Use the verification code below to activate your NetShare account.',
        'If you did not create a NetShare account, you can safely ignore this message.',
      ],
    },
    resend: {
      subject: 'NetShare — Your New Verification Code',
      badgeText: 'New Verification Code',
      badgeTone: 'emerald',
      title: 'Your new verification code',
      subtitle: 'Previous verification codes are now invalid',
      paragraphs: [
        'A fresh verification code was requested for your NetShare account.',
        'Enter this code in the verification prompt to finish setup.',
      ],
    },
    reset: {
      subject: 'NetShare — Password Reset OTP',
      badgeText: 'Password Recovery',
      badgeTone: 'amber',
      title: 'Password reset request',
      subtitle: 'Account Security Verification',
      paragraphs: [
        'We received a request to reset your NetShare account password.',
        'Enter this one-time code to continue. If you did not request a reset, ignore this message and review your account security.',
      ],
    },
  };

  const tpl = templates[purpose] || templates.signup;
  const rendered = renderNetShareEmail({
    badgeText: tpl.badgeText,
    badgeTone: tpl.badgeTone,
    title: tpl.title,
    subtitle: tpl.subtitle,
    paragraphs: tpl.paragraphs,
    otpCode: String(otp),
    footerNote: 'Never share your NetShare OTP with anyone. NetShare support will never ask for this code.',
  });

  const result = await sendEmailMessage({
    to,
    subject: tpl.subject,
    html: rendered.html,
    text: rendered.text,
    templateType: `otp_${purpose}`,
    strictDelivery: Boolean(options.strictDelivery),
  });

  if (result.acceptedByEmailProvider || result.acceptedBySmtp) {
    logger.info({ to: maskRecipient(to), purpose, mode: result.mode, provider: result.provider, messageId: result.messageId }, 'OTP email accepted by provider');
  } else {
    logger.warn({ to: maskRecipient(to), purpose, mode: result.mode }, 'OTP email skipped because email delivery is disabled');
  }
  return result;
};

export const sendSecurityNotificationEmail = async (
  to,
  { title, message, eventType = 'account_security', actionAt = new Date().toISOString(), link = '/client/settings' }
) => {
  const safeTitle = title || 'Account Security Notice';
  const rendered = renderNetShareEmail({
    badgeText: 'Security Alert',
    badgeTone: 'rose',
    title: safeTitle,
    subtitle: 'NetShare Account Protection',
    paragraphs: [
      message || 'A security-sensitive action occurred on your NetShare account.',
      'If you did not initiate this change, contact a NetShare administrator immediately and reset your password.',
    ],
    details: [
      { label: 'Security Event', value: eventType.replace(/_/g, ' ') },
      { label: 'Recorded At', value: actionAt },
    ],
    actionLabel: 'Open Account Settings',
    actionUrl: link,
    footerNote: 'Automated security notification from NetShare Identity Protection.',
  });

  return sendEmailMessage({
    to,
    subject: `NetShare Security — ${safeTitle}`,
    html: rendered.html,
    text: rendered.text,
    templateType: 'security',
  });
};

const CATEGORY_CONFIG = {
  withdrawal: { badgeText: 'Payout & Withdrawal', badgeTone: 'emerald', actionLabel: 'View Wallet History', actionUrl: '/client/wallet' },
  topup: { badgeText: 'Wallet Top-Up', badgeTone: 'emerald', actionLabel: 'Open Wallet', actionUrl: '/client/wallet' },
  order: { badgeText: 'Marketplace Order', badgeTone: 'emerald', actionLabel: 'View Marketplace Orders', actionUrl: '/client/orders' },
  intelligence_project: { badgeText: 'Research Complete', badgeTone: 'emerald', actionLabel: 'Open Research Workspace', actionUrl: '/client/agent' },
  intelligence: { badgeText: 'Web Intelligence', badgeTone: 'emerald', actionLabel: 'View Intelligence Results', actionUrl: '/client/agent' },
  uptime_monitor: { badgeText: 'Uptime Alert', badgeTone: 'amber', actionLabel: 'Inspect Uptime Monitor', actionUrl: '/client/uptime-monitors' },
  content_monitor: { badgeText: 'Content Change Alert', badgeTone: 'amber', actionLabel: 'Inspect Content Monitor', actionUrl: '/client/content-monitors' },
  ecommerce_monitor: { badgeText: 'E-commerce Alert', badgeTone: 'amber', actionLabel: 'Inspect Price Monitor', actionUrl: '/client/ecommerce-monitors' },
  ssl_monitor: { badgeText: 'SSL / TLS Alert', badgeTone: 'rose', actionLabel: 'Inspect SSL Monitor', actionUrl: '/client/ssl-monitors' },
  task: { badgeText: 'Task Update', badgeTone: 'slate', actionLabel: 'View Task Details', actionUrl: '/client/tasks' },
  admin_alert: { badgeText: 'Platform Anomaly Alert', badgeTone: 'rose', actionLabel: 'Open Admin Console', actionUrl: '/admin' },
  node_warning: { badgeText: 'Node Health Warning', badgeTone: 'amber', actionLabel: 'Open Node Dashboard', actionUrl: '/node' },
  dispute: { badgeText: 'Dispute Update', badgeTone: 'amber', actionLabel: 'View Disputes', actionUrl: '/disputes' },
  security: { badgeText: 'Security Notice', badgeTone: 'rose', actionLabel: 'Review Security Settings', actionUrl: '/client/settings' },
};

export const renderMarketplaceOrderEmail = ({
  eventKind = 'order_confirmed',
  order = null,
  extraMessage = '',
} = {}) => {
  const orderRef = order?.orderNumber || String(order?._id || '');
  const isSafepay = order?.paymentProvider === 'safepay';
  const totalDisplay = isSafepay
    ? `${order?.totalPkr || 0} ${order?.currency || 'PKR'}`
    : `${order?.creditsSpent || 0} Wallet Credits`;

  const itemsList = Array.isArray(order?.items) && order.items.length > 0
    ? order.items.map((i) => `${i.quantity || 1}x ${i.name}`).join(', ')
    : (order?.productName || 'NetShare Marketplace Order');

  const eventMeta = {
    credits_redeemed: {
      badgeText: 'Credit Redemption',
      badgeTone: 'emerald',
      subject: `NetShare Order Confirmed (${orderRef})`,
      title: 'Marketplace order paid with wallet credits',
      intro: 'Your wallet credits were redeemed and your marketplace order has been recorded.',
    },
    safepay_paid: {
      badgeText: 'Safepay Verified',
      badgeTone: 'emerald',
      subject: `NetShare Payment Confirmed (${orderRef})`,
      title: 'Safepay payment verified & order confirmed',
      intro: 'Your Safepay payment has been verified with the gateway and recorded in your NetShare account.',
    },
    digital_delivered: {
      badgeText: 'Digital Delivery Ready',
      badgeTone: 'emerald',
      subject: `NetShare Digital Products Ready (${orderRef})`,
      title: 'Your digital products are ready',
      intro: 'Your purchased digital access, vouchers, or license details are ready inside your secure NetShare Order Details page.',
    },
    manual_fulfilled: {
      badgeText: 'Order Fulfilled',
      badgeTone: 'emerald',
      subject: `NetShare Order Fulfilled (${orderRef})`,
      title: 'Administrator completed your order delivery',
      intro: 'An administrator has fulfilled your order. Sign in to NetShare and open Order Details to reveal and copy your credentials securely.',
    },
    order_cancelled: {
      badgeText: 'Order Cancelled',
      badgeTone: 'amber',
      subject: `NetShare Order Cancelled (${orderRef})`,
      title: 'Marketplace order cancelled',
      intro: 'Your marketplace order has been cancelled.',
    },
    order_refunded: {
      badgeText: 'Order Refunded',
      badgeTone: 'amber',
      subject: `NetShare Refund Issued (${orderRef})`,
      title: 'Marketplace order refunded',
      intro: 'Your marketplace order refund has been processed.',
    },
    order_confirmed: {
      badgeText: 'Marketplace Order',
      badgeTone: 'emerald',
      subject: `NetShare Order Update (${orderRef})`,
      title: 'Marketplace order confirmation',
      intro: 'Your NetShare marketplace order has been updated.',
    },
  };

  const meta = eventMeta[eventKind] || eventMeta.order_confirmed;
  const securityNotice =
    'For your account protection, passwords, voucher codes, and license keys are never included in emails. View and reveal them securely from your Order Details screen.';

  const orderPath = order?._id ? `/client/orders/${order._id}` : '/client/orders';
  const rendered = renderNetShareEmail({
    badgeText: meta.badgeText,
    badgeTone: meta.badgeTone,
    title: meta.title,
    subtitle: `Order Reference: ${orderRef}`,
    paragraphs: [meta.intro, extraMessage, securityNotice].filter(Boolean),
    details: [
      { label: 'Order Number', value: orderRef },
      { label: 'Items', value: itemsList },
      { label: 'Payment Method', value: isSafepay ? 'Safepay (PKR)' : 'Wallet Credits' },
      { label: 'Total Paid', value: totalDisplay },
      { label: 'Payment Status', value: String(order?.paymentStatus || 'paid') },
      { label: 'Delivery Status', value: String(order?.deliveryStatus || 'not_applicable').replace(/_/g, ' ') },
      ...(order?.isDemoOrder ? [{ label: 'Environment', value: 'Demo Test Order' }] : []),
    ],
    actionLabel: 'Open Order Details',
    actionUrl: orderPath,
    footerNote: 'Never share your NetShare digital credentials or passwords. This notification intentionally omits secret values.',
  });

  return {
    subject: meta.subject,
    html: rendered.html,
    text: rendered.text,
  };
};

export const renderWalletTopUpEmail = ({
  eventKind = 'topup_completed',
  topUp = null,
  extraMessage = '',
} = {}) => {
  const ref = topUp?.topUpReference || String(topUp?._id || '');
  const creditsTotal = topUp?.totalCreditsToReceive ?? topUp?.creditsRequested ?? topUp?.amount ?? 0;
  const amountPkr = topUp?.verifiedAmountPkr ?? topUp?.expectedAmountPkr ?? 0;
  const methodLabel = topUp?.paymentMethod === 'safepay'
    ? 'Safepay Online Payment'
    : String(topUp?.paymentMethod || 'bank_transfer').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

  const eventMeta = {
    safepay_completed: {
      badgeText: 'Funds Added',
      badgeTone: 'emerald',
      subject: `NetShare Wallet Top-Up Confirmed (${ref})`,
      title: 'Wallet funds added via Safepay',
      intro: 'Your Safepay payment has been verified and purchased credits have been added to your NetShare wallet.',
    },
    manual_submitted: {
      badgeText: 'Pending Verification',
      badgeTone: 'amber',
      subject: `NetShare Top-Up Request Received (${ref})`,
      title: 'Manual bank transfer submitted for verification',
      intro: 'We have received your manual transfer details and receipt. An administrator will verify funds before crediting your wallet.',
    },
    manual_approved: {
      badgeText: 'Top-Up Approved',
      badgeTone: 'emerald',
      subject: `NetShare Top-Up Approved (${ref})`,
      title: 'Manual bank transfer verified & approved',
      intro: 'Your bank transfer has been verified by an administrator and your purchased credits are now available.',
    },
    manual_rejected: {
      badgeText: 'Top-Up Rejected',
      badgeTone: 'rose',
      subject: `NetShare Top-Up Rejected (${ref})`,
      title: 'Manual top-up request rejected',
      intro: 'Your manual top-up request could not be verified and was rejected. No credits were added.',
    },
    manual_info_requested: {
      badgeText: 'Action Required',
      badgeTone: 'amber',
      subject: `Additional Info Needed for Top-Up (${ref})`,
      title: 'Administrator requested additional top-up details',
      intro: 'An administrator reviewed your manual top-up request and requested clarification or supporting details.',
    },
    topup_refunded: {
      badgeText: 'Top-Up Refunded',
      badgeTone: 'amber',
      subject: `NetShare Top-Up Refunded (${ref})`,
      title: 'Wallet top-up payment refunded',
      intro: 'Your wallet top-up payment has been marked refunded according to NetShare billing policy.',
    },
  };

  const meta = eventMeta[eventKind] || eventMeta.safepay_completed;
  const rendered = renderNetShareEmail({
    badgeText: meta.badgeText,
    badgeTone: meta.badgeTone,
    title: meta.title,
    subtitle: `Top-Up Reference: ${ref}`,
    paragraphs: [meta.intro, extraMessage].filter(Boolean),
    details: [
      { label: 'Top-Up Reference', value: ref },
      { label: 'Payment Method', value: methodLabel },
      ...(amountPkr ? [{ label: 'Payment Amount', value: `${amountPkr} ${topUp?.currency || 'PKR'}` }] : []),
      { label: 'Credits Purchased', value: `${creditsTotal} credits` },
      ...(Number(topUp?.bonusCredits || 0) > 0 ? [{ label: 'Bonus Credits', value: `${topUp.bonusCredits} credits` }] : []),
      { label: 'Current Status', value: String(topUp?.status || 'pending_verification').replace(/_/g, ' ') },
      ...(topUp?.isSandbox ? [{ label: 'Environment', value: 'Safepay Sandbox (Demo)' }] : []),
    ],
    actionLabel: 'Open NetShare Wallet',
    actionUrl: '/client/wallet',
    footerNote: 'For security, sensitive banking details are never sent in notification emails.',
  });

  return {
    subject: meta.subject,
    html: rendered.html,
    text: rendered.text,
  };
};

export const sendWalletTopUpEmail = async (
  to,
  { eventKind = 'safepay_completed', topUp = null, extraMessage = '' } = {}
) => {
  if (!to || !topUp) return { acceptedBySmtp: false, skipped: true };
  const rendered = renderWalletTopUpEmail({ eventKind, topUp, extraMessage });
  return sendEmailMessage({
    to,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    templateType: `wallet_topup_${eventKind}`,
  });
};

export const sendMarketplaceOrderEmail = async (
  to,
  { eventKind = 'order_confirmed', order = null, extraMessage = '' } = {}
) => {
  if (!to || !order) return { acceptedBySmtp: false, skipped: true };
  const rendered = renderMarketplaceOrderEmail({ eventKind, order, extraMessage });
  return sendEmailMessage({
    to,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    templateType: `marketplace_${eventKind}`,
  });
};

export const sendNotificationEmail = async (to, notification) => {
  const title = notification?.title || 'NetShare Update';
  const msg = notification?.message || '';
  const relatedType = notification?.relatedType || 'system';
  const cfg = CATEGORY_CONFIG[relatedType] || {
    badgeText: 'Platform Update',
    badgeTone: 'slate',
    actionLabel: 'Open NetShare Dashboard',
    actionUrl: '/client/notifications',
  };

  const rendered = renderNetShareEmail({
    badgeText: cfg.badgeText,
    badgeTone: cfg.badgeTone,
    title,
    subtitle: 'NetShare Automated Delivery Notification',
    paragraphs: [msg],
    details: [
      { label: 'Category', value: cfg.badgeText },
      ...(notification?.relatedId ? [{ label: 'Reference ID', value: String(notification.relatedId) }] : []),
      { label: 'Timestamp', value: (notification?.createdAt ? new Date(notification.createdAt) : new Date()).toISOString() },
    ],
    actionLabel: cfg.actionLabel,
    actionUrl: notification?.link || cfg.actionUrl,
    footerNote: 'Manage alert preferences in your NetShare account settings. Critical financial and security emails are always delivered.',
  });

  return sendEmailMessage({
    to,
    subject: `NetShare — ${title}`,
    html: rendered.html,
    text: rendered.text,
    templateType: relatedType,
  });
};

/** The morning email: what changed on the watched pages, with the old and the new words, and what was left out. */
export const sendMorningEmail = async (to, { title, items, heldText, link }) => {
  const url = resolveDashboardUrl(link);
  const muted = 'color:#64748b;font-size:14px;line-height:1.5;';
  const rows = items.map((item) => `
      <tr><td style="padding:20px 0;border-bottom:1px solid #e2e8f0;">
        <p style="margin:0;${muted}">${escapeHtml(item.site)}</p>
        <p style="margin:6px 0 0;font-size:18px;font-weight:700;line-height:1.35;"><a href="${escapeHtml(resolveDashboardUrl(item.link))}" style="color:#0f172a;text-decoration:none;">${escapeHtml(item.headline)}</a></p>
        ${item.before || item.after ? `<p style="margin:8px 0 0;font-size:15px;line-height:1.6;">${item.before ? `<del style="color:#9f1239;">${escapeHtml(item.before)}</del>` : ''} ${item.after ? `<ins style="padding:1px 5px;border-radius:4px;background:#bbf7d0;color:#14532d;text-decoration:none;">${escapeHtml(item.after)}</ins>` : ''}</p>` : ''}
        ${item.note ? `<p style="margin:8px 0 0;color:#334155;font-size:15px;line-height:1.5;">${escapeHtml(item.note)}</p>` : ''}
      </td></tr>`).join('');
  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="margin:0;padding:24px 12px;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:14px;"><tr><td style="padding:28px 28px 26px;">
    <p style="margin:0 0 10px;font-size:14px;font-weight:700;">NetShare</p>
    <h1 style="margin:0;font-size:24px;line-height:1.25;letter-spacing:-0.02em;">${escapeHtml(title)}</h1>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table>
    ${heldText ? `<p style="margin:20px 0 0;${muted}">${escapeHtml(heldText)}</p>` : ''}
    <p style="margin:22px 0 0;"><a href="${escapeHtml(url)}" style="display:inline-block;padding:12px 20px;border-radius:9px;background:#0f172a;color:#ffffff;font-size:15px;font-weight:600;text-decoration:none;">Look at the changes</a></p>
    <p style="margin:22px 0 0;${muted}">You get this once a day, and only when something matters. Switch it off on the same page.</p>
  </td></tr></table>
</body>
</html>`;
  const text = [title, '', ...items.flatMap((item) => [item.site, item.headline, item.before && `Before: ${item.before}`, item.after && `Now: ${item.after}`, item.note, resolveDashboardUrl(item.link), ''].filter((line) => line != null && line !== false)), heldText, '', url].filter((line) => line != null).join('\n');
  return sendEmailMessage({ to, subject: title, html, text, templateType: 'monitoring_summary' });
};

export const sendAdminTestEmail = async (to) => {
  const smtp = getEffectiveEmailSettings();
  const timestamp = new Date().toISOString();
  const modeLabel = smtp.transportType === 'https_api'
    ? `${smtp.provider === 'brevo' ? 'Brevo' : 'Resend'} HTTPS API (Port 443)`
    : smtp.provider === 'gmail'
      ? 'Gmail SMTP (STARTTLS)'
      : (smtp.mode === 'development_capture' ? 'Development Email Capture (Mailpit)' : 'Authenticated SMTP Provider');

  const rendered = renderNetShareEmail({
    badgeText: 'Email Verification',
    badgeTone: 'emerald',
    title: 'NetShare email delivery verified',
    subtitle: 'Administrator Infrastructure Check',
    paragraphs: [
      'This verification message confirms that NetShare can authenticate and submit transactional emails through the active delivery provider.',
    ],
    details: [
      { label: 'Transport Mode', value: modeLabel },
      { label: 'Endpoint', value: `${smtp.host || 'n/a'}:${smtp.port}` },
      { label: 'TLS Policy', value: smtp.developmentCapture ? 'Local Capture (Plain)' : (smtp.transportType === 'https_api' ? 'HTTPS TLS' : (smtp.requireTls ? 'Required STARTTLS' : 'Implicit TLS')) },
      { label: 'Sender', value: smtp.fromEmail },
      { label: 'Verified At', value: timestamp },
    ],
    actionLabel: 'Open Admin Dashboard',
    actionUrl: '/admin',
  });

  const result = await sendEmailMessage({
    to,
    subject: `NetShare Email Verification (${modeLabel})`,
    html: rendered.html,
    text: rendered.text,
    templateType: 'admin_test',
    strictDelivery: true,
  });

  if (result.acceptedBySmtp) {
    emailDiagnostics.lastVerifiedAt = timestamp;
    emailDiagnostics.lastVerificationOk = true;
    emailDiagnostics.lastVerificationError = null;
  }
  return result;
};

export const resetEmailDiagnosticsForTests = () => {
  emailDiagnostics.acceptedCount = 0;
  emailDiagnostics.failedCount = 0;
  emailDiagnostics.lastVerifiedAt = null;
  emailDiagnostics.lastVerificationOk = null;
  emailDiagnostics.lastVerificationError = null;
  emailDiagnostics.lastAcceptedAt = null;
  emailDiagnostics.lastError = null;
  emailDiagnostics.recentDeliveries = [];
};

export const getEmailDiagnostics = () => {
  const email = getEffectiveEmailSettings();
  const availability = getEmailDeliveryAvailability();
  const providerAvailable = Boolean(availability.available && emailDiagnostics.lastVerificationOk !== false);
  const providerAccepted = emailDiagnostics.acceptedCount > 0;
  const configurationState = !email.enabled
    ? 'disabled'
    : (email.configured ? 'configured' : 'incomplete');
  const availabilityState = !email.enabled
    ? 'disabled'
    : (!email.configured || emailDiagnostics.lastVerificationOk === false
      ? 'unavailable'
      : (emailDiagnostics.lastVerificationOk === true || providerAccepted ? 'available' : 'configured_unverified'));

  return {
    enabled: email.enabled,
    configured: email.configured,
    available: providerAvailable,
    providerVerified: emailDiagnostics.lastVerificationOk === true,
    providerAccepted,
    inboxDeliveryConfirmed: false,
    configurationState,
    availabilityState,
    transportType: email.transportType,
    mode: email.mode,
    provider: email.provider,
    developmentCapture: email.developmentCapture,
    requireTls: email.requireTls,
    host: email.host || null,
    port: email.configured ? email.port : null,
    from: email.fromEmail,
    acceptedCount: emailDiagnostics.acceptedCount,
    failedCount: emailDiagnostics.failedCount,
    lastVerifiedAt: emailDiagnostics.lastVerifiedAt,
    lastVerificationOk: emailDiagnostics.lastVerificationOk,
    lastVerificationError: emailDiagnostics.lastVerificationError,
    lastAcceptedAt: emailDiagnostics.lastAcceptedAt,
    lastError: emailDiagnostics.lastError,
    recentDeliveries: emailDiagnostics.recentDeliveries,
  };
};

export default {
  getEffectiveEmailSettings,
  getEffectiveSmtpSettings,
  getEmailDeliveryAvailability,
  isEmailDeliveryAvailable,
  getEmailDiagnostics,
  sendAdminTestEmail,
  sendEmailMessage,
  renderMarketplaceOrderEmail,
  sendMarketplaceOrderEmail,
  renderWalletTopUpEmail,
  sendWalletTopUpEmail,
  sendNotificationEmail,
  sendOtpEmail,
  sendSecurityNotificationEmail,
  verifySmtpConnection,
  verifyEmailConnection,
};
