/**
 * PriceWatch AI Dashboard
 * Frontend-only integration with existing backend APIs.
 * - No secrets, no fake market/alert data.
 * - All displayed data comes from /api endpoints.
 */

const ASSETS = [
  { id: 'bitcoin', symbol: 'BTC', name: 'Bitcoin' },
  { id: 'ethereum', symbol: 'ETH', name: 'Ethereum' },
  { id: 'solana', symbol: 'SOL', name: 'Solana' },
  { id: 'binancecoin', symbol: 'BNB', name: 'BNB' },
  { id: 'ripple', symbol: 'XRP', name: 'XRP' },
  { id: 'dogecoin', symbol: 'DOGE', name: 'Dogecoin' },
];
const ASSET_BY_ID = Object.fromEntries(ASSETS.map((a) => [a.id, a]));
const REFRESH_INTERVAL_MS = 60000;

const state = {
  view: 'overview',
  prices: [],
  alerts: [],
  events: [],
  pricesLoaded: false,
  alertsLoaded: false,
  eventsLoaded: false,
  loading: { prices: false, alerts: false, events: false },
  errors: { prices: null, alerts: null, events: null },
  lastPriceFetchAt: null,
  refreshTimer: null,
  submitting: false,
  editingId: null,
};

function $(id) { return document.getElementById(id); }
function qsa(sel, root = document) { return Array.from(root.querySelectorAll(sel)); }

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtUsd(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  const max = abs >= 1 ? 2 : abs >= 0.01 ? 4 : 8;
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: max }).format(n);
}

function fmtPct(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  const sign = n > 0 ? '+' : '';
  return `${sign}${n.toFixed(2)}%`;
}

function fmtDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function fmtRelative(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const diff = Date.now() - d.getTime();
  const abs = Math.abs(diff);
  const min = Math.round(abs / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.round(hr / 24);
  return `${day}d ago`;
}

function getAsset(coinId) {
  return ASSET_BY_ID[coinId] || { id: coinId, symbol: String(coinId || '?').slice(0, 4).toUpperCase(), name: String(coinId || 'Unknown') };
}

function assetIcon(symbol) {
  return escapeHtml(String(symbol || '?').slice(0, 3).toUpperCase());
}

async function apiFetch(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Accept': 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) },
    ...options,
  });
  const text = await res.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = null; }
  }
  if (!res.ok) {
    const msg = (data && typeof data.error === 'string' && data.error) || `Request failed (${res.status})`;
    const err = new Error(msg);
    err.status = res.status;
    err.code = data && data.code;
    err.data = data;
    throw err;
  }
  return data;
}

function showToast(message, type = 'info') {
  const container = $('toast-container');
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => { el.remove(); }, 3600);
}

function setLoading(key, value) { state.loading[key] = value; }
function setError(key, value) { state.errors[key] = value; }

/* Navigation */
const VIEW_META = {
  overview: { eyebrow: 'Dashboard', title: 'Overview', subtitle: 'Monitor the market, set thresholds, and track alert delivery.' },
  markets: { eyebrow: 'Market data', title: 'Markets', subtitle: 'Live USD prices for supported cryptocurrencies.' },
  alerts: { eyebrow: 'Alert management', title: 'My Alerts', subtitle: 'Create and manage price threshold notifications.' },
  history: { eyebrow: 'Event log', title: 'History', subtitle: 'Triggered alerts and notification delivery outcomes.' },
  settings: { eyebrow: 'Configuration', title: 'Settings', subtitle: 'Application information and safe configuration status.' },
};

function goToView(name) {
  state.view = name;
  qsa('.nav-item[data-view]').forEach((btn) => {
    const active = btn.dataset.view === name;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-current', active ? 'page' : 'false');
  });
  qsa('.view').forEach((el) => el.classList.toggle('is-active', el.id === `view-${name}`));
  const meta = VIEW_META[name] || VIEW_META.overview;
  $('view-eyebrow').textContent = meta.eyebrow;
  $('view-title').textContent = meta.title;
  $('view-subtitle').textContent = meta.subtitle;
  if (name === 'markets') loadPrices();
  if (name === 'alerts') { loadPrices(false); loadAlerts(); }
  if (name === 'history') loadEvents();
  if (name === 'overview') loadAll();
  if (name === 'settings') loadHealth();
}

/* Rendering helpers */
function loadingState(message) {
  return `<div class="state-loading"><span class="spinner" aria-hidden="true"></span><span>${escapeHtml(message)}</span></div>`;
}
function errorState(message) {
  return `<div class="state-inline-error" role="alert">${escapeHtml(message)}</div>`;
}
function emptyState(title, message) {
  return `<div class="state-box"><div class="state-title">${escapeHtml(title)}</div><div class="state-msg">${escapeHtml(message)}</div></div>`;
}

function notificationPill(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'sent') return '<span class="pill pill-green">Sent</span>';
  if (s === 'failed') return '<span class="pill pill-red">Failed</span>';
  if (s === 'processing') return '<span class="pill pill-blue">Processing</span>';
  if (s === 'pending') return '<span class="pill pill-amber">Pending</span>';
  return `<span class="pill pill-gray">${escapeHtml(status || 'Unknown')}</span>`;
}

function alertStatusPill(alert) {
  if (alert.triggered) return '<span class="pill pill-red">Triggered</span>';
  if (alert.enabled) return '<span class="pill pill-green">Active</span>';
  return '<span class="pill pill-gray">Disabled</span>';
}

function directionLabel(direction) {
  return direction === 'above' ? 'Above' : direction === 'below' ? 'Below' : String(direction || '—');
}

function changeHtml(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '<span class="muted">—</span>';
  const cls = n > 0 ? 'pos' : n < 0 ? 'neg' : 'muted';
  return `<span class="${cls}">${escapeHtml(fmtPct(n))}</span>`;
}
/* Data loading */
async function loadHealth() {
  const dot = $('health-dot');
  const text = $('health-text');
  const settings = $('settings-health');
  try {
    const data = await apiFetch('/api/health');
    const ok = data && data.status === 'ok';
    dot.className = `dot ${ok ? 'dot-ok' : 'dot-err'}`;
    text.textContent = ok ? 'API healthy' : 'API issue';
    if (settings) settings.innerHTML = ok ? '<span class="pill pill-green">Healthy</span>' : '<span class="pill pill-amber">Degraded</span>';
  } catch (err) {
    dot.className = 'dot dot-err';
    text.textContent = 'API unavailable';
    if (settings) settings.innerHTML = `<span class="pill pill-red">Unavailable</span> <span class="muted" style="margin-left:8px;">${escapeHtml(err.message)}</span>`;
  }
}

async function loadPrices(force = true) {
  if (state.loading.prices) return;
  if (!force && state.pricesLoaded) { renderPrices(); return; }
  setLoading('prices', true);
  setError('prices', null);
  renderPrices();
  try {
    const data = await apiFetch('/api/prices');
    state.prices = Array.isArray(data?.data) ? data.data : [];
    state.pricesLoaded = true;
    state.lastPriceFetchAt = new Date().toISOString();
    $('last-refresh').textContent = fmtDateTime(state.lastPriceFetchAt);
  } catch (err) {
    setError('prices', err.message || 'Failed to load market data.');
  } finally {
    setLoading('prices', false);
    renderPrices();
  }
}

async function loadAlerts(force = true) {
  if (state.loading.alerts) return;
  if (!force && state.alertsLoaded) { renderAlerts(); renderOverview(); return; }
  setLoading('alerts', true);
  setError('alerts', null);
  renderAlerts();
  renderOverview();
  try {
    const data = await apiFetch('/api/alerts');
    state.alerts = Array.isArray(data?.data) ? data.data : [];
    state.alertsLoaded = true;
  } catch (err) {
    setError('alerts', err.message || 'Failed to load alerts.');
  } finally {
    setLoading('alerts', false);
    renderAlerts();
    renderOverview();
  }
}

async function loadEvents(force = true) {
  if (state.loading.events) return;
  if (!force && state.eventsLoaded) { renderHistory(); renderOverview(); return; }
  setLoading('events', true);
  setError('events', null);
  renderHistory();
  renderOverview();
  try {
    const data = await apiFetch('/api/alerts/events');
    state.events = Array.isArray(data?.data) ? data.data : [];
    state.eventsLoaded = true;
  } catch (err) {
    setError('events', err.message || 'Failed to load history.');
  } finally {
    setLoading('events', false);
    renderHistory();
    renderOverview();
  }
}

async function loadAll() {
  await Promise.all([loadHealth(), loadPrices(), loadAlerts(), loadEvents()]);
}

/* Render: prices / markets */
function renderPrices() {
  renderOverviewMarkets();
  renderMarketsPage();
  updateStats();
}

function renderOverviewMarkets() {
  const stateEl = $('overview-market-state');
  const wrap = $('overview-market-table-wrap');
  const body = $('overview-market-body');

  if (state.loading.prices && !state.pricesLoaded) {
    stateEl.innerHTML = loadingState('Loading market prices…');
    wrap.classList.add('hidden');
    return;
  }
  if (state.errors.prices && state.prices.length === 0) {
    stateEl.innerHTML = errorState(`Could not load market data: ${state.errors.prices}`);
    wrap.classList.add('hidden');
    return;
  }
  if (state.prices.length === 0) {
    stateEl.innerHTML = emptyState('No market data', 'Price data is not available yet. Try refreshing.');
    wrap.classList.add('hidden');
    return;
  }

  stateEl.innerHTML = state.errors.prices ? errorState(`Showing last loaded data. Refresh failed: ${state.errors.prices}`) : '';
  wrap.classList.remove('hidden');
  body.innerHTML = state.prices.map((p) => {
    const a = getAsset(p.id);
    return `<tr>
      <td>
        <div class="asset-cell">
          <div class="asset-icon">${assetIcon(a.symbol)}</div>
          <div><span class="asset-name">${escapeHtml(a.name)}</span><span class="asset-symbol">${escapeHtml(a.symbol)}</span></div>
        </div>
      </td>
      <td class="num">${escapeHtml(fmtUsd(p.price))}</td>
      <td class="num">${changeHtml(p.change24hPct)}</td>
      <td class="muted">${escapeHtml(fmtDateTime(p.lastUpdatedAt))}</td>
    </tr>`;
  }).join('');
}

function renderMarketsPage() {
  const stateEl = $('markets-state');
  const grid = $('markets-grid');
  const meta = $('markets-meta');

  if (state.loading.prices && !state.pricesLoaded) {
    stateEl.innerHTML = loadingState('Loading market prices…');
    grid.innerHTML = '';
    meta.textContent = '';
    return;
  }
  if (state.errors.prices && state.prices.length === 0) {
    stateEl.innerHTML = errorState(`Could not load market data: ${state.errors.prices}`);
    grid.innerHTML = '';
    meta.textContent = '';
    return;
  }
  if (state.prices.length === 0) {
    stateEl.innerHTML = emptyState('No market data', 'No supported asset prices were returned by the API.');
    grid.innerHTML = '';
    meta.textContent = '';
    return;
  }

  stateEl.innerHTML = state.errors.prices ? errorState(`Showing last loaded data. Refresh failed: ${state.errors.prices}`) : '';
  meta.textContent = `${state.prices.length} assets`;
  grid.innerHTML = state.prices.map((p) => {
    const a = getAsset(p.id);
    const n = Number(p.change24hPct);
    const changeClass = Number.isFinite(n) ? (n > 0 ? 'pos' : n < 0 ? 'neg' : 'muted') : 'muted';
    const changeLabel = Number.isFinite(n) ? fmtPct(n) : '—';
    return `<article class="market-card">
      <div class="market-card-top">
        <div class="market-card-asset">
          <div class="asset-icon">${assetIcon(a.symbol)}</div>
          <div>
            <span class="asset-name">${escapeHtml(a.name)}</span>
            <span class="asset-symbol">${escapeHtml(a.symbol)}</span>
          </div>
        </div>
        <span class="pill ${Number.isFinite(n) && n < 0 ? 'pill-red' : Number.isFinite(n) && n > 0 ? 'pill-green' : 'pill-gray'}">${escapeHtml(changeLabel)}</span>
      </div>
      <div class="market-card-label">Current price (USD)</div>
      <div class="market-card-price">${escapeHtml(fmtUsd(p.price))}</div>
      <div class="market-card-footer">
        <span>24h: <span class="${changeClass}">${escapeHtml(changeLabel)}</span></span>
        <span>Updated ${escapeHtml(fmtRelative(p.lastUpdatedAt))}</span>
      </div>
    </article>`;
  }).join('');
}

/* Render: alerts */
function renderAlerts() {
  renderAlertsTable();
  renderOverviewAlerts();
  updateStats();
}

function renderOverviewAlerts() {
  const stateEl = $('overview-alerts-state');
  const wrap = $('overview-alerts-wrap');
  const body = $('overview-alerts-body');

  if (state.loading.alerts && !state.alertsLoaded) {
    stateEl.innerHTML = loadingState('Loading alerts…');
    wrap.classList.add('hidden');
    return;
  }
  if (state.errors.alerts && state.alerts.length === 0) {
    stateEl.innerHTML = errorState(`Could not load alerts: ${state.errors.alerts}`);
    wrap.classList.add('hidden');
    return;
  }
  if (state.alerts.length === 0) {
    stateEl.innerHTML = emptyState('No alerts yet', 'Create an alert to get notified when a price crosses your threshold.');
    wrap.classList.add('hidden');
    return;
  }

  stateEl.innerHTML = state.errors.alerts ? errorState(`Showing last loaded data. Refresh failed: ${state.errors.alerts}`) : '';
  wrap.classList.remove('hidden');
  const recent = [...state.alerts]
    .sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0))
    .slice(0, 5);
  body.innerHTML = recent.map((a) => {
    const asset = getAsset(a.coinId);
    return `<tr>
      <td><span class="asset-name">${escapeHtml(asset.name)}</span> <span class="muted">${escapeHtml(asset.symbol)}</span></td>
      <td>${escapeHtml(directionLabel(a.direction))}</td>
      <td class="num">${escapeHtml(fmtUsd(a.targetPrice))}</td>
      <td>${alertStatusPill(a)}</td>
    </tr>`;
  }).join('');
}

function renderAlertsTable() {
  const stateEl = $('alerts-state');
  const wrap = $('alerts-table-wrap');
  const body = $('alerts-body');
  $('alerts-count-meta').textContent = state.alertsLoaded ? `${state.alerts.length} total` : '';

  if (state.loading.alerts && !state.alertsLoaded) {
    stateEl.innerHTML = loadingState('Loading alerts…');
    wrap.classList.add('hidden');
    return;
  }
  if (state.errors.alerts && state.alerts.length === 0) {
    stateEl.innerHTML = errorState(`Could not load alerts: ${state.errors.alerts}`);
    wrap.classList.add('hidden');
    return;
  }
  if (state.alerts.length === 0) {
    stateEl.innerHTML = emptyState('No alerts configured', 'Use the form to create your first price alert.');
    wrap.classList.add('hidden');
    return;
  }

  stateEl.innerHTML = state.errors.alerts ? errorState(`Showing last loaded data. Refresh failed: ${state.errors.alerts}`) : '';
  wrap.classList.remove('hidden');

  const sorted = [...state.alerts].sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0));
  body.innerHTML = sorted.map((a) => {
    const asset = getAsset(a.coinId);
    const toggleLabel = a.enabled ? 'Disable' : 'Enable';
    return `<tr>
      <td>
        <div class="asset-cell">
          <div class="asset-icon">${assetIcon(asset.symbol)}</div>
          <div><span class="asset-name">${escapeHtml(asset.name)}</span><span class="asset-symbol">${escapeHtml(asset.symbol)}</span></div>
        </div>
      </td>
      <td>${escapeHtml(directionLabel(a.direction))}</td>
      <td class="num">${escapeHtml(fmtUsd(a.targetPrice))}</td>
      <td class="muted">${escapeHtml(a.email || '—')}</td>
      <td>${alertStatusPill(a)}</td>
      <td class="muted" title="${escapeHtml(fmtDateTime(a.lastCheckedAt))}">${escapeHtml(a.lastCheckedAt ? fmtRelative(a.lastCheckedAt) : 'Not checked yet')}</td>
      <td class="td-actions">
        <button class="btn btn-ghost btn-sm" data-action="edit" data-id="${escapeHtml(a.id)}" type="button">Edit</button>
        <button class="btn btn-ghost btn-sm" data-action="toggle" data-id="${escapeHtml(a.id)}" data-enabled="${a.enabled ? 'true' : 'false'}" type="button">${toggleLabel}</button>
        <button class="btn btn-ghost btn-sm btn-danger-text" data-action="delete" data-id="${escapeHtml(a.id)}" type="button">Delete</button>
      </td>
    </tr>`;
  }).join('');
}

/* Render: history */
function renderHistory() {
  renderHistoryTable();
  renderOverviewEvents();
  updateStats();
}

function renderHistoryTable() {
  const stateEl = $('history-state');
  const wrap = $('history-table-wrap');
  const body = $('history-body');
  $('history-count-meta').textContent = state.eventsLoaded ? `${state.events.length} events` : '';

  if (state.loading.events && !state.eventsLoaded) {
    stateEl.innerHTML = loadingState('Loading history…');
    wrap.classList.add('hidden');
    return;
  }
  if (state.errors.events && state.events.length === 0) {
    stateEl.innerHTML = errorState(`Could not load history: ${state.errors.events}`);
    wrap.classList.add('hidden');
    return;
  }
  if (state.events.length === 0) {
    stateEl.innerHTML = emptyState('No triggered alerts yet', 'When a price threshold is crossed, the event and delivery status will appear here.');
    wrap.classList.add('hidden');
    return;
  }

  stateEl.innerHTML = state.errors.events ? errorState(`Showing last loaded data. Refresh failed: ${state.errors.events}`) : '';
  wrap.classList.remove('hidden');

  const sorted = [...state.events].sort((a, b) => Date.parse(b.triggeredAt || 0) - Date.parse(a.triggeredAt || 0));
  body.innerHTML = sorted.map((e) => {
    const asset = getAsset(e.coinId);
    const attempts = Number.isFinite(Number(e.notificationAttempts)) ? Number(e.notificationAttempts) : '—';
    const details = [];
    if (e.notificationStatus === 'sent' && e.sentAt) details.push(`Sent ${fmtDateTime(e.sentAt)}`);
    if (e.notificationStatus === 'failed' && e.lastError) details.push(`Error: ${e.lastError}`);
    if ((e.notificationStatus === 'pending' || e.notificationStatus === 'processing') && e.nextAttemptAt) details.push(`Next attempt: ${fmtDateTime(e.nextAttemptAt)}`);
    if (e.notificationStatus === 'processing') details.push('Delivery in progress');
    if (e.providerMessageId) details.push(`Provider ID: ${e.providerMessageId}`);
    const detailText = details.length > 0 ? details.join(' · ') : '—';
    return `<tr>
      <td class="muted" title="${escapeHtml(fmtDateTime(e.triggeredAt))}">${escapeHtml(fmtDateTime(e.triggeredAt))}</td>
      <td><span class="asset-name">${escapeHtml(asset.name)}</span> <span class="muted">${escapeHtml(asset.symbol)}</span></td>
      <td>${escapeHtml(directionLabel(e.direction))}</td>
      <td class="num">${escapeHtml(fmtUsd(e.targetPrice))}</td>
      <td class="num">${escapeHtml(fmtUsd(e.observedPrice))}</td>
      <td>${notificationPill(e.notificationStatus)}</td>
      <td class="num">${escapeHtml(String(attempts))}</td>
      <td class="muted" style="max-width:320px; line-height:1.5;">${escapeHtml(detailText)}</td>
    </tr>`;
  }).join('');
}

function renderOverviewEvents() {
  const stateEl = $('overview-events-state');
  const list = $('overview-events-list');

  if (state.loading.events && !state.eventsLoaded) {
    stateEl.innerHTML = loadingState('Loading activity…');
    list.innerHTML = '';
    return;
  }
  if (state.errors.events && state.events.length === 0) {
    stateEl.innerHTML = errorState(`Could not load history: ${state.errors.events}`);
    list.innerHTML = '';
    return;
  }
  if (state.events.length === 0) {
    stateEl.innerHTML = '';
    list.innerHTML = emptyState('No recent activity', 'Triggered alerts and notification updates will appear here.');
    return;
  }

  stateEl.innerHTML = state.errors.events ? errorState(`Showing last loaded data. Refresh failed: ${state.errors.events}`) : '';
  const recent = [...state.events].sort((a, b) => Date.parse(b.triggeredAt || 0) - Date.parse(a.triggeredAt || 0)).slice(0, 5);
  list.innerHTML = recent.map((e) => {
    const asset = getAsset(e.coinId);
    return `<div class="activity-item">
      <div>
        <div class="activity-title">${escapeHtml(asset.name)} crossed ${escapeHtml(String(e.direction || ''))} ${escapeHtml(fmtUsd(e.targetPrice))}</div>
        <div class="activity-meta">Observed ${escapeHtml(fmtUsd(e.observedPrice))} · ${escapeHtml(fmtRelative(e.triggeredAt))}</div>
      </div>
      <div class="activity-right">${notificationPill(e.notificationStatus)}</div>
    </div>`;
  }).join('');
}
function updateStats() {
  $('stat-assets').textContent = String(ASSETS.length);
  const active = state.alerts.filter((a) => a.enabled && !a.triggered).length;
  const triggered = state.alerts.filter((a) => a.triggered).length;
  const sent = state.events.filter((e) => e.notificationStatus === 'sent').length;
  $('stat-active-alerts').textContent = state.alertsLoaded ? String(active) : '—';
  $('stat-triggered-alerts').textContent = state.alertsLoaded ? String(triggered) : '—';
  $('stat-sent').textContent = state.eventsLoaded ? String(sent) : '—';
}

/* Alert form / actions */
function setFormFeedback(message, type = '') {
  const el = $('alert-form-feedback');
  el.textContent = message || '';
  el.className = `form-feedback ${type ? `is-${type}` : ''}`.trim();
}

function resetForm() {
  state.editingId = null;
  $('alert-id').value = '';
  $('alert-form').reset();
  $('alert-coin').value = 'bitcoin';
  $('alert-direction').value = 'above';
  $('alert-form-title').textContent = 'Create alert';
  $('alert-form-subtitle').textContent = 'Get notified when an asset crosses your price threshold.';
  $('alert-submit-btn').textContent = 'Create alert';
  $('cancel-edit-btn').classList.add('hidden');
  setFormFeedback('');
}

function startEdit(alert) {
  state.editingId = alert.id;
  $('alert-id').value = alert.id;
  $('alert-coin').value = alert.coinId || 'bitcoin';
  $('alert-direction').value = alert.direction || 'above';
  $('alert-target').value = alert.targetPrice ?? '';
  $('alert-email').value = alert.email || '';
  $('alert-form-title').textContent = 'Edit alert';
  $('alert-form-subtitle').textContent = 'Update threshold or notification settings. Saving target/direction/asset or re-enabling resets baseline.';
  $('alert-submit-btn').textContent = 'Save changes';
  $('cancel-edit-btn').classList.remove('hidden');
  setFormFeedback('');
  goToView('alerts');
  $('alert-target').focus();
}

async function handleAlertSubmit(event) {
  event.preventDefault();
  if (state.submitting) return;

  const coinId = $('alert-coin').value.trim();
  const direction = $('alert-direction').value.trim();
  const targetRaw = $('alert-target').value;
  const targetPrice = Number(targetRaw);
  const email = $('alert-email').value.trim();

  if (!coinId || !direction || !targetRaw || !email) {
    setFormFeedback('All fields are required.', 'error');
    return;
  }
  if (!Number.isFinite(targetPrice) || targetPrice <= 0) {
    setFormFeedback('Target price must be a positive number.', 'error');
    return;
  }

  const payload = { coinId, direction, targetPrice, email };
  const isEdit = Boolean(state.editingId);

  state.submitting = true;
  $('alert-submit-btn').disabled = true;
  $('alert-submit-btn').textContent = isEdit ? 'Saving…' : 'Creating…';
  setFormFeedback('');

  try {
    if (isEdit) {
      await apiFetch(`/api/alerts/${encodeURIComponent(state.editingId)}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      showToast('Alert updated.', 'success');
    } else {
      await apiFetch('/api/alerts', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      showToast('Alert created.', 'success');
    }
    resetForm();
    await loadAlerts(true);
    await loadEvents(true);
  } catch (err) {
    setFormFeedback(err.message || 'Failed to save alert.', 'error');
  } finally {
    state.submitting = false;
    $('alert-submit-btn').disabled = false;
    $('alert-submit-btn').textContent = state.editingId ? 'Save changes' : 'Create alert';
  }
}

async function handleAlertActionClick(event) {
  const btn = event.target.closest('button[data-action]');
  if (!btn) return;
  const id = btn.dataset.id;
  const action = btn.dataset.action;
  if (!id) return;

  if (action === 'edit') {
    const alert = state.alerts.find((a) => a.id === id);
    if (alert) startEdit(alert);
    return;
  }

  if (action === 'toggle') {
    const currentEnabled = btn.dataset.enabled === 'true';
    btn.disabled = true;
    try {
      await apiFetch(`/api/alerts/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !currentEnabled }),
      });
      showToast(currentEnabled ? 'Alert disabled.' : 'Alert enabled.', 'success');
      await loadAlerts(true);
    } catch (err) {
      showToast(err.message || 'Failed to update alert.', 'error');
      btn.disabled = false;
    }
    return;
  }

  if (action === 'delete') {
    const alert = state.alerts.find((a) => a.id === id);
    const label = alert ? `${getAsset(alert.coinId).name} ${directionLabel(alert.direction)} ${fmtUsd(alert.targetPrice)}` : 'this alert';
    const ok = window.confirm(`Delete ${label}? This cannot be undone.`);
    if (!ok) return;
    btn.disabled = true;
    try {
      await apiFetch(`/api/alerts/${encodeURIComponent(id)}`, { method: 'DELETE' });
      showToast('Alert deleted.', 'success');
      if (state.editingId === id) resetForm();
      await loadAlerts(true);
      await loadEvents(true);
    } catch (err) {
      showToast(err.message || 'Failed to delete alert.', 'error');
      btn.disabled = false;
    }
  }
}

/* Wiring */
function bindEvents() {
  qsa('.nav-item[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => goToView(btn.dataset.view));
  });

  qsa('[data-go]').forEach((btn) => {
    btn.addEventListener('click', () => goToView(btn.dataset.go));
  });

  $('overview-go-markets').addEventListener('click', () => goToView('markets'));
  $('refresh-btn').addEventListener('click', async () => {
    const btn = $('refresh-btn');
    btn.disabled = true;
    await loadPrices(true);
    btn.disabled = false;
  });

  $('alert-form').addEventListener('submit', handleAlertSubmit);
  $('cancel-edit-btn').addEventListener('click', resetForm);
  $('alerts-body').addEventListener('click', handleAlertActionClick);
}

function startAutoRefresh() {
  if (state.refreshTimer) clearInterval(state.refreshTimer);
  state.refreshTimer = setInterval(() => {
    // Refresh market data only; avoids unnecessary rapid requests.
    loadPrices(true);
    // Keep health indicator reasonably fresh.
    loadHealth();
  }, REFRESH_INTERVAL_MS);
}

async function init() {
  bindEvents();
  resetForm();
  await loadAll();
  startAutoRefresh();
}

init();
