import { Router } from 'express';
import { AlertStoreError } from '../services/alertStore.js';

export function createAlertsRouter({ alertStore }) {
  if (!alertStore) throw new Error('createAlertsRouter requires alertStore');
  const router = Router();

  router.get('/alerts', async (_req, res) => {
    try {
      const alerts = await alertStore.listAlerts();
      res.status(200).json({ data: alerts, count: alerts.length });
    } catch (err) {
      handleStoreError(err, res);
    }
  });

  // Events route declared before :id to avoid "events" being treated as an id.
  router.get('/alerts/events', async (_req, res) => {
    try {
      const events = await alertStore.listEvents();
      res.status(200).json({ data: events, count: events.length });
    } catch (err) {
      handleStoreError(err, res);
    }
  });

  router.post('/alerts', async (req, res) => {
    try {
      const alert = await alertStore.createAlert(req.body ?? {});
      res.status(201).json({ data: alert });
    } catch (err) {
      handleStoreError(err, res);
    }
  });

  router.get('/alerts/:id', async (req, res) => {
    try {
      const alert = await alertStore.getAlert(req.params.id);
      res.status(200).json({ data: alert });
    } catch (err) {
      handleStoreError(err, res);
    }
  });

  router.patch('/alerts/:id', async (req, res) => {
    try {
      const alert = await alertStore.updateAlert(req.params.id, req.body ?? {});
      res.status(200).json({ data: alert });
    } catch (err) {
      handleStoreError(err, res);
    }
  });

  router.delete('/alerts/:id', async (req, res) => {
    try {
      await alertStore.deleteAlert(req.params.id);
      res.status(204).send();
    } catch (err) {
      handleStoreError(err, res);
    }
  });

  return router;
}

function handleStoreError(err, res) {
  if (err instanceof AlertStoreError) {
    res.status(err.status || 400).json({ error: err.message, code: err.code });
    return;
  }
  res.status(500).json({ error: 'Internal server error' });
}

export default createAlertsRouter;
