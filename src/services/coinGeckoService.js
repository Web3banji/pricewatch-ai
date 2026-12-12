import { config } from '../config/config.js';

export class CoinGeckoError extends Error {
  constructor(message, { code, status, cause } = {}) {
    super(message);
    this.name = 'CoinGeckoError';
    this.code = code;
    if (status !== undefined) this.status = status;
    if (cause) this.cause = cause;
  }
}

function normalizeId(id) {
  if (typeof id !== 'string') return '';
  return id.trim().toLowerCase();
}

export class CoinGeckoService {
  constructor({ oneClawService, fetchImpl = fetch, ...options } = {}) {
    if (!oneClawService || typeof oneClawService.getCoinGeckoApiKey !== 'function') {
      throw new Error('CoinGeckoService requires a oneClawService with getCoinGeckoApiKey()');
    }
    this.oneClawService = oneClawService;
    this.fetchImpl = fetchImpl;
    this.baseUrl = options.baseUrl ?? config.coinGecko.baseUrl;
    this.timeoutMs = options.timeoutMs ?? config.coinGecko.timeoutMs;
    this.cacheTtlMs = options.cacheTtlMs ?? config.coinGecko.cacheTtlMs;
    this.supportedAssets = options.supportedAssets ?? config.coinGecko.supportedAssets;
    this.defaultVsCurrency = options.defaultVsCurrency ?? config.coinGecko.defaultVsCurrency;

    // cacheKey -> { expiresAt, value }
    this.cache = new Map();
    // cacheKey -> Promise (in-flight dedupe)
    this.inFlight = new Map();
  }

  getSupportedAsset(id) {
    const normalized = normalizeId(id);
    const asset = this.supportedAssets[normalized];
    if (!asset) {
      throw new CoinGeckoError(`Unsupported asset: "${id}"`, { code: 'UNSUPPORTED_ASSET', status: 400 });
    }
    return asset;
  }

  listSupportedAssets() {
    return Object.values(this.supportedAssets).map((a) => ({ ...a }));
  }

  _cacheKey(ids, vsCurrency) {
    const sorted = [...ids].map(normalizeId).sort();
    return `${vsCurrency}:${sorted.join(',')}`;
  }

  _getCached(key) {
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.cache.delete(key);
      return null;
    }
    return entry.value;
  }

  _setCache(key, value) {
    this.cache.set(key, { value, expiresAt: Date.now() + this.cacheTtlMs });
  }

  async _fetchJson(url, apiKey) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(url, {
        method: 'GET',
        headers: {
          'Accept': 'application/json',
          // CoinGecko Demo API key header (supported by public API).
          'x-cg-demo-api-key': apiKey,
        },
        signal: controller.signal,
      });

      if (res.status === 401 || res.status === 403) {
        throw new CoinGeckoError('CoinGecko API authentication failed', { code: 'AUTH_ERROR', status: 502 });
      }
      if (res.status === 429) {
        const retryAfter = res.headers?.get?.('retry-after') ?? undefined;
        const err = new CoinGeckoError('CoinGecko rate limit exceeded', { code: 'RATE_LIMIT', status: 502 });
        if (retryAfter) err.retryAfter = retryAfter;
        throw err;
      }
      if (res.status < 200 || res.status >= 300) {
        throw new CoinGeckoError(`CoinGecko API request failed with status ${res.status}`, {
          code: 'HTTP_ERROR',
          status: 502,
        });
      }

      let data;
      try {
        data = await res.json();
      } catch (err) {
        throw new CoinGeckoError('CoinGecko API returned invalid JSON', { code: 'INVALID_RESPONSE', status: 502, cause: err });
      }
      return data;
    } catch (err) {
      if (err instanceof CoinGeckoError) throw err;
      if (err && (err.name === 'AbortError' || err.code === 'ABORT_ERR')) {
        throw new CoinGeckoError(`CoinGecko API request timed out after ${this.timeoutMs}ms`, {
          code: 'TIMEOUT',
          status: 504,
          cause: err,
        });
      }
      throw new CoinGeckoError('CoinGecko API network request failed', { code: 'NETWORK_ERROR', status: 502, cause: err });
    } finally {
      clearTimeout(timer);
    }
  }

  _normalizePriceEntry(asset, rawEntry, vsCurrency) {
    if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
      throw new CoinGeckoError(`CoinGecko API response missing data for asset "${asset.id}"`, {
        code: 'INVALID_RESPONSE',
        status: 502,
      });
    }
    const price = rawEntry[vsCurrency];
    if (typeof price !== 'number' || !Number.isFinite(price)) {
      throw new CoinGeckoError(`CoinGecko API response missing ${vsCurrency} price for "${asset.id}"`, {
        code: 'INVALID_RESPONSE',
        status: 502,
      });
    }
    const changeKey = `${vsCurrency}_24h_change`;
    const change = rawEntry[changeKey];
    const lastUpdatedAt = rawEntry.last_updated_at;

    return {
      id: asset.id,
      symbol: asset.symbol,
      name: asset.name,
      currency: vsCurrency,
      price,
      change24hPct: typeof change === 'number' && Number.isFinite(change) ? change : null,
      lastUpdatedAt: typeof lastUpdatedAt === 'number' && Number.isFinite(lastUpdatedAt)
        ? new Date(lastUpdatedAt * 1000).toISOString()
        : null,
    };
  }

  async getPrices(coinIds, vsCurrency = this.defaultVsCurrency) {
    if (!Array.isArray(coinIds) || coinIds.length === 0) {
      throw new CoinGeckoError('coinIds must be a non-empty array', { code: 'INVALID_INPUT', status: 400 });
    }
    const currency = normalizeId(vsCurrency) || this.defaultVsCurrency;
    if (currency !== 'usd') {
      throw new CoinGeckoError(`Unsupported quote currency: "${vsCurrency}"`, { code: 'UNSUPPORTED_CURRENCY', status: 400 });
    }

    const assets = coinIds.map((id) => this.getSupportedAsset(id));
    // Deduplicate while preserving request semantics
    const uniqueAssets = [];
    const seen = new Set();
    for (const a of assets) {
      if (!seen.has(a.id)) {
        seen.add(a.id);
        uniqueAssets.push(a);
      }
    }

    const key = this._cacheKey(uniqueAssets.map((a) => a.id), currency);
    const cached = this._getCached(key);
    if (cached) {
      // return copies in requested order, filtered to requested ids
      const byId = new Map(cached.map((p) => [p.id, p]));
      return assets.map((a) => ({ ...byId.get(a.id) }));
    }

    if (this.inFlight.has(key)) {
      const result = await this.inFlight.get(key);
      const byId = new Map(result.map((p) => [p.id, p]));
      return assets.map((a) => ({ ...byId.get(a.id) }));
    }

    const promise = (async () => {
      const apiKey = await this.oneClawService.getCoinGeckoApiKey();
      if (typeof apiKey !== 'string' || !apiKey.trim()) {
        throw new CoinGeckoError('CoinGecko API key is missing', { code: 'MISSING_API_KEY', status: 502 });
      }

      const idsParam = uniqueAssets.map((a) => encodeURIComponent(a.id)).join(',');
      const url = `${this.baseUrl}/simple/price?ids=${idsParam}&vs_currencies=${encodeURIComponent(currency)}&include_24hr_change=true&include_last_updated_at=true`;

      const data = await this._fetchJson(url, apiKey);
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new CoinGeckoError('CoinGecko API returned an unexpected response', { code: 'INVALID_RESPONSE', status: 502 });
      }

      const normalized = uniqueAssets.map((asset) => this._normalizePriceEntry(asset, data[asset.id], currency));
      this._setCache(key, normalized);
      return normalized;
    })();

    this.inFlight.set(key, promise);
    try {
      const result = await promise;
      const byId = new Map(result.map((p) => [p.id, p]));
      return assets.map((a) => ({ ...byId.get(a.id) }));
    } finally {
      this.inFlight.delete(key);
    }
  }

  async getPrice(coinId, vsCurrency = this.defaultVsCurrency) {
    const [price] = await this.getPrices([coinId], vsCurrency);
    return price;
  }
}
