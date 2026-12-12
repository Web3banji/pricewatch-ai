import test from 'node:test';
import assert from 'node:assert/strict';

import { EmailService, EmailError, buildAlertEmail } from '../src/services/emailService.js';

function makeOneClaw(key = 're_test_key') {
  return {
    calls: 0,
    async getResendApiKey() {
      this.calls += 1;
      if (key instanceof Error) throw key;
      return key;
    },
  };
}

function mockFetch(responseFactory) {
  const calls = [];
  const fn = async (url, options) => {
    calls.push({ url: String(url), options });
    const res = await responseFactory({ url: String(url), options, call: calls.length });
    const headers = new Map(Object.entries(res.headers || {}));
    return {
      ok: res.status >= 200 && res.status < 300,
      status: res.status,
      headers: { get: (k) => headers.get(k.toLowerCase()) ?? headers.get(k) ?? null },
      async json() {
        if (res.jsonThrows) throw new Error('bad json');
        return res.body;
      },
    };
  };
  fn.calls = calls;
  return fn;
}

const baseEvent = {
  id: 'evt_1',
  alertId: 'alert_1',
  coinId: 'bitcoin',
  direction: 'below',
  targetPrice: 80000,
  email: 'user@example.com',
  observedPrice: 79850.12,
  triggeredAt: '2026-01-02T03:04:05.000Z',
  notificationStatus: 'pending',
};

test('buildAlertEmail creates professional subject/body with escaped content', () => {
  const { subject, text, html } = buildAlertEmail({
    ...baseEvent,
    coinId: 'bitcoin',
    direction: 'above',
    targetPrice: 100000,
    observedPrice: 101234.56,
    triggeredAt: '2026-01-02T03:04:05.000Z',
  });

  assert.equal(subject, 'PriceWatch Alert: Bitcoin crossed above $100,000.00');
  assert.match(text, /PriceWatch AI — Price Alert/);
  assert.match(text, /Bitcoin \(BTC\) crossed above your target/);
  assert.match(text, /Observed price: \$101,234\.56/);
  assert.match(text, /Target price: \$100,000\.00 \(at or above\)/);
  assert.match(text, /Triggered at: Fri, 02 Jan 2026 03:04:05 GMT/);
  assert.match(text, /not investment advice/);

  assert.match(html, /PriceWatch AI/);
  assert.match(html, /Bitcoin \(BTC\)/);
  assert.match(html, /crossed <strong>above<\/strong>/);
  assert.match(html, /\$101,234\.56/);
  assert.match(html, /not investment advice/);
});

test('buildAlertEmail escapes HTML-sensitive values', () => {
  const { html, subject, text } = buildAlertEmail({
    ...baseEvent,
    coinId: 'bitcoin',
    direction: 'below',
    targetPrice: 1,
    observedPrice: 0.5,
    triggeredAt: '<script>alert(1)</script>',
  });

  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(subject, /<script>/);
  // Plain-text body is not HTML-interpreted, but should still contain the timestamp value.
  assert.match(text, /Triggered at: <script>alert\(1\)<\/script>/);
});

test('sendAlertEmail sends Resend request and returns provider id', async () => {
  const fetchImpl = mockFetch(() => ({ status: 200, body: { id: 're_msg_123' } }));
  const oneClaw = makeOneClaw('re_secret');
  const svc = new EmailService({
    oneClawService: oneClaw,
    fetchImpl,
    from: 'alerts@example.com',
    apiUrl: 'https://api.resend.com/emails',
    timeoutMs: 1000,
  });

  const result = await svc.sendAlertEmail(baseEvent);
  assert.deepEqual(result, { id: 're_msg_123' });
  assert.equal(oneClaw.calls, 1);
  assert.equal(fetchImpl.calls.length, 1);

  const call = fetchImpl.calls[0];
  assert.equal(call.url, 'https://api.resend.com/emails');
  assert.equal(call.options.method, 'POST');
  assert.equal(call.options.headers['Authorization'], 'Bearer re_secret');
  assert.equal(call.options.headers['Content-Type'], 'application/json');

  const body = JSON.parse(call.options.body);
  assert.equal(body.from, 'alerts@example.com');
  assert.deepEqual(body.to, ['user@example.com']);
  assert.match(body.subject, /Bitcoin crossed below \$80,000\.00/);
  assert.match(body.html, /PriceWatch AI/);
  assert.match(body.text, /Observed price: \$79,850\.12/);
});

test('sendAlertEmail fails clearly when sender is missing', async () => {
  const fetchImpl = mockFetch(() => ({ status: 200, body: { id: 'x' } }));
  const svc = new EmailService({ oneClawService: makeOneClaw('k'), fetchImpl, from: '' });
  await assert.rejects(() => svc.sendAlertEmail(baseEvent), (err) => {
    assert(err instanceof EmailError);
    assert.equal(err.code, 'MISSING_SENDER');
    assert.equal(err.retryable, false);
    return true;
  });
  assert.equal(fetchImpl.calls.length, 0);
});

test('sendAlertEmail fails when Resend secret is missing', async () => {
  const fetchImpl = mockFetch(() => ({ status: 200, body: { id: 'x' } }));
  const svc = new EmailService({ oneClawService: makeOneClaw(''), fetchImpl, from: 'alerts@example.com' });
  await assert.rejects(() => svc.sendAlertEmail(baseEvent), (err) => {
    assert.equal(err.code, 'MISSING_API_KEY');
    assert.equal(err.retryable, false);
    return true;
  });
  assert.equal(fetchImpl.calls.length, 0);
});

test('sendAlertEmail maps 1Claw retrieval failure safely', async () => {
  const oneClawErr = Object.assign(new Error('not found'), { code: 'NOT_FOUND' });
  const svc = new EmailService({ oneClawService: makeOneClaw(oneClawErr), fetchImpl: mockFetch(() => ({ status: 200, body: {} })), from: 'alerts@example.com' });
  await assert.rejects(() => svc.sendAlertEmail(baseEvent), (err) => {
    assert.equal(err.code, 'ONECLAW_NOT_FOUND');
    assert.equal(err.retryable, false);
    assert.doesNotMatch(err.message, /secret/i); // generic/safe
    return true;
  });
});

test('sendAlertEmail treats auth failure as non-retryable', async () => {
  const fetchImpl = mockFetch(() => ({ status: 401, body: { message: 'Invalid API key' } }));
  const svc = new EmailService({ oneClawService: makeOneClaw('k'), fetchImpl, from: 'alerts@example.com' });
  await assert.rejects(() => svc.sendAlertEmail(baseEvent), (err) => {
    assert.equal(err.code, 'AUTH_ERROR');
    assert.equal(err.retryable, false);
    return true;
  });
});

test('sendAlertEmail treats invalid recipient/400 as non-retryable', async () => {
  const fetchImpl = mockFetch(() => ({ status: 422, body: { message: 'Invalid `to` field' } }));
  const svc = new EmailService({ oneClawService: makeOneClaw('k'), fetchImpl, from: 'alerts@example.com' });
  await assert.rejects(() => svc.sendAlertEmail({ ...baseEvent, email: 'bad' }), (err) => {
    assert.equal(err.code, 'BAD_REQUEST');
    assert.equal(err.retryable, false);
    assert.match(err.message, /Invalid `to` field/);
    return true;
  });
});

test('sendAlertEmail treats rate limit as retryable', async () => {
  const fetchImpl = mockFetch(() => ({ status: 429, body: { message: 'Too many requests' }, headers: { 'retry-after': '20' } }));
  const svc = new EmailService({ oneClawService: makeOneClaw('k'), fetchImpl, from: 'alerts@example.com' });
  await assert.rejects(() => svc.sendAlertEmail(baseEvent), (err) => {
    assert.equal(err.code, 'RATE_LIMIT');
    assert.equal(err.retryable, true);
    assert.equal(err.retryAfter, '20');
    return true;
  });
});

test('sendAlertEmail treats 5xx as retryable provider error', async () => {
  const fetchImpl = mockFetch(() => ({ status: 503, body: { message: 'unavailable' } }));
  const svc = new EmailService({ oneClawService: makeOneClaw('k'), fetchImpl, from: 'alerts@example.com' });
  await assert.rejects(() => svc.sendAlertEmail(baseEvent), (err) => {
    assert.equal(err.code, 'PROVIDER_ERROR');
    assert.equal(err.retryable, true);
    return true;
  });
});

test('sendAlertEmail handles network errors as retryable', async () => {
  const fetchImpl = async () => { throw new Error('socket hang up'); };
  const svc = new EmailService({ oneClawService: makeOneClaw('k'), fetchImpl, from: 'alerts@example.com' });
  await assert.rejects(() => svc.sendAlertEmail(baseEvent), (err) => {
    assert.equal(err.code, 'NETWORK_ERROR');
    assert.equal(err.retryable, true);
    return true;
  });
});

test('sendAlertEmail handles timeout as retryable', async () => {
  const fetchImpl = (_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => {
      const e = new Error('aborted');
      e.name = 'AbortError';
      reject(e);
    });
  });
  const svc = new EmailService({ oneClawService: makeOneClaw('k'), fetchImpl, from: 'alerts@example.com', timeoutMs: 20 });
  await assert.rejects(() => svc.sendAlertEmail(baseEvent), (err) => {
    assert.equal(err.code, 'TIMEOUT');
    assert.equal(err.retryable, true);
    return true;
  });
});

test('sendAlertEmail rejects invalid provider response (missing id)', async () => {
  const fetchImpl = mockFetch(() => ({ status: 200, body: { ok: true } }));
  const svc = new EmailService({ oneClawService: makeOneClaw('k'), fetchImpl, from: 'alerts@example.com' });
  await assert.rejects(() => svc.sendAlertEmail(baseEvent), (err) => {
    assert.equal(err.code, 'INVALID_RESPONSE');
    assert.equal(err.retryable, true);
    return true;
  });
});

test('sendAlertEmail does not leak secret in error when fetch throws', async () => {
  const secret = 'SUPER_SECRET_RESEND_KEY';
  const fetchImpl = async () => { throw new Error(`boom ${secret}`); };
  const svc = new EmailService({ oneClawService: makeOneClaw(secret), fetchImpl, from: 'alerts@example.com' });
  await assert.rejects(() => svc.sendAlertEmail(baseEvent), (err) => {
    assert.equal(err.code, 'NETWORK_ERROR');
    assert.doesNotMatch(err.message, /SUPER_SECRET_RESEND_KEY/);
    return true;
  });
});
