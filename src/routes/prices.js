import { Router } from 'express';
import { CoinGeckoError } from '../services/coinGeckoService.js';

export function createPricesRouter({ coinGeckoService }) {
  if (!coinGeckoService) {
    throw new Error('createPricesRouter requires coinGeckoService');
  }
  const router = Router();

  router.get('/prices', async (req, res) => {
    try {
      const idsParam = typeof req.query.ids === 'string' ? req.query.ids : null;
      const vs = typeof req.query.vs === 'string' ? req.query.vs : undefined;

      const ids = idsParam
        ? idsParam.split(',').map((s) => s.trim()).filter(Boolean)
        : coinGeckoService.listSupportedAssets().map((a) => a.id);

      const prices = await coinGeckoService.getPrices(ids, vs);
      res.status(200).json({
        data: prices,
        count: prices.length,
        currency: prices[0]?.currency ?? 'usd',
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      handleCoinGeckoError(err, res);
    }
  });

  router.get('/prices/:coinId', async (req, res) => {
    try {
      const { coinId } = req.params;
      const vs = typeof req.query.vs === 'string' ? req.query.vs : undefined;
      const price = await coinGeckoService.getPrice(coinId, vs);
      res.status(200).json({ data: price, timestamp: new Date().toISOString() });
    } catch (err) {
      handleCoinGeckoError(err, res);
    }
  });

  return router;
}

function handleCoinGeckoError(err, res) {
  if (err instanceof CoinGeckoError) {
    const status = err.status || 500;
    const body = { error: err.message, code: err.code };
    if (err.code === 'RATE_LIMIT' && err.retryAfter) {
      res.set('Retry-After', String(err.retryAfter));
    }
    res.status(status).json(body);
    return;
  }
  const status = err?.status || 500;
  res.status(status).json({ error: status === 500 ? 'Internal server error' : err.message });
}

export default createPricesRouter;
