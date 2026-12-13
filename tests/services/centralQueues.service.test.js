const {
  SYNC_QUEUE_NAME,
  WEBHOOK_QUEUE_NAME,
  WEBHOOK_RETRY_DELAYS_MS,
  getWebhookBackoffMs,
  createCentralQueues,
} = require('../../electron/services/centralQueues.service');

describe('centralQueues.service', () => {
  test('getWebhookBackoffMs matches [1m, 5m, 30m, 120m] cadence', () => {
    expect(WEBHOOK_RETRY_DELAYS_MS).toEqual([60_000, 300_000, 1_800_000, 7_200_000]);
    expect(getWebhookBackoffMs(1)).toBe(60_000);
    expect(getWebhookBackoffMs(2)).toBe(300_000);
    expect(getWebhookBackoffMs(3)).toBe(1_800_000);
    expect(getWebhookBackoffMs(4)).toBe(7_200_000);
    expect(getWebhookBackoffMs(9)).toBe(7_200_000);
  });

  test('falls back to direct execution when BULLMQ_ENABLED=false', async () => {
    const syncIngestService = {
      ingest: jest.fn().mockResolvedValue({ accepted: 2 }),
    };
    const webhooksService = {
      deliverSignedWebhook: jest.fn().mockResolvedValue({ ok: true, status: 200, retry: false }),
    };
    const queryWrite = jest.fn();
    const queryRead = jest.fn();

    const queues = createCentralQueues({
      enabled: false,
      queryWrite,
      queryRead,
      syncIngestService,
      webhooksService,
      logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
    });

    await expect(queues.init()).resolves.toBe(false);
    expect(queues.isReady()).toBe(false);
    await expect(queues.getHealth()).resolves.toEqual({ enabled: false, ready: false, mode: 'disabled' });

    const syncRes = await queues.enqueueSyncBatch({ id: 1, branch_id: 2 }, [{ table: 'sales' }, { table: 'orders' }]);
    expect(syncRes).toEqual({ accepted: 2, queued: false });
    expect(syncIngestService.ingest).toHaveBeenCalledWith(queryWrite, { id: 1, branch_id: 2 }, [{ table: 'sales' }, { table: 'orders' }]);

    const hookRes = await queues.enqueueWebhookDelivery({ hookId: 5, event: 'sale.created', body: '{}' });
    expect(hookRes).toEqual({ ok: true, status: 200, retry: false, queued: false });
    expect(webhooksService.deliverSignedWebhook).toHaveBeenCalledWith({
      queryRead,
      queryWrite,
      hookId: 5,
      event: 'sale.created',
      body: '{}',
    });
  });

  test('falls back cleanly when Redis probe fails', async () => {
    class FailingRedis {
      constructor() { this.status = 'end'; }
      on() {}
      async connect() { throw new Error('ECONNREFUSED'); }
      async ping() {}
      async quit() {}
      disconnect() {}
    }

    const syncIngestService = { ingest: jest.fn().mockResolvedValue({ accepted: 1 }) };
    const webhooksService = { deliverSignedWebhook: jest.fn() };
    const queues = createCentralQueues({
      RedisClass: FailingRedis,
      bullmqLoader: () => ({ Queue: jest.fn(), Worker: jest.fn(), UnrecoverableError: Error }),
      queryWrite: jest.fn(),
      queryRead: jest.fn(),
      syncIngestService,
      webhooksService,
      logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
    });

    await expect(queues.init()).resolves.toBe(false);
    await expect(queues.getHealth()).resolves.toEqual({ enabled: true, ready: false, mode: 'direct-fallback' });
    await expect(queues.enqueueSyncBatch({ id: 9, branch_id: 1 }, [{ table: 'sales' }])).resolves.toEqual({
      accepted: 1,
      queued: false,
    });
    await queues.close();
  });

  test('enqueues jobs and processes workers via BullMQ when Redis is ready', async () => {
    class MockRedis {
      constructor() { this.status = 'ready'; }
      on() {}
      async connect() {}
      async ping() { return 'PONG'; }
      async quit() { this.status = 'end'; }
      disconnect() { this.status = 'end'; }
    }

    const queueInstances = new Map();
    const workerInstances = new Map();

    class MockQueue {
      constructor(name, opts) {
        this.name = name;
        this.opts = opts;
        this.add = jest.fn(async (_jobName, data) => ({ id: `${name}-job-1`, data }));
        this.getJobCounts = jest.fn().mockResolvedValue({ waiting: 0, active: 0, delayed: 0, failed: 0, completed: 1 });
        this.close = jest.fn().mockResolvedValue(undefined);
        queueInstances.set(name, this);
      }
      on() {}
    }

    class MockWorker {
      constructor(name, processor, opts) {
        this.name = name;
        this.processor = processor;
        this.opts = opts;
        this.close = jest.fn().mockResolvedValue(undefined);
        workerInstances.set(name, this);
      }
      on() {}
    }

    class MockUnrecoverableError extends Error {}

    const syncIngestService = { ingest: jest.fn().mockResolvedValue({ accepted: 3 }) };
    const webhooksService = { deliverSignedWebhook: jest.fn() };
    const queryWrite = jest.fn();
    const queryRead = jest.fn();

    const queues = createCentralQueues({
      RedisClass: MockRedis,
      bullmqLoader: () => ({ Queue: MockQueue, Worker: MockWorker, UnrecoverableError: MockUnrecoverableError }),
      syncConcurrency: 4,
      webhookConcurrency: 3,
      queryWrite,
      queryRead,
      syncIngestService,
      webhooksService,
      logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
    });

    await expect(queues.init()).resolves.toBe(true);
    expect(queues.isReady()).toBe(true);

    // Enqueue sync batch
    const syncRes = await queues.enqueueSyncBatch({ id: 7, branch_id: 2 }, [{ a: 1 }, { a: 2 }, { a: 3 }]);
    expect(syncRes).toEqual({ accepted: 3, queued: true, jobId: `${SYNC_QUEUE_NAME}-job-1` });
    expect(queueInstances.get(SYNC_QUEUE_NAME).add).toHaveBeenCalledWith('ingest', {
      device: { id: 7, branch_id: 2 },
      records: [{ a: 1 }, { a: 2 }, { a: 3 }],
    });

    // Enqueue webhook delivery
    const hookRes = await queues.enqueueWebhookDelivery({ hookId: 12, event: 'sale.created', body: '{"ok":true}' });
    expect(hookRes).toEqual({ queued: true, jobId: `${WEBHOOK_QUEUE_NAME}-job-1` });
    expect(queueInstances.get(WEBHOOK_QUEUE_NAME).add).toHaveBeenCalledWith('deliver', {
      hookId: 12,
      event: 'sale.created',
      body: '{"ok":true}',
    });

    // Verify sync worker execution and limiter config
    const syncWorker = workerInstances.get(SYNC_QUEUE_NAME);
    expect(syncWorker.opts.concurrency).toBe(4);
    expect(syncWorker.opts.limiter).toEqual({ max: 30, duration: 1000 });
    await expect(syncWorker.processor({ data: { device: { id: 7, branch_id: 2 }, records: [{ a: 1 }] } }))
      .resolves.toEqual({ accepted: 3 });
    expect(syncIngestService.ingest).toHaveBeenCalledWith(queryWrite, { id: 7, branch_id: 2 }, [{ a: 1 }]);

    // Verify webhook worker retryable vs unrecoverable behavior and limiter config
    const webhookWorker = workerInstances.get(WEBHOOK_QUEUE_NAME);
    expect(webhookWorker.opts.concurrency).toBe(3);
    expect(webhookWorker.opts.limiter).toEqual({ max: 20, duration: 1000 });
    expect(webhookWorker.opts.settings.backoffStrategy(2)).toBe(300_000);

    webhooksService.deliverSignedWebhook.mockResolvedValueOnce({ ok: true, status: 200, retry: false });
    await expect(webhookWorker.processor({ data: { hookId: 12, event: 'sale.created', body: '{}' } }))
      .resolves.toMatchObject({ ok: true });

    webhooksService.deliverSignedWebhook.mockResolvedValueOnce({ ok: false, status: 503, retry: true, error: 'HTTP 503' });
    const retryErr = await webhookWorker.processor({ data: { hookId: 12, event: 'sale.created', body: '{}' } })
      .catch((e) => e);
    expect(retryErr).toBeInstanceOf(Error);
    expect(retryErr).not.toBeInstanceOf(MockUnrecoverableError);

    webhooksService.deliverSignedWebhook.mockResolvedValueOnce({ ok: false, status: 400, retry: false, error: 'HTTP 400' });
    await expect(webhookWorker.processor({ data: { hookId: 12, event: 'sale.created', body: '{}' } }))
      .rejects.toBeInstanceOf(MockUnrecoverableError);

    // Health and shutdown
    const health = await queues.getHealth();
    expect(health.mode).toBe('bullmq');
    expect(health.queues[SYNC_QUEUE_NAME].completed).toBe(1);

    await queues.close();
    expect(syncWorker.close).toHaveBeenCalled();
    expect(webhookWorker.close).toHaveBeenCalled();
    expect(queueInstances.get(SYNC_QUEUE_NAME).close).toHaveBeenCalled();
    expect(queueInstances.get(WEBHOOK_QUEUE_NAME).close).toHaveBeenCalled();
  });
});
