import crypto from 'node:crypto';
import path from 'node:path';
import { readJson, writeJson } from '../utils/jsonStorage.js';
import { config } from '../config/config.js';

export class AlertStoreError extends Error {
  constructor(message, { code, status } = {}) {
    super(message);
    this.name = 'AlertStoreError';
    this.code = code;
    this.status = status ?? 400;
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function nowIso() {
  return new Date().toISOString();
}

function makeId(prefix) {
  return `${prefix}_${crypto.randomUUID()}`;
}

function normalizeEventNotificationFields(event) {
  // Backward compatibility: Stage 4 events used "not_configured" and lacked lifecycle fields.
  // Treat them as pending so they can be processed safely by Stage 5+.
  const status = event.notificationStatus === 'not_configured' || !event.notificationStatus
    ? 'pending'
    : event.notificationStatus;
  return {
    notificationStatus: status,
    notificationAttempts: Number.isFinite(event.notificationAttempts) ? event.notificationAttempts : 0,
    lastAttemptAt: event.lastAttemptAt ?? null,
    nextAttemptAt: event.nextAttemptAt ?? event.triggeredAt ?? null,
    processingStartedAt: event.processingStartedAt ?? null,
    sentAt: event.sentAt ?? null,
    providerMessageId: event.providerMessageId ?? null,
    lastError: event.lastError ?? null,
    ...event,
    // Ensure normalized status wins over legacy value.
    notificationStatus: status,
  };
}

function normalizeCoinId(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function normalizeDirection(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function getSupportedIds() {
  return new Set(Object.keys(config.coinGecko.supportedAssets));
}

export function validateAlertInput(input, { partial = false } = {}) {
  const errors = [];
  const out = {};
  const supported = getSupportedIds();

  if (!partial || input.coinId !== undefined) {
    const coinId = normalizeCoinId(input.coinId);
    if (!coinId) errors.push('coinId is required');
    else if (!supported.has(coinId)) errors.push(`coinId "${input.coinId}" is not supported`);
    else out.coinId = coinId;
  }

  if (!partial || input.direction !== undefined) {
    const direction = normalizeDirection(input.direction);
    if (!direction) errors.push('direction is required');
    else if (direction !== 'above' && direction !== 'below') errors.push('direction must be "above" or "below"');
    else out.direction = direction;
  }

  if (!partial || input.targetPrice !== undefined) {
    const raw = input.targetPrice;
    const price = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
    if (!Number.isFinite(price) || price <= 0) errors.push('targetPrice must be a positive number');
    else out.targetPrice = price;
  }

  if (!partial || input.email !== undefined) {
    const email = normalizeEmail(input.email);
    if (!email) errors.push('email is required');
    else if (!EMAIL_RE.test(email) || email.length > 254) errors.push('email must be a valid email address');
    else out.email = email;
  }

  if (input.enabled !== undefined || !partial) {
    if (input.enabled === undefined) {
      if (!partial) out.enabled = true;
    } else if (typeof input.enabled !== 'boolean') {
      errors.push('enabled must be a boolean');
    } else {
      out.enabled = input.enabled;
    }
  }

  if (errors.length > 0) {
    throw new AlertStoreError(errors.join('; '), { code: 'VALIDATION_ERROR', status: 400 });
  }
  return out;
}

export class AlertStore {
  constructor(options = {}) {
    this.alertsFile = options.alertsFile ?? config.alerts.alertsFile;
    this.eventsFile = options.eventsFile ?? config.alerts.eventsFile;
    this._writeQueue = Promise.resolve();
  }

  // Serialize writes to avoid lost updates on concurrent requests.
  async _exclusive(fn) {
    const run = this._writeQueue.then(fn, fn);
    this._writeQueue = run.then(() => undefined, () => undefined);
    return run;
  }

  async _readAlerts() {
    const data = await readJson(this.alertsFile, { alerts: [] });
    if (!data || !Array.isArray(data.alerts)) return { alerts: [] };
    return data;
  }

  async _writeAlerts(data) {
    await writeJson(this.alertsFile, data);
  }

  async _readEvents() {
    const data = await readJson(this.eventsFile, { events: [] });
    if (!data || !Array.isArray(data.events)) return { events: [] };
    return data;
  }

  async _writeEvents(data) {
    await writeJson(this.eventsFile, data);
  }

  async listAlerts() {
    const data = await this._readAlerts();
    return data.alerts;
  }

  async getAlert(id) {
    const data = await this._readAlerts();
    const alert = data.alerts.find((a) => a.id === id);
    if (!alert) throw new AlertStoreError('Alert not found', { code: 'NOT_FOUND', status: 404 });
    return alert;
  }

  async createAlert(input) {
    const validated = validateAlertInput(input, { partial: false });
    return this._exclusive(async () => {
      const data = await this._readAlerts();
      const ts = nowIso();
      const alert = {
        id: makeId('alert'),
        coinId: validated.coinId,
        direction: validated.direction,
        targetPrice: validated.targetPrice,
        email: validated.email,
        enabled: validated.enabled,
        createdAt: ts,
        updatedAt: ts,
        // Baseline state. null means next observation establishes baseline (no trigger).
        previousPrice: null,
        lastCheckedAt: null,
        // Trigger state. A triggered alert is "armed" off (will not re-trigger) until re-enabled/reset.
        triggered: false,
        triggeredAt: null,
        lastTriggeredPrice: null,
      };
      data.alerts.push(alert);
      await this._writeAlerts(data);
      return alert;
    });
  }

  async updateAlert(id, patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new AlertStoreError('Invalid update payload', { code: 'VALIDATION_ERROR', status: 400 });
    }
    const allowed = new Set(['coinId', 'direction', 'targetPrice', 'email', 'enabled']);
    for (const key of Object.keys(patch)) {
      if (!allowed.has(key)) {
        throw new AlertStoreError(`Unknown field: ${key}`, { code: 'VALIDATION_ERROR', status: 400 });
      }
    }
    const validated = validateAlertInput(patch, { partial: true });
    if (Object.keys(validated).length === 0) {
      throw new AlertStoreError('No valid fields to update', { code: 'VALIDATION_ERROR', status: 400 });
    }

    return this._exclusive(async () => {
      const data = await this._readAlerts();
      const idx = data.alerts.findIndex((a) => a.id === id);
      if (idx === -1) throw new AlertStoreError('Alert not found', { code: 'NOT_FOUND', status: 404 });
      const existing = data.alerts[idx];

      const next = { ...existing, ...validated, updatedAt: nowIso() };

      // Baseline/trigger reset rules (documented behavior):
      // - If target/direction/coin changes, reset baseline so stale price can't false-trigger.
      // - If re-enabled (false -> true), reset baseline and trigger state.
      // - If disabled, keep state but it won't be evaluated.
      const thresholdChanged =
        (validated.coinId !== undefined && validated.coinId !== existing.coinId) ||
        (validated.direction !== undefined && validated.direction !== existing.direction) ||
        (validated.targetPrice !== undefined && validated.targetPrice !== existing.targetPrice);
      const reEnabled = validated.enabled === true && existing.enabled === false;

      if (thresholdChanged || reEnabled) {
        next.previousPrice = null;
        next.lastCheckedAt = null;
        next.triggered = false;
        next.triggeredAt = null;
        next.lastTriggeredPrice = null;
      }

      data.alerts[idx] = next;
      await this._writeAlerts(data);
      return next;
    });
  }

  async deleteAlert(id) {
    return this._exclusive(async () => {
      const data = await this._readAlerts();
      const idx = data.alerts.findIndex((a) => a.id === id);
      if (idx === -1) throw new AlertStoreError('Alert not found', { code: 'NOT_FOUND', status: 404 });
      const [removed] = data.alerts.splice(idx, 1);
      await this._writeAlerts(data);
      return removed;
    });
  }

  async listEvents() {
    const data = await this._readEvents();
    return data.events.map(normalizeEventNotificationFields);
  }

  // Claim the next pending (due) event for processing. Atomic within the store write queue.
  // Also recovers stale "processing" events (e.g. crash) back to pending when timed out.
  async claimNextPendingNotification({ processingTimeoutMs = 120000, now = Date.now() } = {}) {
    return this._exclusive(async () => {
      const data = await this._readEvents();
      const nowMs = typeof now === 'number' ? now : Date.now();
      const nowIsoStr = new Date(nowMs).toISOString();
      let changed = false;

      // Normalize + recover stale processing events.
      data.events = data.events.map((raw) => {
        const e = normalizeEventNotificationFields(raw);
        if (e.notificationStatus === 'processing') {
          const started = Date.parse(e.processingStartedAt || e.lastAttemptAt || 0);
          if (!Number.isFinite(started) || (nowMs - started) > processingTimeoutMs) {
            changed = true;
            return {
              ...e,
              notificationStatus: 'pending',
              processingStartedAt: null,
              nextAttemptAt: e.nextAttemptAt && Date.parse(e.nextAttemptAt) > nowMs ? e.nextAttemptAt : nowIsoStr,
              lastError: e.lastError || 'Processing timeout; recovered for retry',
            };
          }
        }
        // Persist normalization for legacy events.
        if (e.notificationStatus !== raw.notificationStatus || e.nextAttemptAt !== raw.nextAttemptAt) changed = true;
        return e;
      });

      // Never process already-sent events. Select oldest due pending.
      const candidates = data.events
        .filter((e) => e.notificationStatus === 'pending')
        .filter((e) => {
          const nextAt = Date.parse(e.nextAttemptAt || 0);
          return !Number.isFinite(nextAt) || nextAt <= nowMs;
        })
        .sort((a, b) => Date.parse(a.triggeredAt || 0) - Date.parse(b.triggeredAt || 0));

      const next = candidates[0] || null;
      if (next) {
        const idx = data.events.findIndex((e) => e.id === next.id);
        const attempts = (Number.isFinite(data.events[idx].notificationAttempts) ? data.events[idx].notificationAttempts : 0) + 1;
        data.events[idx] = {
          ...data.events[idx],
          notificationStatus: 'processing',
          notificationAttempts: attempts,
          lastAttemptAt: nowIsoStr,
          processingStartedAt: nowIsoStr,
        };
        changed = true;
        await this._writeEvents(data);
        return { ...data.events[idx] };
      }

      if (changed) await this._writeEvents(data);
      return null;
    });
  }

  async markNotificationSent(eventId, { providerMessageId, sentAt = nowIso() } = {}) {
    return this._exclusive(async () => {
      const data = await this._readEvents();
      const idx = data.events.findIndex((e) => e.id === eventId);
      if (idx === -1) return null;
      const current = normalizeEventNotificationFields(data.events[idx]);
      if (current.notificationStatus === 'sent') return current; // idempotent
      data.events[idx] = {
        ...current,
        notificationStatus: 'sent',
        sentAt,
        providerMessageId: providerMessageId ?? null,
        processingStartedAt: null,
        nextAttemptAt: null,
        lastError: null,
      };
      await this._writeEvents(data);
      return data.events[idx];
    });
  }

  async markNotificationFailure(eventId, { error, retryable, maxAttempts = 5, baseRetryDelayMs = 30000, maxRetryDelayMs = 300000, now = Date.now() } = {}) {
    return this._exclusive(async () => {
      const data = await this._readEvents();
      const idx = data.events.findIndex((e) => e.id === eventId);
      if (idx === -1) return null;
      const current = normalizeEventNotificationFields(data.events[idx]);
      if (current.notificationStatus === 'sent') return current; // never regress a sent event

      const attempts = Number.isFinite(current.notificationAttempts) ? current.notificationAttempts : 0;
      const shouldRetry = Boolean(retryable) && attempts < maxAttempts;
      const errMsg = typeof error === 'string' ? error.slice(0, 300) : (error?.code || 'DELIVERY_FAILED');

      let nextAttemptAt = null;
      if (shouldRetry) {
        const exp = Math.max(0, attempts - 1);
        const delay = Math.min(maxRetryDelayMs, baseRetryDelayMs * Math.pow(2, exp));
        nextAttemptAt = new Date((typeof now === 'number' ? now : Date.now()) + delay).toISOString();
      }

      data.events[idx] = {
        ...current,
        notificationStatus: shouldRetry ? 'pending' : 'failed',
        processingStartedAt: null,
        nextAttemptAt,
        lastError: errMsg,
      };
      await this._writeEvents(data);
      return data.events[idx];
    });
  }

  // Internal: used by monitor. Records event and marks alert triggered atomically within store queue.
  async recordTrigger({ alert, observedPrice, observedAt }) {
    return this._exclusive(async () => {
      const alertsData = await this._readAlerts();
      const idx = alertsData.alerts.findIndex((a) => a.id === alert.id);
      if (idx === -1) return null;
      const current = alertsData.alerts[idx];
      // Guard against duplicate trigger (restart/race): only if not already triggered & enabled.
      if (!current.enabled || current.triggered) {
        return null;
      }

      const eventsData = await this._readEvents();
      // Extra guard: don't duplicate an event for same alert while already triggered.
      const already = eventsData.events.find((e) => e.alertId === current.id && e.triggeredAt === current.triggeredAt && current.triggeredAt);
      if (already) return null;

      const ts = observedAt || nowIso();
      const event = {
        id: makeId('evt'),
        alertId: current.id,
        coinId: current.coinId,
        direction: current.direction,
        targetPrice: current.targetPrice,
        email: current.email,
        observedPrice,
        triggeredAt: ts,
        // Notification lifecycle (Stage 5). Event exists before notification processing.
        notificationStatus: 'pending',
        notificationAttempts: 0,
        lastAttemptAt: null,
        nextAttemptAt: ts,
        processingStartedAt: null,
        sentAt: null,
        providerMessageId: null,
        lastError: null,
      };
      eventsData.events.push(event);
      await this._writeEvents(eventsData);

      alertsData.alerts[idx] = {
        ...current,
        previousPrice: observedPrice,
        lastCheckedAt: ts,
        triggered: true,
        triggeredAt: ts,
        lastTriggeredPrice: observedPrice,
        updatedAt: ts,
      };
      await this._writeAlerts(alertsData);
      return event;
    });
  }

  // Internal: update baseline/check timestamps without triggering.
  async markChecked(alertId, { previousPrice, lastCheckedAt }) {
    return this._exclusive(async () => {
      const data = await this._readAlerts();
      const idx = data.alerts.findIndex((a) => a.id === alertId);
      if (idx === -1) return null;
      const current = data.alerts[idx];
      data.alerts[idx] = {
        ...current,
        previousPrice,
        lastCheckedAt,
        updatedAt: current.updatedAt, // don't touch updatedAt for poll ticks
      };
      await this._writeAlerts(data);
      return data.alerts[idx];
    });
  }

  async getEnabledAlerts() {
    const data = await this._readAlerts();
    return data.alerts.filter((a) => a.enabled && !a.triggered);
  }
}
