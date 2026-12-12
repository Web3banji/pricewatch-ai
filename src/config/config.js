import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..', '..');

export const config = {
  port: Number(process.env.PORT) || 3000,
  nodeEnv: process.env.NODE_ENV || 'development',
  paths: {
    root: projectRoot,
    public: path.join(projectRoot, 'public'),
    data: path.join(projectRoot, 'data'),
  },
  oneClaw: {
    // Command used to invoke the 1Claw CLI. Defaults to npx resolving the verified package.
    command: process.env.ONECLAW_CLI_COMMAND || 'npx',
    // Base args prepended before "secret get ...". Kept configurable; no secret values.
    baseArgs: process.env.ONECLAW_CLI_BASE_ARGS
      ? process.env.ONECLAW_CLI_BASE_ARGS.split(' ').filter(Boolean)
      : ['-y', '@1claw/cli@latest'],
    timeoutMs: Number(process.env.ONECLAW_CLI_TIMEOUT_MS) || 15000,
  },
  secrets: {
    // 1Claw secret paths (identifiers only, not values).
    coinGeckoApiKey: process.env.ONECLAW_SECRET_COINGECKO || 'pricewatch/coingecko-api-key',
    resendApiKey: process.env.ONECLAW_SECRET_RESEND || 'pricewatch/resend-api-key',
  },
  coinGecko: {
    baseUrl: process.env.COINGECKO_BASE_URL || 'https://api.coingecko.com/api/v3',
    timeoutMs: Number(process.env.COINGECKO_TIMEOUT_MS) || 10000,
    cacheTtlMs: Number(process.env.COINGECKO_CACHE_TTL_MS) || 30000,
    // Supported assets (CoinGecko IDs) - centralized and extensible.
    supportedAssets: {
      bitcoin: { id: 'bitcoin', symbol: 'btc', name: 'Bitcoin' },
      ethereum: { id: 'ethereum', symbol: 'eth', name: 'Ethereum' },
      solana: { id: 'solana', symbol: 'sol', name: 'Solana' },
      binancecoin: { id: 'binancecoin', symbol: 'bnb', name: 'BNB' },
      ripple: { id: 'ripple', symbol: 'xrp', name: 'XRP' },
      dogecoin: { id: 'dogecoin', symbol: 'doge', name: 'Dogecoin' },
    },
    defaultVsCurrency: 'usd',
  },
  alerts: {
    pollIntervalMs: Number(process.env.ALERT_POLL_INTERVAL_MS) || 60000,
    alertsFile: path.join(projectRoot, 'data', 'alerts.json'),
    eventsFile: path.join(projectRoot, 'data', 'alert-events.json'),
  },
  email: {
    resendApiUrl: process.env.RESEND_API_URL || 'https://api.resend.com/emails',
    // Non-secret sender config (must be explicitly configured for delivery).
    from: process.env.RESEND_FROM || '',
    timeoutMs: Number(process.env.RESEND_TIMEOUT_MS) || 10000,
  },
  notifications: {
    workerIntervalMs: Number(process.env.NOTIFICATION_WORKER_INTERVAL_MS) || 15000,
    maxAttempts: Number(process.env.NOTIFICATION_MAX_ATTEMPTS) || 5,
    baseRetryDelayMs: Number(process.env.NOTIFICATION_RETRY_DELAY_MS) || 30000,
    maxRetryDelayMs: Number(process.env.NOTIFICATION_MAX_RETRY_DELAY_MS) || 300000,
    processingTimeoutMs: Number(process.env.NOTIFICATION_PROCESSING_TIMEOUT_MS) || 120000,
  },
};
