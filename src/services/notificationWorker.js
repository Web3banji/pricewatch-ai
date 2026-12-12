import { config } from '../config/config.js';

export class NotificationWorker {
  constructor({
    alertStore,
    emailService,
    pollIntervalMs,
    maxAttempts,
    baseRetryDelayMs,
    maxRetryDelayMs,
    processingTimeoutMs,
    logger = console,
  } = {}) {
    if (!alertStore) throw new Error('NotificationWorker requires alertStore');
    if (!emailService) throw new Error('NotificationWorker requires emailService');
    this.alertStore = alertStore;
    this.emailService = emailService;
    this.pollIntervalMs = pollIntervalMs ?? config.notifications.workerIntervalMs;
    this.maxAttempts = maxAttempts ?? config.notifications.maxAttempts;
    this.baseRetryDelayMs = baseRetryDelayMs ?? config.notifications.baseRetryDelayMs;
    this.maxRetryDelayMs = maxRetryDelayMs ?? config.notifications.maxRetryDelayMs;
    this.processingTimeoutMs = processingTimeoutMs ?? config.notifications.processingTimeoutMs;
    this.logger = logger;

    this._timer = null;
    this._started = false;
    this._inFlight = null;
  }

  isRunning() {
    return this._started;
  }

  start() {
    if (this._started) return false;
    this._started = true;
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
    if (typeof this._timer.unref === 'function') this._timer.unref();
  }

  async _tick() {
    if (!this._started) return;
    await this.processPendingOnce().catch((err) => {
      this.logger?.error?.(`[notify-worker] cycle failed: ${err?.code || err?.name || 'error'}`);
    });
    if (this._started) this._schedule(this.pollIntervalMs);
  }

  // Process at most one due event per call; safe to call concurrently.
  async processPendingOnce() {
    if (this._inFlight) return this._inFlight;
    this._inFlight = this._runOnce().finally(() => {
      this._inFlight = null;
    });
    return this._inFlight;
  }

  async _runOnce() {
    const event = await this.alertStore.claimNextPendingNotification({
      processingTimeoutMs: this.processingTimeoutMs,
    });
    if (!event) return { processed: 0, sent: 0, failed: 0 };

    try {
      // Never mark sent before provider confirms success.
      const result = await this.emailService.sendAlertEmail(event);
      await this.alertStore.markNotificationSent(event.id, {
        providerMessageId: result?.id ?? null,
        sentAt: new Date().toISOString(),
      });
      return { processed: 1, sent: 1, failed: 0, eventId: event.id };
    } catch (err) {
      const retryable = Boolean(err?.retryable);
      await this.alertStore.markNotificationFailure(event.id, {
        error: err?.code || 'DELIVERY_FAILED',
        retryable,
        maxAttempts: this.maxAttempts,
        baseRetryDelayMs: this.baseRetryDelayMs,
        maxRetryDelayMs: this.maxRetryDelayMs,
      });
      this.logger?.warn?.(`[notify-worker] delivery failed for ${event.id}: ${err?.code || 'error'}`);
      return { processed: 1, sent: 0, failed: 1, eventId: event.id, retryable };
    }
  }
}
