import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { CoinGeckoService, CoinGeckoError } from '../src/services/coinGeckoService.js';
import { createApp } from '../src/server.js';

const SUPPORTED = {
  bitcoin: { id: 'bitcoin', symbol: 'btc', name: 'Bitcoin' },
  ethereum: { id: 'ethereum', symbol: 'eth', name: 'Ethereum' },
  solana: { id: 'solana', symbol: 'sol', name: 'Solana' },
  binancecoin: { id: 'binancecoin', symbol: 'bnb', name: 'BNB' },
  ripple: { id: 'ripple', symbol: 'xrp', name: 'XRP' },
  dogecoin: { id: 'dogecoin', symbol: 'doge', name: 'Dogecoin' },
};

function makeOneClaw(key = 'test-coingecko-key') {
  return {
    calls: 0,
    async getCoinGeckoApiKey() {
      this.calls += 1;
      if (key === null) throw new Error('missing');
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
      async text() {
        return typeof res.body === 'string' ? res.body : JSON.stringify(res.body);
      },
    };
  };
  fn.calls = calls;
  return fn;
}

function priceBody(overrides = {}) {
  return {
    bitcoin: { usd: 101000, usd_24h_change: 1.23, last_updated_at: 1760000000, ...overrides.bitcoin },
    ethereum: { usd: 3400.5, usd_24h_change: -0.5, last_updated_at: 1760000001, ...overrides.ethereum },
    solana: { usd: 150.12, usd_24h_change: 2.2, last_updated_at: 1760000002, ...overrides.solana },
    binancecoin: { usd: 600.1, usd_24h_change: 0.1, last_updated_at: 1760000003, ...overrides.binancecoin },
    ripple: { usd: 0.62, usd_24h_change: -1.1, last_updated_at: 1760000004, ...overrides.ripple },
    dogecoin: { usd: 0.16, usd_24h_change: 5.5, last_updated_at: 1760000005, ...overrides.dogecoin },
  };
}

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, () => resolve({ server, port: server.address().port }));
  });
}
function get(port, path) {
  return new Promise((resolve, reject) => {
    http.get({ hostname: '127.0.0.1', port, path }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ res, body }));
    }).on('error', reject);
  });
}

test('getPrice returns normalized data for a supported asset', async () => {
  const fetchImpl = mockFetch(() => ({ status: 200, body: priceBody() }));
  const svc = new CoinGeckoService({ oneClawService: makeOneClaw(), fetchImpl, supportedAssets: SUPPORTED, cacheTtlMs: 1000 });

  const p = await svc.getPrice('bitcoin');
  assert.deepEqual(p, {
    id: 'bitcoin',
    symbol: 'btc',
    name: 'Bitcoin',
    currency: 'usd',
    price: 101000,
    change24hPct: 1.23,
    lastUpdatedAt: new Date(1760000000 * 1000).toISOString(),
  });
  assert.equal(fetchImpl.calls.length, 1);
  assert.match(fetchImpl.calls[0].url, /\/simple\/price\?/);
  assert.match(fetchImpl.calls[0].url, /ids=bitcoin/);
  assert.match(fetchImpl.calls[0].url, /vs_currencies=usd/);
  assert.match(fetchImpl.calls[0].url, /include_24hr_change=true/);
  assert.match(fetchImpl.calls[0].url, /include_last_updated_at=true/);
  assert.equal(fetchImpl.calls[0].options.headers['x-cg-demo-api-key'], 'test-coingecko-key');
});

test('getPrices returns normalized data for multiple assets in requested order', async () => {
  const fetchImpl = mockFetch(() => ({ status: 200, body: priceBody() }));
  const svc = new CoinGeckoService({ oneClawService: makeOneClaw(), fetchImpl, supportedAssets: SUPPORTED });

  const prices = await svc.getPrices(['ethereum', 'bitcoin', 'solana']);
  assert.deepEqual(prices.map((p) => p.id), ['ethereum', 'bitcoin', 'solana']);
  assert.equal(prices[0].symbol, 'eth');
  assert.equal(prices[1].price, 101000);
  assert.equal(prices[2].name, 'Solana');
  // single upstream call for the batch
  assert.equal(fetchImpl.calls.length, 1);
  assert.match(fetchImpl.calls[0].url, /ids=bitcoin%2Cethereum%2Csolana|ids=bitcoin,ethereum,solana|ids=/);
});

test('uses CoinGecko key from oneClawService (no direct secret handling)', async () => {
  const oneClaw = makeOneClaw('cg-key-123');
  const fetchImpl = mockFetch(() => ({ status: 200, body: priceBody() }));
  const svc = new CoinGeckoService({ oneClawService: oneClaw, fetchImpl, supportedAssets: SUPPORTED });
  await svc.getPrice('bitcoin');
  assert.equal(oneClaw.calls, 1);
  assert.equal(fetchImpl.calls[0].options.headers['x-cg-demo-api-key'], 'cg-key-123');
});

test('missing/empty API key throws MISSING_API_KEY', async () => {
  const fetchImpl = mockFetch(() => ({ status: 200, body: priceBody() }));
  const svc = new CoinGeckoService({ oneClawService: makeOneClaw(''), fetchImpl, supportedAssets: SUPPORTED });
  await assert.rejects(() => svc.getPrice('bitcoin'), (err) => {
    assert(err instanceof CoinGeckoError);
    assert.equal(err.code, 'MISSING_API_KEY');
    return true;
  });
  assert.equal(fetchImpl.calls.length, 0);
});

test('401 auth failure maps to AUTH_ERROR', async () => {
  const fetchImpl = mockFetch(() => ({ status: 401, body: { error: 'unauthorized' } }));
  const svc = new CoinGeckoService({ oneClawService: makeOneClaw(), fetchImpl, supportedAssets: SUPPORTED });
  await assert.rejects(() => svc.getPrice('bitcoin'), (err) => {
    assert.equal(err.code, 'AUTH_ERROR');
    assert.equal(err.status, 502);
    return true;
  });
});

test('429 rate limit maps to RATE_LIMIT', async () => {
  const fetchImpl = mockFetch(() => ({ status: 429, body: { error: 'rate limited' }, headers: { 'retry-after': '30' } }));
  const svc = new CoinGeckoService({ oneClawService: makeOneClaw(), fetchImpl, supportedAssets: SUPPORTED });
  await assert.rejects(() => svc.getPrice('bitcoin'), (err) => {
    assert.equal(err.code, 'RATE_LIMIT');
    assert.equal(err.retryAfter, '30');
    return true;
  });
});

test('network timeout maps to TIMEOUT', async () => {
  const fetchImpl = async (_url, options) => {
    return new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => {
        const e = new Error('aborted');
        e.name = 'AbortError';
        reject(e);
      });
    });
  };
  const svc = new CoinGeckoService({ oneClawService: makeOneClaw(), fetchImpl, supportedAssets: SUPPORTED, timeoutMs: 20 });
  await assert.rejects(() => svc.getPrice('bitcoin'), (err) => {
    assert.equal(err.code, 'TIMEOUT');
    assert.equal(err.status, 504);
    return true;
  });
});

test('invalid JSON response maps to INVALID_RESPONSE', async () => {
  const fetchImpl = mockFetch(() => ({ status: 200, body: null, jsonThrows: true }));
  const svc = new CoinGeckoService({ oneClawService: makeOneClaw(), fetchImpl, supportedAssets: SUPPORTED });
  await assert.rejects(() => svc.getPrice('bitcoin'), (err) => {
    assert.equal(err.code, 'INVALID_RESPONSE');
    return true;
  });
});

test('unexpected response shape maps to INVALID_RESPONSE', async () => {
  const fetchImpl = mockFetch(() => ({ status: 200, body: { bitcoin: { nope: true } } }));
  const svc = new CoinGeckoService({ oneClawService: makeOneClaw(), fetchImpl, supportedAssets: SUPPORTED });
  await assert.rejects(() => svc.getPrice('bitcoin'), (err) => {
    assert.equal(err.code, 'INVALID_RESPONSE');
    return true;
  });
});

test('unsupported asset is rejected', async () => {
  const fetchImpl = mockFetch(() => ({ status: 200, body: priceBody() }));
  const svc = new CoinGeckoService({ oneClawService: makeOneClaw(), fetchImpl, supportedAssets: SUPPORTED });
  await assert.rejects(() => svc.getPrice('not-a-coin'), (err) => {
    assert.equal(err.code, 'UNSUPPORTED_ASSET');
    assert.equal(err.status, 400);
    return true;
  });
  assert.equal(fetchImpl.calls.length, 0);
});

test('cache prevents repeated upstream requests within TTL', async () => {
  let n = 0;
  const fetchImpl = mockFetch(() => {
    n += 1;
    return { status: 200, body: priceBody({ bitcoin: { usd: 100 + n } }) };
  });
  const svc = new CoinGeckoService({ oneClawService: makeOneClaw(), fetchImpl, supportedAssets: SUPPORTED, cacheTtlMs: 5000 });

  const a = await svc.getPrice('bitcoin');
  const b = await svc.getPrice('bitcoin');
  assert.equal(a.price, 101);
  assert.equal(b.price, 101); // cached
  assert.equal(fetchImpl.calls.length, 1);
});

test('cache expires after TTL', async () => {
  let n = 0;
  const fetchImpl = mockFetch(() => {
    n += 1;
    return { status: 200, body: priceBody({ bitcoin: { usd: 100 + n } }) };
  });
  const svc = new CoinGeckoService({ oneClawService: makeOneClaw(), fetchImpl, supportedAssets: SUPPORTED, cacheTtlMs: 5 });

  const a = await svc.getPrice('bitcoin');
  await new Promise((r) => setTimeout(r, 15));
  const b = await svc.getPrice('bitcoin');
  assert.equal(a.price, 101);
  assert.equal(b.price, 102);
  assert.equal(fetchImpl.calls.length, 2);
});

test('concurrent identical requests are deduped into one upstream call', async () => {
  let resolveFetch;
  const fetchImpl = mockFetch(() => new Promise((resolve) => {
    resolveFetch = () => resolve({ status: 200, body: priceBody() });
  }));
  const svc = new CoinGeckoService({ oneClawService: makeOneClaw(), fetchImpl, supportedAssets: SUPPORTED, cacheTtlMs: 1000 });

  const p1 = svc.getPrice('bitcoin');
  const p2 = svc.getPrice('bitcoin');
  const p3 = svc.getPrices(['bitcoin']);
  // let the request start
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fetchImpl.calls.length, 1);
  resolveFetch();
  const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
  assert.equal(r1.price, 101000);
  assert.equal(r2.price, 101000);
  assert.equal(r3[0].price, 101000);
  assert.equal(fetchImpl.calls.length, 1);
});

test('GET /api/prices returns supported prices (mocked service)', async () => {
  const fetchImpl = mockFetch(() => ({ status: 200, body: priceBody() }));
  const svc = new CoinGeckoService({ oneClawService: makeOneClaw(), fetchImpl, supportedAssets: SUPPORTED });
  const app = createApp({ oneClawService: makeOneClaw(), coinGeckoService: svc });
  const { server, port } = await listen(app);
  try {
    const { res, body } = await get(port, '/api/prices?ids=bitcoin,ethereum');
    assert.equal(res.statusCode, 200);
    const data = JSON.parse(body);
    assert.equal(data.count, 2);
    assert.deepEqual(data.data.map((p) => p.id), ['bitcoin', 'ethereum']);
    assert.equal(data.currency, 'usd');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('GET /api/prices/:coinId returns single price', async () => {
  const fetchImpl = mockFetch(() => ({ status: 200, body: priceBody() }));
  const svc = new CoinGeckoService({ oneClawService: makeOneClaw(), fetchImpl, supportedAssets: SUPPORTED });
  const app = createApp({ oneClawService: makeOneClaw(), coinGeckoService: svc });
  const { server, port } = await listen(app);
  try {
    const { res, body } = await get(port, '/api/prices/solana');
    assert.equal(res.statusCode, 200);
    const data = JSON.parse(body);
    assert.equal(data.data.id, 'solana');
    assert.equal(data.data.symbol, 'sol');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('GET /api/prices/:coinId rejects unsupported asset with 400', async () => {
  const fetchImpl = mockFetch(() => ({ status: 200, body: priceBody() }));
  const svc = new CoinGeckoService({ oneClawService: makeOneClaw(), fetchImpl, supportedAssets: SUPPORTED });
  const app = createApp({ oneClawService: makeOneClaw(), coinGeckoService: svc });
  const { server, port } = await listen(app);
  try {
    const { res, body } = await get(port, '/api/prices/nope');
    assert.equal(res.statusCode, 400);
    const data = JSON.parse(body);
    assert.equal(data.code, 'UNSUPPORTED_ASSET');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('GET /api/prices maps rate limit to 502 with code', async () => {
  const fetchImpl = mockFetch(() => ({ status: 429, body: {}, headers: { 'retry-after': '10' } }));
  const svc = new CoinGeckoService({ oneClawService: makeOneClaw(), fetchImpl, supportedAssets: SUPPORTED });
  const app = createApp({ oneClawService: makeOneClaw(), coinGeckoService: svc });
  const { server, port } = await listen(app);
  try {
    const { res, body } = await get(port, '/api/prices?ids=bitcoin');
    assert.equal(res.statusCode, 502);
    const data = JSON.parse(body);
    assert.equal(data.code, 'RATE_LIMIT');
    assert.equal(res.headers['retry-after'], '10');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
