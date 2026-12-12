import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';

import { AlertStore } from '../src/services/alertStore.js';
import { AlertMonitorService, isThresholdCrossed } from '../src/services/alertMonitorService.js';

async function makeStore() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pricewatch-monitor-'));
  const store = new AlertStore({
    alertsFile: path.join(dir, 'alerts.json'),
    eventsFile: path.join(dir, 'events.json'),
  });
  return { store, dir };
}

function mockCoinGecko(pricesByCycle) {
  let i = 0;
  return {
    calls: [],
    async getPrices(ids) {
      this.calls.push([...ids]);
      const cycle = pricesByCycle[Math.min(i, pricesByCycle.length - 1)];
      i += 1;
      if (cycle instanceof Error) throw cycle;
      return ids.map((id) => ({ id, price: cycle[id] }));
    },
  };
}

const silentLogger = { warn() {}, error() {}, info() {}, log() {} };

test('isThresholdCrossed semantics', () => {
  // above: crosses when prev < target and curr >= target
  assert.equal(isThresholdCrossed('above', 100, 90, 100), true);
  assert.equal(isThresholdCrossed('above', 100, 90, 110), true);
  assert.equal(isThresholdCrossed('above', 100, 100, 110), false); // already at/above
  assert.equal(isThresholdCrossed('above', 100, 110, 120), false);
  // below: crosses when prev > target and curr <= target
  assert.equal(isThresholdCrossed('below', 100, 110, 100), true);
  assert.equal(isThresholdCrossed('below', 100, 110, 90), true);
  assert.equal(isThresholdCrossed('below', 100, 100, 90), false); // already at/below
  assert.equal(isThresholdCrossed('below', 100, 90, 80), false);
  // no baseline
  assert.equal(isThresholdCrossed('above', 100, null, 120), false);
  assert.equal(isThresholdCrossed('below', 100, undefined, 80), false);
});

test('first observation establishes baseline (no trigger)', async () => {
  const { store } = await makeStore();
  const alert = await store.createAlert({ coinId: 'bitcoin', direction: 'above', targetPrice: 80000, email: 'a@b.com' });
  const cg = mockCoinGecko([{ bitcoin: 90000 }]); // already above target on first observation
  const monitor = new AlertMonitorService({ coinGeckoService: cg, alertStore: store, logger: silentLogger });

  const res = await monitor.checkAlertsOnce();
  assert.equal(res.checked, 1);
  assert.equal(res.triggered, 0);

  const after = await store.getAlert(alert.id);
  assert.equal(after.previousPrice, 90000);
  assert.equal(after.triggered, false);
  assert.ok(after.lastCheckedAt);
  const events = await store.listEvents();
  assert.equal(events.length, 0);
});

test('above-threshold crossing triggers once', async () => {
  const { store } = await makeStore();
  await store.createAlert({ coinId: 'bitcoin', direction: 'above', targetPrice: 80000, email: 'a@b.com' });
  const cg = mockCoinGecko([
    { bitcoin: 79000 }, // baseline
    { bitcoin: 80000 }, // crosses (equality)
    { bitcoin: 81000 }, // stays above - no re-trigger
  ]);
  const monitor = new AlertMonitorService({ coinGeckoService: cg, alertStore: store, logger: silentLogger });

  await monitor.checkAlertsOnce();
  let events = await store.listEvents();
  assert.equal(events.length, 0);

  await monitor.checkAlertsOnce();
  events = await store.listEvents();
  assert.equal(events.length, 1);
  assert.equal(events[0].direction, 'above');
  assert.equal(events[0].observedPrice, 80000);
  assert.equal(events[0].notificationStatus, 'pending');

  await monitor.checkAlertsOnce();
  events = await store.listEvents();
  assert.equal(events.length, 1); // no duplicate
});

test('below-threshold crossing triggers once', async () => {
  const { store } = await makeStore();
  await store.createAlert({ coinId: 'bitcoin', direction: 'below', targetPrice: 80000, email: 'a@b.com' });
  const cg = mockCoinGecko([
    { bitcoin: 81000 }, // baseline
    { bitcoin: 79000 }, // crosses below
    { bitcoin: 78000 }, // stays below
  ]);
  const monitor = new AlertMonitorService({ coinGeckoService: cg, alertStore: store, logger: silentLogger });

  await monitor.checkAlertsOnce();
  await monitor.checkAlertsOnce();
  let events = await store.listEvents();
  assert.equal(events.length, 1);
  assert.equal(events[0].direction, 'below');
  assert.equal(events[0].observedPrice, 79000);

  await monitor.checkAlertsOnce();
  events = await store.listEvents();
  assert.equal(events.length, 1);
});

test('no trigger when threshold is not crossed', async () => {
  const { store } = await makeStore();
  await store.createAlert({ coinId: 'bitcoin', direction: 'above', targetPrice: 80000, email: 'a@b.com' });
  const cg = mockCoinGecko([
    { bitcoin: 70000 },
    { bitcoin: 75000 },
    { bitcoin: 79999 },
  ]);
  const monitor = new AlertMonitorService({ coinGeckoService: cg, alertStore: store, logger: silentLogger });

  await monitor.checkAlertsOnce();
  await monitor.checkAlertsOnce();
  await monitor.checkAlertsOnce();
  const events = await store.listEvents();
  assert.equal(events.length, 0);
});

test('multiple alerts evaluated; disabled alerts skipped', async () => {
  const { store } = await makeStore();
  await store.createAlert({ coinId: 'bitcoin', direction: 'above', targetPrice: 80000, email: 'a@b.com' });
  const disabled = await store.createAlert({ coinId: 'ethereum', direction: 'above', targetPrice: 3000, email: 'a@b.com' });
  await store.updateAlert(disabled.id, { enabled: false });
  await store.createAlert({ coinId: 'ethereum', direction: 'below', targetPrice: 3000, email: 'a@b.com' });

  const cg = mockCoinGecko([
    { bitcoin: 79000, ethereum: 3100 }, // baselines
    { bitcoin: 81000, ethereum: 2900 }, // both cross (disabled one would have crossed but is skipped)
  ]);
  const monitor = new AlertMonitorService({ coinGeckoService: cg, alertStore: store, logger: silentLogger });

  await monitor.checkAlertsOnce();
  await monitor.checkAlertsOnce();

  const events = await store.listEvents();
  assert.equal(events.length, 2);
  const ids = events.map((e) => e.coinId).sort();
  assert.deepEqual(ids, ['bitcoin', 'ethereum']);
  // ensure disabled alert never got a check recorded
  const disabledAfter = await store.getAlert(disabled.id);
  assert.equal(disabledAfter.lastCheckedAt, null);
  assert.equal(disabledAfter.triggered, false);
});

test('edited alert resets baseline so stale price cannot false-trigger', async () => {
  const { store } = await makeStore();
  const alert = await store.createAlert({ coinId: 'bitcoin', direction: 'above', targetPrice: 80000, email: 'a@b.com' });
  const cg = mockCoinGecko([
    { bitcoin: 79000 }, // baseline
    { bitcoin: 79000 }, // still below (no cross)
    { bitcoin: 85000 }, // would cross new target, but should be treated as baseline after edit
    { bitcoin: 86000 }, // no crossing (already above baseline now)
  ]);
  const monitor = new AlertMonitorService({ coinGeckoService: cg, alertStore: store, logger: silentLogger });

  await monitor.checkAlertsOnce(); // baseline 79000
  await monitor.checkAlertsOnce(); // no cross
  await store.updateAlert(alert.id, { targetPrice: 82000 }); // reset baseline
  await monitor.checkAlertsOnce(); // baseline 85000 (NOT a trigger)
  let events = await store.listEvents();
  assert.equal(events.length, 0);

  await monitor.checkAlertsOnce(); // 86000, prev 85000 => no crossing (prev already >= target? 85000 >= 82000 is true)
  events = await store.listEvents();
  assert.equal(events.length, 0);
});

test('re-enabling alert resets baseline and allows new detection cycle', async () => {
  const { store } = await makeStore();
  const alert = await store.createAlert({ coinId: 'bitcoin', direction: 'above', targetPrice: 80000, email: 'a@b.com' });
  const cg = mockCoinGecko([
    { bitcoin: 79000 }, // baseline
    { bitcoin: 81000 }, // crosses -> trigger
    // (no price fetch while alert is triggered; getEnabledAlerts skips it)
    { bitcoin: 79000 }, // baseline after re-enable
    { bitcoin: 81000 }, // crosses again -> second trigger
  ]);
  const monitor = new AlertMonitorService({ coinGeckoService: cg, alertStore: store, logger: silentLogger });

  await monitor.checkAlertsOnce();
  await monitor.checkAlertsOnce();
  let events = await store.listEvents();
  assert.equal(events.length, 1);

  // disable then re-enable (resets baseline/trigger state per spec)
  await store.updateAlert(alert.id, { enabled: false });
  await store.updateAlert(alert.id, { enabled: true });
  const afterReenable = await store.getAlert(alert.id);
  assert.equal(afterReenable.triggered, false);
  assert.equal(afterReenable.previousPrice, null);

  await monitor.checkAlertsOnce(); // baseline
  await monitor.checkAlertsOnce(); // cross
  events = await store.listEvents();
  assert.equal(events.length, 2);
});

test('CoinGecko failure does not crash and next cycle works', async () => {
  const { store } = await makeStore();
  await store.createAlert({ coinId: 'bitcoin', direction: 'above', targetPrice: 80000, email: 'a@b.com' });
  const cg = mockCoinGecko([
    { bitcoin: 79000 }, // baseline
    new Error('temporary outage'),
    { bitcoin: 81000 }, // recovers and crosses
  ]);
  const monitor = new AlertMonitorService({ coinGeckoService: cg, alertStore: store, logger: silentLogger });

  await monitor.checkAlertsOnce();
  const r2 = await monitor.checkAlertsOnce(); // failure
  assert.equal(r2.triggered, 0);
  assert.ok(r2.error);
  const r3 = await monitor.checkAlertsOnce(); // recovers
  assert.equal(r3.triggered, 1);
  const events = await store.listEvents();
  assert.equal(events.length, 1);
});

test('overlapping poll prevention: concurrent checkAlertsOnce shares one run', async () => {
  const { store } = await makeStore();
  await store.createAlert({ coinId: 'bitcoin', direction: 'above', targetPrice: 80000, email: 'a@b.com' });

  let resolveFetch;
  let fetchCalls = 0;
  const cg = {
    async getPrices(ids) {
      fetchCalls += 1;
      await new Promise((r) => { resolveFetch = r; });
      return ids.map((id) => ({ id, price: 79000 }));
    },
  };
  const monitor = new AlertMonitorService({ coinGeckoService: cg, alertStore: store, logger: silentLogger });

  const p1 = monitor.checkAlertsOnce();
  const p2 = monitor.checkAlertsOnce();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fetchCalls, 1);
  resolveFetch();
  await Promise.all([p1, p2]);
  assert.equal(fetchCalls, 1);
});

test('scheduler start/stop is idempotent and does not overlap', async () => {
  const { store } = await makeStore();
  await store.createAlert({ coinId: 'bitcoin', direction: 'above', targetPrice: 80000, email: 'a@b.com' });

  let active = 0;
  let maxActive = 0;
  let calls = 0;
  const cg = {
    async getPrices(ids) {
      active += 1;
      maxActive = Math.max(maxActive, active);
      calls += 1;
      await new Promise((r) => setTimeout(r, 30));
      active -= 1;
      return ids.map((id) => ({ id, price: 79000 }));
    },
  };
  const monitor = new AlertMonitorService({ coinGeckoService: cg, alertStore: store, pollIntervalMs: 10, logger: silentLogger });

  assert.equal(monitor.start(), true);
  assert.equal(monitor.start(), false); // no duplicate start
  await new Promise((r) => setTimeout(r, 120));
  monitor.stop();
  const callsAtStop = calls;
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(calls, callsAtStop); // no more ticks after stop
  assert.equal(maxActive, 1); // no overlap
  assert.ok(calls >= 2);
});

test('trigger history survives restart (new store/monitor instances)', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pricewatch-restart-'));
  const alertsFile = path.join(dir, 'alerts.json');
  const eventsFile = path.join(dir, 'events.json');

  const store1 = new AlertStore({ alertsFile, eventsFile });
  await store1.createAlert({ coinId: 'bitcoin', direction: 'above', targetPrice: 80000, email: 'a@b.com' });
  const cg1 = mockCoinGecko([{ bitcoin: 79000 }, { bitcoin: 81000 }]);
  const mon1 = new AlertMonitorService({ coinGeckoService: cg1, alertStore: store1, logger: silentLogger });
  await mon1.checkAlertsOnce();
  await mon1.checkAlertsOnce();
  const events1 = await store1.listEvents();
  assert.equal(events1.length, 1);

  // "Restart": new instances pointing at same files
  const store2 = new AlertStore({ alertsFile, eventsFile });
  const cg2 = mockCoinGecko([{ bitcoin: 82000 }, { bitcoin: 83000 }]);
  const mon2 = new AlertMonitorService({ coinGeckoService: cg2, alertStore: store2, logger: silentLogger });
  await mon2.checkAlertsOnce();
  await mon2.checkAlertsOnce();

  const events2 = await store2.listEvents();
  assert.equal(events2.length, 1); // no duplicate after restart
  const alerts2 = await store2.listAlerts();
  assert.equal(alerts2[0].triggered, true);
});
