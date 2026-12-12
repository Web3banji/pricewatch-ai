import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';

import { createApp } from '../src/server.js';
import { AlertStore } from '../src/services/alertStore.js';

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, () => resolve({ server, port: server.address().port }));
  });
}

function request(port, method, reqPath, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers: {
          'Accept': 'application/json',
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
        },
      },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ res, body: data }));
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function makeApp() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pricewatch-alert-routes-'));
  const alertStore = new AlertStore({
    alertsFile: path.join(dir, 'alerts.json'),
    eventsFile: path.join(dir, 'events.json'),
  });
  // coinGeckoService not needed for alert routes; provide stub to satisfy createApp default wiring guard.
  const app = createApp({
    oneClawService: { getCoinGeckoApiKey: async () => 'x' },
    coinGeckoService: { getPrices: async () => [], getPrice: async () => null, listSupportedAssets: () => [] },
    alertStore,
  });
  return { app, alertStore };
}

test('POST /api/alerts creates alert and GET lists it', async () => {
  const { app } = await makeApp();
  const { server, port } = await listen(app);
  try {
    const create = await request(port, 'POST', '/api/alerts', {
      coinId: 'bitcoin',
      direction: 'above',
      targetPrice: 80000,
      email: 'user@example.com',
    });
    assert.equal(create.res.statusCode, 201);
    const created = JSON.parse(create.body).data;
    assert.equal(created.coinId, 'bitcoin');
    assert.equal(created.triggered, false);

    const list = await request(port, 'GET', '/api/alerts');
    assert.equal(list.res.statusCode, 200);
    const listed = JSON.parse(list.body);
    assert.equal(listed.count, 1);
    assert.equal(listed.data[0].id, created.id);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('GET /api/alerts/:id returns alert and 404 for missing', async () => {
  const { app } = await makeApp();
  const { server, port } = await listen(app);
  try {
    const create = await request(port, 'POST', '/api/alerts', {
      coinId: 'ethereum', direction: 'below', targetPrice: 2000, email: 'a@b.com',
    });
    const id = JSON.parse(create.body).data.id;

    const ok = await request(port, 'GET', `/api/alerts/${id}`);
    assert.equal(ok.res.statusCode, 200);
    assert.equal(JSON.parse(ok.body).data.id, id);

    const missing = await request(port, 'GET', '/api/alerts/alert_nope');
    assert.equal(missing.res.statusCode, 404);
    assert.equal(JSON.parse(missing.body).code, 'NOT_FOUND');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('PATCH /api/alerts/:id updates and validates', async () => {
  const { app } = await makeApp();
  const { server, port } = await listen(app);
  try {
    const create = await request(port, 'POST', '/api/alerts', {
      coinId: 'bitcoin', direction: 'above', targetPrice: 80000, email: 'a@b.com',
    });
    const id = JSON.parse(create.body).data.id;

    const patch = await request(port, 'PATCH', `/api/alerts/${id}`, { targetPrice: 90000, enabled: false });
    assert.equal(patch.res.statusCode, 200);
    const updated = JSON.parse(patch.body).data;
    assert.equal(updated.targetPrice, 90000);
    assert.equal(updated.enabled, false);

    const bad = await request(port, 'PATCH', `/api/alerts/${id}`, { targetPrice: -1 });
    assert.equal(bad.res.statusCode, 400);
    assert.equal(JSON.parse(bad.body).code, 'VALIDATION_ERROR');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('DELETE /api/alerts/:id removes alert', async () => {
  const { app } = await makeApp();
  const { server, port } = await listen(app);
  try {
    const create = await request(port, 'POST', '/api/alerts', {
      coinId: 'solana', direction: 'above', targetPrice: 100, email: 'a@b.com',
    });
    const id = JSON.parse(create.body).data.id;
    const del = await request(port, 'DELETE', `/api/alerts/${id}`);
    assert.equal(del.res.statusCode, 204);

    const missing = await request(port, 'GET', `/api/alerts/${id}`);
    assert.equal(missing.res.statusCode, 404);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('POST /api/alerts rejects invalid input', async () => {
  const { app } = await makeApp();
  const { server, port } = await listen(app);
  try {
    const bad = await request(port, 'POST', '/api/alerts', {
      coinId: 'bitcoin', direction: 'above', targetPrice: 100, email: 'nope',
    });
    assert.equal(bad.res.statusCode, 400);
    const body = JSON.parse(bad.body);
    assert.equal(body.code, 'VALIDATION_ERROR');
    assert.match(body.error, /email/);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('GET /api/alerts/events returns trigger history', async () => {
  const { app, alertStore } = await makeApp();
  // seed an event directly through store (as monitor would)
  const alert = await alertStore.createAlert({ coinId: 'bitcoin', direction: 'above', targetPrice: 1, email: 'a@b.com' });
  await alertStore.recordTrigger({ alert, observedPrice: 2, observedAt: '2026-01-01T00:00:00.000Z' });

  const { server, port } = await listen(app);
  try {
    const res = await request(port, 'GET', '/api/alerts/events');
    assert.equal(res.res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.count, 1);
    assert.equal(body.data[0].alertId, alert.id);
    assert.equal(body.data[0].notificationStatus, 'pending');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
