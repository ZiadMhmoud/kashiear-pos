// Central-server BullMQ queues & workers:
//  1) `fox-sync-ingest`      -> buffers /api/sync/push batches and writes to PostgreSQL at bounded concurrency
//  2) `fox-central-webhooks` -> delivers signed HTTPS webhooks with 5-attempt exponential/stepped retries
//
// If Redis is offline or disabled (BULLMQ_ENABLED=false), every operation falls
// back cleanly to direct execution so local development without Redis never breaks.
const Redis = require('ioredis');

const SYNC_QUEUE_NAME = 'fox-sync-ingest';
const WEBHOOK_QUEUE_NAME = 'fox-central-webhooks';

// 1m, 5m, 30m, 120m between attempts 1->2->3->4->5 (matches local webhook retry cadence).
const WEBHOOK_RETRY_DELAYS_MS = [60_000, 300_000, 1_800_000, 7_200_000];

function getWebhookBackoffMs(attemptsMade) {
  const index = Math.max(0, Number(attemptsMade || 1) - 1);
  return WEBHOOK_RETRY_DELAYS_MS[Math.min(index, WEBHOOK_RETRY_DELAYS_MS.length - 1)];
}

function loadBullMQ() {
  return require('bullmq');
}

function createCentralQueues({
  redisUrl = process.env.REDIS_URL || 'redis://127.0.0.1:6379',
  enabled = process.env.BULLMQ_ENABLED !== 'false',
  syncConcurrency = Number(process.env.SYNC_WORKER_CONCURRENCY) || 5,
  webhookConcurrency = Number(process.env.WEBHOOK_WORKER_CONCURRENCY) || 5,
  syncRateLimitMax = Number(process.env.SYNC_RATE_LIMIT_MAX) || 30,
  syncRateLimitDurationMs = Number(process.env.SYNC_RATE_LIMIT_DURATION_MS) || 1000,
  webhookRateLimitMax = Number(process.env.WEBHOOK_RATE_LIMIT_MAX) || 20,
  webhookRateLimitDurationMs = Number(process.env.WEBHOOK_RATE_LIMIT_DURATION_MS) || 1000,
  queryWrite,
  queryRead,
  syncIngestService,
  webhooksService,
  RedisClass = Redis,
  bullmqLoader = loadBullMQ,
  logger = console,
} = {}) {
  let connection = null;
  let syncQueue = null;
  let webhookQueue = null;
  let syncWorker = null;
  let webhookWorker = null;
  let ready = false;
  let initPromise = null;

  async function safeCloseQuietly(target) {
    if (!target) return;
    try {
      if (typeof target.close === 'function') await target.close();
      else if (typeof target.quit === 'function') await target.quit();
    } catch {
      try {
        if (typeof target.disconnect === 'function') target.disconnect();
      } catch {}
    }
  }

  async function close() {
    ready = false;
    await Promise.all([
      safeCloseQuietly(syncWorker),
      safeCloseQuietly(webhookWorker),
    ]);
    await Promise.all([
      safeCloseQuietly(syncQueue),
      safeCloseQuietly(webhookQueue),
    ]);
    await safeCloseQuietly(connection);
    syncWorker = null;
    webhookWorker = null;
    syncQueue = null;
    webhookQueue = null;
    connection = null;
  }

  async function init() {
    if (initPromise) return initPromise;
    initPromise = (async () => {
      if (!enabled) {
        logger.info?.('ℹ️ [BullMQ]: Disabled via BULLMQ_ENABLED=false; using direct execution fallback.');
        return false;
      }

      let bullmq;
      try {
        bullmq = bullmqLoader();
      } catch (error) {
        logger.warn?.('⚠️ [BullMQ]: bullmq package unavailable, using direct fallback:', error.message);
        return false;
      }

      const probe = new RedisClass(redisUrl, {
        maxRetriesPerRequest: null,
        lazyConnect: true,
        connectTimeout: 1000,
        enableOfflineQueue: false,
        retryStrategy: () => null,
      });
      probe.on('error', () => {});

      try {
        await probe.connect();
        await probe.ping();
      } catch (error) {
        logger.warn?.(`⚠️ [BullMQ]: Redis unavailable (${error.message}); using direct execution fallback.`);
        await safeCloseQuietly(probe);
        return false;
      }

      // Close the short-lived probe and open a persistent connection for BullMQ Queue/Worker.
      await safeCloseQuietly(probe);

      connection = new RedisClass(redisUrl, {
        maxRetriesPerRequest: null,
        enableReadyCheck: false,
      });
      connection.on('error', (err) => {
        if (ready) {
          logger.warn?.('⚠️ [BullMQ Redis]: Connection error:', err.message);
        }
      });

      const { Queue, Worker, UnrecoverableError } = bullmq;

      syncQueue = new Queue(SYNC_QUEUE_NAME, {
        connection,
        defaultJobOptions: {
          attempts: 5,
          backoff: { type: 'exponential', delay: 5000 },
          removeOnComplete: 1000,
          removeOnFail: 5000,
        },
      });
      syncQueue.on('error', (err) => logger.warn?.('⚠️ [BullMQ SyncQueue]:', err.message));

      webhookQueue = new Queue(WEBHOOK_QUEUE_NAME, {
        connection,
        defaultJobOptions: {
          attempts: 5,
          backoff: { type: 'fox-webhook' },
          removeOnComplete: 1000,
          removeOnFail: 5000,
        },
      });
      webhookQueue.on('error', (err) => logger.warn?.('⚠️ [BullMQ WebhookQueue]:', err.message));

      syncWorker = new Worker(
        SYNC_QUEUE_NAME,
        async (job) => {
          const { device, records } = job.data;
          return syncIngestService.ingest(queryWrite, device, records);
        },
        {
          connection,
          concurrency: syncConcurrency,
          limiter: { max: syncRateLimitMax, duration: syncRateLimitDurationMs },
        }
      );
      syncWorker.on('error', (err) => logger.warn?.('⚠️ [BullMQ SyncWorker]:', err.message));
      syncWorker.on('failed', (job, err) => {
        logger.error?.(`❌ [BullMQ SyncWorker] job ${job?.id} failed:`, err?.message);
      });

      webhookWorker = new Worker(
        WEBHOOK_QUEUE_NAME,
        async (job) => {
          const { hookId, event, body } = job.data;
          const result = await webhooksService.deliverSignedWebhook({
            queryRead,
            queryWrite,
            hookId,
            event,
            body,
          });
          if (result.ok || result.skipped) return result;
          const err = new Error(result.error || `HTTP ${result.status || 'error'}`);
          if (!result.retry) {
            throw new UnrecoverableError(err.message);
          }
          throw err;
        },
        {
          connection,
          concurrency: webhookConcurrency,
          limiter: { max: webhookRateLimitMax, duration: webhookRateLimitDurationMs },
          settings: {
            backoffStrategy: (attemptsMade) => getWebhookBackoffMs(attemptsMade),
          },
        }
      );
      webhookWorker.on('error', (err) => logger.warn?.('⚠️ [BullMQ WebhookWorker]:', err.message));
      webhookWorker.on('failed', (job, err) => {
        logger.error?.(`❌ [BullMQ WebhookWorker] job ${job?.id} failed:`, err?.message);
      });

      ready = true;
      logger.info?.(`✅ [BullMQ]: Connected to Redis (${SYNC_QUEUE_NAME} x${syncConcurrency}, ${WEBHOOK_QUEUE_NAME} x${webhookConcurrency})`);
      return true;
    })();
    return initPromise;
  }

  async function enqueueSyncBatch(device, records) {
    if (ready && syncQueue && connection?.status === 'ready') {
      try {
        const job = await syncQueue.add('ingest', { device, records });
        return { accepted: records.length, queued: true, jobId: String(job.id) };
      } catch (error) {
        logger.warn?.('⚠️ [BullMQ SyncQueue]: Enqueue failed, falling back to direct DB ingest:', error.message);
      }
    }
    const result = await syncIngestService.ingest(queryWrite, device, records);
    return { ...result, queued: false };
  }

  async function enqueueWebhookDelivery({ hookId, event, body }) {
    if (ready && webhookQueue && connection?.status === 'ready') {
      try {
        const job = await webhookQueue.add('deliver', { hookId, event, body });
        return { queued: true, jobId: String(job.id) };
      } catch (error) {
        logger.warn?.('⚠️ [BullMQ WebhookQueue]: Enqueue failed, falling back to direct send:', error.message);
      }
    }
    const result = await webhooksService.deliverSignedWebhook({
      queryRead,
      queryWrite,
      hookId,
      event,
      body,
    });
    return { ...result, queued: false };
  }

  async function getHealth() {
    if (!enabled) {
      return { enabled: false, ready: false, mode: 'disabled' };
    }
    if (!ready || !syncQueue || !webhookQueue || connection?.status !== 'ready') {
      return { enabled: true, ready: false, mode: 'direct-fallback' };
    }
    try {
      const [syncCounts, webhookCounts] = await Promise.all([
        syncQueue.getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed'),
        webhookQueue.getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed'),
      ]);
      return {
        enabled: true,
        ready: true,
        mode: 'bullmq',
        rateLimiters: {
          [SYNC_QUEUE_NAME]: { max: syncRateLimitMax, durationMs: syncRateLimitDurationMs },
          [WEBHOOK_QUEUE_NAME]: { max: webhookRateLimitMax, durationMs: webhookRateLimitDurationMs },
        },
        queues: {
          [SYNC_QUEUE_NAME]: syncCounts,
          [WEBHOOK_QUEUE_NAME]: webhookCounts,
        },
      };
    } catch (error) {
      return { enabled: true, ready: false, mode: 'direct-fallback', error: error.message };
    }
  }

  return {
    init,
    close,
    isReady: () => ready && connection?.status === 'ready',
    enqueueSyncBatch,
    enqueueWebhookDelivery,
    getHealth,
  };
}

module.exports = {
  SYNC_QUEUE_NAME,
  WEBHOOK_QUEUE_NAME,
  WEBHOOK_RETRY_DELAYS_MS,
  getWebhookBackoffMs,
  createCentralQueues,
};
