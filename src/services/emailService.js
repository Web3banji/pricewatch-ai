import { config } from '../config/config.js';

export class EmailError extends Error {
  constructor(message, { code, status, retryable = false, cause } = {}) {
    super(message);
    this.name = 'EmailError';
    this.code = code;
    if (status !== undefined) this.status = status;
    this.retryable = retryable;
    if (cause) this.cause = cause;
  }
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatUsd(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value);
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: n >= 1 ? 2 : 8,
  }).format(n);
}

function formatTimestamp(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso ?? '');
  return d.toUTCString();
}

function resolveAsset(coinId) {
  const asset = config.coinGecko.supportedAssets[coinId];
  if (asset) return asset;
  const id = String(coinId ?? '');
  return { id, symbol: id.slice(0, 4).toUpperCase(), name: id || 'Unknown asset' };
}

export function buildAlertEmail(event) {
  const asset = resolveAsset(event.coinId);
  const direction = event.direction === 'above' ? 'above' : 'below';
  const target = formatUsd(event.targetPrice);
  const observed = formatUsd(event.observedPrice);
  const when = formatTimestamp(event.triggeredAt);
  const directionWord = direction === 'above' ? 'at or above' : 'at or below';

  const subject = `PriceWatch Alert: ${asset.name} crossed ${direction} ${target}`;

  const text = [
    'PriceWatch AI — Price Alert',
    '',
    `${asset.name} (${asset.symbol.toUpperCase()}) crossed ${direction} your target.`,
    '',
    `Observed price: ${observed}`,
    `Target price: ${target} (${directionWord})`,
    `Direction: ${direction}`,
    `Triggered at: ${when}`,
    '',
    `This is an automated notification based on your configured PriceWatch AI alert. It is not investment advice.`,
  ].join('\n');

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(subject)}</title>
  </head>
  <body style="margin:0;padding:0;background:#f6f8fb;font-family:Arial,Helvetica,sans-serif;color:#111827;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f8fb;padding:24px 0;">
      <tr>
        <td align="center">
          <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;">
            <tr>
              <td style="padding:24px 28px;background:#0f172a;color:#ffffff;">
                <div style="font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#93c5fd;">PriceWatch AI</div>
                <h1 style="margin:8px 0 0;font-size:22px;line-height:1.3;font-weight:600;">Price alert triggered</h1>
              </td>
            </tr>
            <tr>
              <td style="padding:24px 28px;">
                <p style="margin:0 0 16px;font-size:16px;line-height:1.5;">
                  <strong>${escapeHtml(asset.name)} (${escapeHtml(asset.symbol.toUpperCase())})</strong>
                  crossed <strong>${escapeHtml(direction)}</strong> your target price.
                </p>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:14px;">
                  <tr><td style="padding:10px 0;border-top:1px solid #e5e7eb;color:#6b7280;width:180px;">Observed price</td><td style="padding:10px 0;border-top:1px solid #e5e7eb;font-weight:600;color:#111827;">${escapeHtml(observed)}</td></tr>
                  <tr><td style="padding:10px 0;border-top:1px solid #e5e7eb;color:#6b7280;">Target price</td><td style="padding:10px 0;border-top:1px solid #e5e7eb;">${escapeHtml(target)} (${escapeHtml(directionWord)})</td></tr>
                  <tr><td style="padding:10px 0;border-top:1px solid #e5e7eb;color:#6b7280;">Direction</td><td style="padding:10px 0;border-top:1px solid #e5e7eb;">${escapeHtml(direction)}</td></tr>
                  <tr><td style="padding:10px 0;border-top:1px solid #e5e7eb;border-bottom:1px solid #e5e7eb;color:#6b7280;">Triggered at</td><td style="padding:10px 0;border-top:1px solid #e5e7eb;border-bottom:1px solid #e5e7eb;">${escapeHtml(when)}</td></tr>
                </table>
                <p style="margin:20px 0 0;font-size:13px;line-height:1.6;color:#6b7280;">
                  This is an automated notification based on your configured PriceWatch AI alert.
                  It is informational only and is not investment advice.
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return { subject, text, html };
}

function isRetryableStatus(status) {
  return status === 429 || status >= 500;
}

function safeProviderMessage(data) {
  if (!data || typeof data !== 'object') return '';
  const msg = typeof data.message === 'string' ? data.message : (typeof data.error === 'string' ? data.error : '');
  // Never include long/unexpected content; keep it safe.
  return msg.replace(/[\r\n]+/g, ' ').slice(0, 200);
}

export class EmailService {
  constructor({ oneClawService, fetchImpl = fetch, ...options } = {}) {
    if (!oneClawService || typeof oneClawService.getResendApiKey !== 'function') {
      throw new Error('EmailService requires a oneClawService with getResendApiKey()');
    }
    this.oneClawService = oneClawService;
    this.fetchImpl = fetchImpl;
    this.apiUrl = options.apiUrl ?? config.email.resendApiUrl;
    this.from = options.from ?? config.email.from;
    this.timeoutMs = options.timeoutMs ?? config.email.timeoutMs;
  }

  async sendAlertEmail(event) {
    if (!event || typeof event !== 'object') {
      throw new EmailError('Invalid alert event', { code: 'INVALID_EVENT', retryable: false });
    }
    const to = typeof event.email === 'string' ? event.email.trim() : '';
    if (!to) {
      throw new EmailError('Alert event is missing recipient email', { code: 'INVALID_RECIPIENT', retryable: false });
    }
    if (typeof this.from !== 'string' || !this.from.trim()) {
      throw new EmailError('Email sender is not configured (set RESEND_FROM)', { code: 'MISSING_SENDER', retryable: false });
    }

    let apiKey;
    try {
      apiKey = await this.oneClawService.getResendApiKey();
    } catch (err) {
      // Map 1Claw errors to safe email errors (no secret leakage).
      const code = err?.code || '';
      const retryable = ['TIMEOUT', 'NETWORK_ERROR', 'PROCESS_ERROR', 'SPAWN_ERROR', 'CLI_ERROR'].includes(code);
      const msg = code === 'NOT_FOUND' || code === 'MISSING_VALUE' || code === 'EMPTY_VALUE'
        ? 'Resend API key is not configured in 1Claw'
        : code === 'AUTH_ERROR' || code === 'ACCESS_DENIED'
          ? '1Claw authentication/authorization failed while retrieving Resend API key'
          : 'Failed to retrieve Resend API key from 1Claw';
      throw new EmailError(msg, { code: code ? `ONECLAW_${code}` : 'ONECLAW_ERROR', retryable, cause: undefined });
    }
    if (typeof apiKey !== 'string' || !apiKey.trim()) {
      throw new EmailError('Resend API key is missing', { code: 'MISSING_API_KEY', retryable: false });
    }

    const { subject, text, html } = buildAlertEmail(event);
    const payload = { from: this.from, to: [to], subject, html, text };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(this.apiUrl, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'Accept': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      let data = null;
      try {
        data = await res.json();
      } catch {
        // leave as null; handled below
      }

      if (res.status === 401 || res.status === 403) {
        throw new EmailError('Resend API authentication failed', { code: 'AUTH_ERROR', status: 502, retryable: false });
      }
      if (res.status === 429) {
        const err = new EmailError('Resend rate limit exceeded', { code: 'RATE_LIMIT', status: 502, retryable: true });
        const ra = res.headers?.get?.('retry-after');
        if (ra) err.retryAfter = ra;
        throw err;
      }
      if (res.status >= 400 && res.status < 500) {
        const msg = safeProviderMessage(data);
        const detail = msg ? `: ${msg}` : '';
        throw new EmailError(`Resend rejected the email request${detail}`, {
          code: 'BAD_REQUEST',
          status: 502,
          retryable: false,
        });
      }
      if (res.status < 200 || res.status >= 300) {
        throw new EmailError(`Resend API request failed with status ${res.status}`, {
          code: 'PROVIDER_ERROR',
          status: 502,
          retryable: isRetryableStatus(res.status),
        });
      }

      const id = data && typeof data.id === 'string' ? data.id : null;
      if (!id) {
        throw new EmailError('Resend API returned an invalid response', { code: 'INVALID_RESPONSE', status: 502, retryable: true });
      }

      return { id };
    } catch (err) {
      if (err instanceof EmailError) throw err;
      if (err && (err.name === 'AbortError' || err.code === 'ABORT_ERR')) {
        throw new EmailError(`Resend API request timed out after ${this.timeoutMs}ms`, {
          code: 'TIMEOUT',
          status: 504,
          retryable: true,
          cause: err,
        });
      }
      throw new EmailError('Resend API network request failed', {
        code: 'NETWORK_ERROR',
        status: 502,
        retryable: true,
        cause: err,
      });
    } finally {
      clearTimeout(timer);
    }
  }
}
