import { config } from '../config/config.js';

export function isThresholdCrossed(direction, targetPrice, previousPrice, currentPrice) {
  // First observation: no baseline to compare against, so never treat as a crossing.
  if (typeof previousPrice !== 'number' || !Number.isFinite(previousPrice)) {
    return false;
  }
  if (typeof currentPrice !== 'number' || !Number.isFinite(currentPrice)) {
    return false;
  }
  if (direction === 'above') {
    // Crossed when moving from below target to at/above target.
    return previousPrice < targetPrice && currentPrice >= targetPrice;
  }
  if (direction === 'below') {
    // Crossed when moving from above target to at/below target.
    return previousPrice > targetPrice && currentPrice <= targetPrice;
  }
  return false;
}

export class AlertMonitorService {
  constructor({ coinGeckoService, alertStore, pollIntervalMs, logger = console } = {}) {
    if (!coinGeckoService || typeof coinGeckoService.getPrices !== 'function') {
      throw new Error('AlertMonitorService requires coinGeckoService');
    }
    if (!alertStore) {
      throw new Error('AlertMonitorService requires alertStore');
    }
    this.coinGeckoService = coinGeckoService;
    this.alertStore = alertStore;
    this.pollIntervalMs = pollIntervalMs ?? config.alerts.pollIntervalMs;
    this.logger = logger;

    this._timer = null;
    this._running = false;
    this._pollInFlight = null;
    this._started = false;
  }

  isRunning() {
    return this._started;
  }

  start() {
    if (this._started) return false; // idempotent: do not start multiple schedulers
    this._started = true;
    // Run an initial check asynchronously; do not block startup.
    this._schedule(0);
    return true;
  }

  stop() {
    this._started = false;
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
  }

  _schedule(delayMs) {
    if (!this._started) return;
    if (this._timer) clearTimeout(this._timer);
    this._timer = setTimeout(() => {
      this._timer = null;
      void this._tick();
    }, delayMs);
    // Don't keep Node alive just for the timer (useful for tests).
    if (typeof this._timer.unref === 'function') this._timer.unref();
  }

  async _tick() {
    if (!this._started) return;
    await this.checkAlertsOnce().catch((err) => {
      // Defensive: checkAlertsOnce handles per-alert errors; this guards unexpected ones.
      this.logger?.error?.(`[alert-monitor] poll failed: ${err?.message || err}`);
    });
    // Schedule next run only after current completes (no overlapping cycles).
    if (this._started) this._schedule(this.pollIntervalMs);
  }

  /**
   * Run a single evaluation pass. Exposed for tests/manual triggering.
   * Prevents overlapping executions: concurrent calls await the in-flight pass.
   */
  async checkAlertsOnce() {
    if (this._pollInFlight) {
      return this._pollInFlight;
    }
    this._pollInFlight = this._runCheck().finally(() => {
      this._pollInFlight = null;
    });
    return this._pollInFlight;
  }

  async _runCheck() {
    const alerts = await this.alertStore.getEnabledAlerts();
    if (alerts.length === 0) return { checked: 0, triggered: 0 };

    // Group enabled, non-triggered alerts by coin to minimize price fetches.
    const byCoin = new Map();
    for (const alert of alerts) {
      if (!byCoin.has(alert.coinId)) byCoin.set(alert.coinId, []);
      byCoin.get(alert.coinId).push(alert);
    }

    const coinIds = [...byCoin.keys()];
    let pricesById;
    try {
      const prices = await this.coinGeckoService.getPrices(coinIds, 'usd');
      pricesById = new Map(prices.map((p) => [p.id, p]));
    } catch (err) {
      // Temporary CoinGecko / 1Claw / network failure: do not crash; skip this cycle.
      this.logger?.warn?.(`[alert-monitor] price fetch failed, will retry next cycle: ${err?.code || err?.name || 'error'}`);
      return { checked: 0, triggered: 0, error: err?.code || 'FETCH_FAILED' };
    }

    let checked = 0;
    let triggered = 0;
    const observedAt = new Date().toISOString();

    for (const coinId of coinIds) {
      const priceData = pricesById.get(coinId);
      const currentPrice = priceData?.price;
      if (typeof currentPrice !== 'number' || !Number.isFinite(currentPrice)) {
        this.logger?.warn?.(`[alert-monitor] missing price for ${coinId}, skipping`);
        continue;
      }

      for (const alert of byCoin.get(coinId)) {
        checked += 1;
        try {
          // Baseline behavior:
          // - On first observation (previousPrice is null/invalid), record baseline only.
          //   Do NOT trigger, even if current price is already beyond the target, because we
          //   did not observe a crossing transition.
          if (typeof alert.previousPrice !== 'number' || !Number.isFinite(alert.previousPrice)) {
            await this.alertStore.markChecked(alert.id, { previousPrice: currentPrice, lastCheckedAt: observedAt });
            continue;
          }

          const crossed = isThresholdCrossed(alert.direction, alert.targetPrice, alert.previousPrice, currentPrice);
          if (crossed) {
            const event = await this.alertStore.recordTrigger({ alert, observedPrice: currentPrice, observedAt });
            if (event) triggered += 1;
            // recordTrigger also marks alert triggered & stores lastChecked/previousPrice.
          } else {
            await this.alertStore.markChecked(alert.id, { previousPrice: currentPrice, lastCheckedAt: observedAt });
          }
        } catch (err) {
          // Isolate per-alert errors so one bad record doesn't halt the cycle.
          this.logger?.warn?.(`[alert-monitor] failed evaluating alert ${alert.id}: ${err?.code || err?.name || 'error'}`);
        }
      }
    }

    return { checked, triggered };
  }
}
