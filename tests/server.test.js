import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { createApp } from '../src/server.js';
import { config } from '../src/config/config.js';

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, () => {
      const { port } = server.address();
      resolve({ server, port });
    });
  });
}

function get(port, path) {
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port, path }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => resolve({ res, body }));
    });
    req.on('error', reject);
  });
}

test('GET /api/health returns ok payload', async () => {
  const app = createApp();
  const { server, port } = await listen(app);
  try {
    const { res, body } = await get(port, '/api/health');
    assert.equal(res.statusCode, 200);
    assert.match(res.headers['content-type'] || '', /application\/json/);
    const data = JSON.parse(body);
    assert.equal(data.status, 'ok');
    assert.equal(data.service, 'pricewatch-ai');
    assert.ok(typeof data.timestamp === 'string' && !Number.isNaN(Date.parse(data.timestamp)));
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('GET / serves index.html', async () => {
  const app = createApp();
  const { server, port } = await listen(app);
  try {
    const { res, body } = await get(port, '/');
    assert.equal(res.statusCode, 200);
    assert.match(res.headers['content-type'] || '', /text\/html/);
    assert.match(body, /PriceWatch AI/);
    assert.match(body, /id="view-overview"/);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('GET /css/styles.css is served as static asset', async () => {
  const app = createApp();
  const { server, port } = await listen(app);
  try {
    const { res, body } = await get(port, '/css/styles.css');
    assert.equal(res.statusCode, 200);
    assert.match(res.headers['content-type'] || '', /text\/css/);
    assert.match(body, /--bg:/);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('unknown /api route returns 404 JSON', async () => {
  const app = createApp();
  const { server, port } = await listen(app);
  try {
    const { res, body } = await get(port, '/api/nope');
    assert.equal(res.statusCode, 404);
    const data = JSON.parse(body);
    assert.equal(data.error, 'Not found');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('config exposes expected defaults', () => {
  assert.equal(typeof config.port, 'number');
  assert.equal(typeof config.paths.public, 'string');
  assert.equal(typeof config.paths.data, 'string');
});
