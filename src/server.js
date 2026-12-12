import express from 'express';
import healthRouter from './routes/health.js';
import { createPricesRouter } from './routes/prices.js';
import { createAlertsRouter } from './routes/alerts.js';
import { config } from './config/config.js';
import { OneClawService } from './services/oneClawService.js';
import { CoinGeckoService } from './services/coinGeckoService.js';
import { AlertStore } from './services/alertStore.js';
import { AlertMonitorService } from './services/alertMonitorService.js';
import { EmailService } from './services/emailService.js';
import { NotificationWorker } from './services/notificationWorker.js';

export function createApp({
  oneClawService = new OneClawService(),
  coinGeckoService = new CoinGeckoService({ oneClawService }),
  alertStore = new AlertStore(),
  alertMonitorService = null,
  notificationWorker = null,
} = {}) {
  const app = express();

  app.disable('x-powered-by');
  app.use(express.json());

  // Static frontend
  app.use(express.static(config.paths.public));

  // API routes
  app.use('/api', healthRouter);
  app.use('/api', createPricesRouter({ coinGeckoService }));
  app.use('/api', createAlertsRouter({ alertStore }));

  // 404 for unknown API routes
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  // Basic error handler
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    const status = err.status || 500;
    res.status(status).json({
      error: status === 500 ? 'Internal server error' : err.message,
    });
  });

  // Expose for graceful shutdown/testing (not secret).
  app.locals.alertStore = alertStore;
  app.locals.alertMonitorService = alertMonitorService;
  app.locals.notificationWorker = notificationWorker;
  app.locals.coinGeckoService = coinGeckoService;
  return app;
}

export function startServer(port = config.port, options = {}) {
  const {
    oneClawService = new OneClawService(),
    coinGeckoService = new CoinGeckoService({ oneClawService }),
    alertStore = new AlertStore(),
    emailService = options.emailService ?? new EmailService({ oneClawService }),
    // Monitor/worker optional; pass false to disable (used by tests), or pass an instance.
    alertMonitorService = options.alertMonitorService === false
      ? null
      : (options.alertMonitorService ?? new AlertMonitorService({ coinGeckoService, alertStore })),
    notificationWorker = options.notificationWorker === false
      ? null
      : (options.notificationWorker ?? new NotificationWorker({ alertStore, emailService })),
    startMonitor = options.startMonitor ?? true,
    startWorker = options.startWorker ?? true,
  } = options;

  const app = createApp({ oneClawService, coinGeckoService, alertStore, alertMonitorService, notificationWorker });

  return new Promise((resolve) => {
    const server = app.listen(port, () => {
      const address = server.address();
      const actualPort = typeof address === 'object' && address ? address.port : port;
      console.log(`PriceWatch AI listening on http://localhost:${actualPort}`);

      if (startMonitor && alertMonitorService) {
        alertMonitorService.start();
      }
      if (startWorker && notificationWorker) {
        notificationWorker.start();
      }

      // Graceful shutdown: stop background workers.
      const shutdown = () => {
        try { alertMonitorService?.stop?.(); } catch { /* ignore */ }
        try { notificationWorker?.stop?.(); } catch { /* ignore */ }
      };
      server.on('close', shutdown);

      resolve(server);
    });
  });
}

if (process.argv[1] && process.argv[1].endsWith('server.js')) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
