// Price monitoring service (Stage 3+)
// Responsible for evaluating thresholds and orchestrating alerts.
// Intentionally not implemented in Stage 1.

export class PriceMonitorService {
  constructor({ oneClawService, coinGeckoService, emailService, storage } = {}) {
    this.oneClawService = oneClawService;
    this.coinGeckoService = coinGeckoService;
    this.emailService = emailService;
    this.storage = storage;
  }

  async checkPrices() {
    throw new Error('PriceMonitorService.checkPrices not implemented (Stage 3)');
  }
}
