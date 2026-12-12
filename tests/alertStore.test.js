import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';

import { AlertStore, AlertStoreError } from '../src/services/alertStore.js';

async function makeStore() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pricewatch-alerts-'));
  return new AlertStore({
    alertsFile: path.join(dir, 'alerts.json'),
    eventsFile: path.join(dir, 'events.json'),
  });
}

function baseAlert(overrides = {}) {
  return {
    coinId: 'bitcoin',
    direction: 'above',
    targetPrice: 80000,
    email: 'user@example.com',
    ...overrides,
  };
}

test('createAlert persists alert with required fields and defaults', async () => {
  const store = await makeStore();
  const alert = await store.createAlert(baseAlert());
  assert.match(alert.id, /^alert_/);
  assert.equal(alert.coinId, 'bitcoin');
  assert.equal(alert.direction, 'above');
  assert.equal(alert.targetPrice, 80000);
  assert.equal(alert.email, 'user@example.com');
  assert.equal(alert.enabled, true);
  assert.equal(alert.previousPrice, null);
  assert.equal(alert.lastCheckedAt, null);
  assert.equal(alert.triggered, false);
  assert.equal(alert.triggeredAt, null);
  assert.ok(Date.parse(alert.createdAt));
  assert.ok(Date.parse(alert.updatedAt));

  const listed = await store.listAlerts();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, alert.id);
});

test('getAlert returns alert and 404 for missing', async () => {
  const store = await makeStore();
  const created = await store.createAlert(baseAlert());
  const got = await store.getAlert(created.id);
  assert.equal(got.id, created.id);
  await assert.rejects(() => store.getAlert('alert_missing'), (err) => {
    assert(err instanceof AlertStoreError);
    assert.equal(err.code, 'NOT_FOUND');
    assert.equal(err.status, 404);
    return true;
  });
});

test('updateAlert updates fields and persists', async () => {
  const store = await makeStore();
  const created = await store.createAlert(baseAlert());
  const updated = await store.updateAlert(created.id, { targetPrice: 90000, email: 'new@example.com' });
  assert.equal(updated.targetPrice, 90000);
  assert.equal(updated.email, 'new@example.com');
  assert.equal(updated.coinId, 'bitcoin');
  assert.notEqual(updated.updatedAt, created.updatedAt);
  const got = await store.getAlert(created.id);
  assert.equal(got.targetPrice, 90000);
});

test('deleteAlert removes alert', async () => {
  const store = await makeStore();
  const created = await store.createAlert(baseAlert());
  await store.deleteAlert(created.id);
  const listed = await store.listAlerts();
  assert.equal(listed.length, 0);
  await assert.rejects(() => store.getAlert(created.id), /not found/i);
});

test('enable/disable alert via update', async () => {
  const store = await makeStore();
  const created = await store.createAlert(baseAlert({ enabled: true }));
  const disabled = await store.updateAlert(created.id, { enabled: false });
  assert.equal(disabled.enabled, false);
  const enabled = await store.updateAlert(created.id, { enabled: true });
  assert.equal(enabled.enabled, true);
  // re-enable resets baseline/trigger state
  assert.equal(enabled.previousPrice, null);
  assert.equal(enabled.triggered, false);
});

test('validation rejects invalid inputs', async () => {
  const store = await makeStore();
  const bad = [
    {},
    { coinId: 'nope', direction: 'above', targetPrice: 1, email: 'a@b.com' },
    { coinId: 'bitcoin', direction: 'sideways', targetPrice: 1, email: 'a@b.com' },
    { coinId: 'bitcoin', direction: 'above', targetPrice: 0, email: 'a@b.com' },
    { coinId: 'bitcoin', direction: 'above', targetPrice: -5, email: 'a@b.com' },
    { coinId: 'bitcoin', direction: 'above', targetPrice: 'x', email: 'a@b.com' },
    { coinId: 'bitcoin', direction: 'above', targetPrice: 1, email: 'not-an-email' },
    { coinId: 'bitcoin', direction: 'above', targetPrice: 1, email: 'a@b.com', enabled: 'yes' },
  ];
  for (const input of bad) {
    await assert.rejects(() => store.createAlert(input), (err) => {
      assert(err instanceof AlertStoreError);
      assert.equal(err.code, 'VALIDATION_ERROR');
      assert.equal(err.status, 400);
      return true;
    });
  }
});

test('updateAlert rejects unknown fields and empty patch', async () => {
  const store = await makeStore();
  const created = await store.createAlert(baseAlert());
  await assert.rejects(() => store.updateAlert(created.id, { foo: 'bar' }), (err) => {
    assert.equal(err.code, 'VALIDATION_ERROR');
    return true;
  });
  await assert.rejects(() => store.updateAlert(created.id, {}), (err) => {
    assert.equal(err.code, 'VALIDATION_ERROR');
    return true;
  });
});

test('editing threshold/coin/direction resets baseline and trigger state', async () => {
  const store = await makeStore();
  const created = await store.createAlert(baseAlert());
  // simulate triggered state
  await store.markChecked(created.id, { previousPrice: 79000, lastCheckedAt: new Date().toISOString() });
  await store.recordTrigger({ alert: { ...created, previousPrice: 79000 }, observedPrice: 81000, observedAt: new Date().toISOString() });
  const triggered = await store.getAlert(created.id);
  assert.equal(triggered.triggered, true);
  assert.equal(triggered.previousPrice, 81000);

  const updated = await store.updateAlert(created.id, { targetPrice: 85000 });
  assert.equal(updated.triggered, false);
  assert.equal(updated.triggeredAt, null);
  assert.equal(updated.previousPrice, null);
  assert.equal(updated.lastCheckedAt, null);
});

test('recordTrigger stores event and marks alert triggered (notification not configured)', async () => {
  const store = await makeStore();
  const alert = await store.createAlert(baseAlert());
  const event = await store.recordTrigger({ alert, observedPrice: 81000, observedAt: '2026-01-01T00:00:00.000Z' });
  assert.match(event.id, /^evt_/);
  assert.equal(event.alertId, alert.id);
  assert.equal(event.coinId, 'bitcoin');
  assert.equal(event.direction, 'above');
  assert.equal(event.targetPrice, 80000);
  assert.equal(event.observedPrice, 81000);
  assert.equal(event.triggeredAt, '2026-01-01T00:00:00.000Z');
  assert.equal(event.notificationStatus, 'pending');
  assert.equal(event.notificationAttempts, 0);
  assert.ok(event.nextAttemptAt);

  const after = await store.getAlert(alert.id);
  assert.equal(after.triggered, true);
  assert.equal(after.triggeredAt, '2026-01-01T00:00:00.000Z');
  assert.equal(after.lastTriggeredPrice, 81000);

  const events = await store.listEvents();
  assert.equal(events.length, 1);
});

test('recordTrigger does not duplicate when alert already triggered', async () => {
  const store = await makeStore();
  const alert = await store.createAlert(baseAlert());
  const first = await store.recordTrigger({ alert, observedPrice: 81000, observedAt: '2026-01-01T00:00:00.000Z' });
  const second = await store.recordTrigger({ alert, observedPrice: 82000, observedAt: '2026-01-01T00:01:00.000Z' });
  assert.ok(first);
  assert.equal(second, null);
  const events = await store.listEvents();
  assert.equal(events.length, 1);
});
