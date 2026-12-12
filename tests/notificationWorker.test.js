import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';

import { AlertStore } from '../src/services/alertStore.js';
import { NotificationWorker } from '../src/services/notificationWorker.js';

async function makeStore() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pricewatch-notify-'));
  const store = new AlertStore({
    alertsFile: path.join(dir, 'alerts.json'),
    eventsFile: path.join(dir, 'events.json'),
  });
  return { store, dir };
}

function baseEvent(overrides = {}) {
  return {
    id: overrides.id || `evt_${Math.random().toString(16).slice(2)}`,
    alertId: 'alert_1',
    coinId: 'bitcoin',
    direction: 'above',
    targetPrice: 80000,
    email: 'user@example.com',
    observedPrice: 81000,
    triggeredAt: new Date().toISOString(),
    notificationStatus: 'pending',
    notificationAttempts: 0,
    lastAttemptAt: null,
    nextAttemptAt: new Date().toISOString(),
    processingStartedAt: null,
    sentAt: null,
    providerMessageId: null,
    lastError: null,
    ...overrides,
  };
}

async function seedEvent(store, event) {
  // write directly via store internals by using recordTrigger path is complex; seed file instead
  const data = { events: [event] };
  await fs.writeFile(store.eventsFile, JSON.stringify(data, null, 2));
  return event;
}

const silentLogger = { warn() {}, error() {}, info() {}, log() {} };

test('successful delivery marks event sent with provider id', async () => {
  const { store } = await makeStore();
  const event = await seedEvent(store, baseEvent({ id: 'evt_ok' }));
  const emailService = { async sendAlertEmail(e) { assert.equal(e.id, event.id); return { id: 're_123' }; } };
  const worker = new NotificationWorker({ alertStore: store, emailService, logger: silentLogger });

  const res = await worker.processPendingOnce();
  assert.equal(res.sent, 1);
  const [saved] = await store.listEvents();
  assert.equal(saved.notificationStatus, 'sent');
  assert.equal(saved.providerMessageId, 're_123');
  assert.ok(saved.sentAt);
  assert.equal(saved.lastError, null);
});

test('retryable failure schedules retry with backoff and increments attempts', async () => {
  const { store } = await makeStore();
  await seedEvent(store, baseEvent({ id: 'evt_retry', nextAttemptAt: '2026-01-01T00:00:00.000Z' }));
  const emailService = { async sendAlertEmail() { const e = new Error('rate limited'); e.code = 'RATE_LIMIT'; e.retryable = true; throw e; } };
  const worker = new NotificationWorker({
    alertStore: store, emailService, logger: silentLogger,
    maxAttempts: 5, baseRetryDelayMs: 1000, maxRetryDelayMs: 60000,
  });

  const res = await worker.processPendingOnce();
  assert.equal(res.failed, 1);
  assert.equal(res.retryable, true);
  const [saved] = await store.listEvents();
  assert.equal(saved.notificationStatus, 'pending');
  assert.equal(saved.notificationAttempts, 1);
  assert.equal(saved.lastError, 'RATE_LIMIT');
  assert.ok(saved.nextAttemptAt);
  assert.ok(Date.parse(saved.nextAttemptAt) > Date.parse('2026-01-01T00:00:00.000Z'));
});

test('non-retryable failure marks event failed', async () => {
  const { store } = await makeStore();
  await seedEvent(store, baseEvent({ id: 'evt_bad' }));
  const emailService = { async sendAlertEmail() { const e = new Error('bad'); e.code = 'BAD_REQUEST'; e.retryable = false; throw e; } };
  const worker = new NotificationWorker({ alertStore: store, emailService, logger: silentLogger, maxAttempts: 5 });

  await worker.processPendingOnce();
  const [saved] = await store.listEvents();
  assert.equal(saved.notificationStatus, 'failed');
  assert.equal(saved.lastError, 'BAD_REQUEST');
  assert.equal(saved.nextAttemptAt, null);
});

test('max retry attempts enforced', async () => {
  const { store } = await makeStore();
  await seedEvent(store, baseEvent({ id: 'evt_max', notificationAttempts: 4 })); // next attempt will be 5th
  const emailService = { async sendAlertEmail() { const e = new Error('timeout'); e.code = 'TIMEOUT'; e.retryable = true; throw e; } };
  const worker = new NotificationWorker({ alertStore: store, emailService, logger: silentLogger, maxAttempts: 5 });

  await worker.processPendingOnce();
  const [saved] = await store.listEvents();
  assert.equal(saved.notificationStatus, 'failed'); // 5th attempt reached max
  assert.equal(saved.notificationAttempts, 5);
});

test('does not send already-sent events', async () => {
  const { store } = await makeStore();
  await seedEvent(store, baseEvent({ id: 'evt_sent', notificationStatus: 'sent', sentAt: '2026-01-01T00:00:00.000Z', providerMessageId: 're_old' }));
  let calls = 0;
  const emailService = { async sendAlertEmail() { calls += 1; return { id: 're_new' }; } };
  const worker = new NotificationWorker({ alertStore: store, emailService, logger: silentLogger });

  const res = await worker.processPendingOnce();
  assert.equal(res.processed, 0);
  assert.equal(calls, 0);
});

test('recovers stale processing event after restart/timeout', async () => {
  const { store } = await makeStore();
  const stale = baseEvent({
    id: 'evt_stale',
    notificationStatus: 'processing',
    processingStartedAt: '2026-01-01T00:00:00.000Z',
    lastAttemptAt: '2026-01-01T00:00:00.000Z',
    notificationAttempts: 1,
    nextAttemptAt: '2026-01-01T00:00:00.000Z',
  });
  await seedEvent(store, stale);
  const emailService = { async sendAlertEmail() { return { id: 're_recovered' }; } };
  const worker = new NotificationWorker({ alertStore: store, emailService, logger: silentLogger, processingTimeoutMs: 1000 });

  const res = await worker.processPendingOnce();
  assert.equal(res.sent, 1);
  const [saved] = await store.listEvents();
  assert.equal(saved.notificationStatus, 'sent');
  assert.equal(saved.providerMessageId, 're_recovered');
});

test('concurrent workers do not process same event twice', async () => {
  const { store } = await makeStore();
  await seedEvent(store, baseEvent({ id: 'evt_once' }));

  let resolveSend;
  let sendCalls = 0;
  const emailService = {
    async sendAlertEmail() {
      sendCalls += 1;
      await new Promise((r) => { resolveSend = r; });
      return { id: 're_once' };
    },
  };
  const worker = new NotificationWorker({ alertStore: store, emailService, logger: silentLogger });

  const p1 = worker.processPendingOnce();
  // give p1 time to claim
  await new Promise((r) => setTimeout(r, 20));
  const p2 = worker.processPendingOnce(); // should await in-flight / see no pending
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(sendCalls, 1);
  resolveSend();
  await Promise.all([p1, p2]);

  const [saved] = await store.listEvents();
  assert.equal(saved.notificationStatus, 'sent');
  assert.equal(sendCalls, 1);
});

test('legacy not_configured events are treated as pending', async () => {
  const { store } = await makeStore();
  await seedEvent(store, {
    id: 'evt_legacy',
    alertId: 'a1',
    coinId: 'bitcoin',
    direction: 'above',
    targetPrice: 1,
    email: 'u@example.com',
    observedPrice: 2,
    triggeredAt: '2026-01-01T00:00:00.000Z',
    notificationStatus: 'not_configured',
  });
  const emailService = { async sendAlertEmail() { return { id: 're_legacy' }; } };
  const worker = new NotificationWorker({ alertStore: store, emailService, logger: silentLogger });

  const res = await worker.processPendingOnce();
  assert.equal(res.sent, 1);
  const [saved] = await store.listEvents();
  assert.equal(saved.notificationStatus, 'sent');
});

test('worker start/stop is idempotent', async () => {
  const { store } = await makeStore();
  let calls = 0;
  const emailService = { async sendAlertEmail() { calls += 1; return { id: 'x' }; } };
  const worker = new NotificationWorker({ alertStore: store, emailService, logger: silentLogger, pollIntervalMs: 10 });

  assert.equal(worker.start(), true);
  assert.equal(worker.start(), false);
  await new Promise((r) => setTimeout(r, 30));
  worker.stop();
  const atStop = calls;
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(calls, atStop);
});

test('email failure does not prevent monitor from recording trigger (separation)', async () => {
  // This test validates separation by running monitor with a store that records trigger
  // and a worker whose email service always fails; trigger event still exists as pending/failed.
  const { store } = await makeStore();
  const alert = await store.createAlert({ coinId: 'bitcoin', direction: 'above', targetPrice: 80000, email: 'a@b.com' });
  const { AlertMonitorService } = await import('../src/services/alertMonitorService.js');
  const cg = { async getPrices(ids) { return ids.map((id) => ({ id, price: this._p })); }, _p: 79000 };
  const monitor = new AlertMonitorService({ coinGeckoService: cg, alertStore: store, logger: silentLogger });
  await monitor.checkAlertsOnce(); // baseline
  cg._p = 81000;
  await monitor.checkAlertsOnce(); // trigger recorded

  const eventsBefore = await store.listEvents();
  assert.equal(eventsBefore.length, 1);
  assert.equal(eventsBefore[0].notificationStatus, 'pending');

  // worker fails to send
  const emailService = { async sendAlertEmail() { const e = new Error('down'); e.code = 'NETWORK_ERROR'; e.retryable = true; throw e; } };
  const worker = new NotificationWorker({ alertStore: store, emailService, logger: silentLogger, maxAttempts: 2, baseRetryDelayMs: 1000 });
  await worker.processPendingOnce();

  const eventsAfter = await store.listEvents();
  assert.equal(eventsAfter.length, 1);
  assert.equal(eventsAfter[0].notificationStatus, 'pending'); // retry scheduled, but event preserved
  assert.equal(eventsAfter[0].lastError, 'NETWORK_ERROR');
  // alert remains triggered
  const a = await store.getAlert(alert.id);
  assert.equal(a.triggered, true);
});
