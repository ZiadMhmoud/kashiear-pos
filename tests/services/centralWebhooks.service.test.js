const crypto = require('node:crypto');

jest.mock('node:dns', () => ({
  promises: {
    lookup: jest.fn(async (host) => [{ address: host === 'evil.test' ? '169.254.169.254' : '93.184.216.34' }]),
  },
}));

jest.mock('node:https', () => ({ request: jest.fn() }));

const { EventEmitter } = require('node:events');
const https = require('node:https');
const centralWebhooks = require('../../electron/services/centralWebhooks.service');

describe('centralWebhooks.service', () => {
  let transport;

  beforeEach(() => {
    transport = jest.fn().mockResolvedValue({ status: 200 });
    https.request.mockReset().mockImplementation((url, options, onResponse) => {
      const req = new EventEmitter();
      req.destroy = (error) => req.emit('error', error);
      req.end = (body) => transport(url, { method: options.method, headers: options.headers, body }).then(
        (r) => onResponse({ statusCode: r.status, resume() {} }),
        (error) => req.emit('error', error),
      );
      return req;
    });
  });

  test('validates input and blocks SSRF internal addresses on create', async () => {
    const queryWrite = jest.fn();
    await expect(centralWebhooks.create(queryWrite, { name: '', url: 'https://a.test', events: ['sale.created'] }))
      .rejects.toThrow('اسم');
    await expect(centralWebhooks.create(queryWrite, { name: 'x', url: 'http://a.test', events: ['sale.created'] }))
      .rejects.toThrow('https');
    await expect(centralWebhooks.create(queryWrite, { name: 'x', url: 'https://a.test', events: ['unknown'] }))
      .rejects.toThrow('حدث');

    for (const url of ['https://evil.test/hook', 'https://127.0.0.1/x', 'https://10.0.0.1/x']) {
      await expect(centralWebhooks.create(queryWrite, { name: 'ssrf', url, events: ['sale.created'] }))
        .rejects.toThrow('داخلي');
    }
    expect(queryWrite).not.toHaveBeenCalled();
  });

  test('create returns secret once while list strips secret', async () => {
    const row = {
      id: 1,
      name: 'ERP Sync',
      url: 'https://a.test/hook',
      secret: 'whsec_test',
      events: ['sale.created', 'sync.pushed'],
      is_active: true,
      consecutive_failures: 0,
    };
    const queryWrite = jest.fn().mockResolvedValue({ rows: [row] });
    const queryRead = jest.fn().mockResolvedValue({ rows: [row] });

    const created = await centralWebhooks.create(queryWrite, {
      name: 'ERP Sync',
      url: 'https://a.test/hook',
      events: ['sale.created', 'sync.pushed'],
    });
    expect(created.secret).toMatch(/^whsec_/);

    const listed = await centralWebhooks.list(queryRead);
    expect(listed).toHaveLength(1);
    expect(listed[0].secret).toBeUndefined();
    expect(listed[0].events).toEqual(['sale.created', 'sync.pushed']);
  });

  test('deliverSignedWebhook signs body and classifies 2xx / 5xx / 4xx / network errors', async () => {
    const hook = {
      id: 10,
      name: 'Partner',
      url: 'https://a.test/hook',
      secret: 'whsec_abc',
      events: ['sale.created'],
      is_active: true,
    };
    const queryRead = jest.fn().mockResolvedValue({ rows: [hook] });
    const queryWrite = jest.fn().mockResolvedValue({ rows: [] });
    const body = JSON.stringify({ event: 'sale.created', data: { id: 42 } });

    // 200 OK
    const okRes = await centralWebhooks.deliverSignedWebhook({ queryRead, queryWrite, hookId: 10, event: 'sale.created', body });
    expect(okRes).toEqual({ ok: true, status: 200, retry: false, error: undefined });
    const [, init] = transport.mock.calls[0];
    expect(init.headers['X-Fox-Event']).toBe('sale.created');
    expect(init.headers['X-Fox-Signature']).toBe(
      `sha256=${crypto.createHmac('sha256', 'whsec_abc').update(body).digest('hex')}`
    );

    // 503 Service Unavailable -> retryable
    transport = jest.fn().mockResolvedValue({ status: 503 });
    const retryRes = await centralWebhooks.deliverSignedWebhook({ queryRead, queryWrite, hookId: 10, event: 'sale.created', body });
    expect(retryRes).toEqual({ ok: false, status: 503, retry: true, error: 'HTTP 503' });

    // 400 Bad Request -> non-retryable
    transport = jest.fn().mockResolvedValue({ status: 400 });
    const badRes = await centralWebhooks.deliverSignedWebhook({ queryRead, queryWrite, hookId: 10, event: 'sale.created', body });
    expect(badRes).toEqual({ ok: false, status: 400, retry: false, error: 'HTTP 400' });

    // Network drop -> retryable
    transport = jest.fn().mockRejectedValue(new Error('ECONNRESET'));
    const netRes = await centralWebhooks.deliverSignedWebhook({ queryRead, queryWrite, hookId: 10, event: 'sale.created', body });
    expect(netRes).toEqual({ ok: false, status: null, retry: true, error: 'فشل الاتصال' });
  });

  test('dispatchEvent enqueues one job per matching active webhook', async () => {
    const queryRead = jest.fn().mockResolvedValue({ rows: [{ id: 1 }, { id: 3 }] });
    const queryWrite = jest.fn();
    const enqueueWebhook = jest.fn().mockResolvedValue({ queued: true });

    const res = await centralWebhooks.dispatchEvent({
      queryRead,
      queryWrite,
      enqueueWebhook,
      event: 'sync.pushed',
      payload: { branch_id: 2, records_count: 5 },
    });

    expect(res).toEqual({ matched: 2, queued: 2 });
    expect(enqueueWebhook).toHaveBeenCalledTimes(2);
    expect(enqueueWebhook).toHaveBeenNthCalledWith(1, expect.objectContaining({ hookId: 1, event: 'sync.pushed' }));
    expect(enqueueWebhook).toHaveBeenNthCalledWith(2, expect.objectContaining({ hookId: 3, event: 'sync.pushed' }));
  });
});

describe('central webhook secret sealing', () => {
  const svc = require('../../electron/services/centralWebhooks.service');
  afterEach(() => { delete process.env.WEBHOOK_SECRET_KEY; });

  test('with a key the stored secret is sealed and the returned one is plain', async () => {
    process.env.WEBHOOK_SECRET_KEY = 'k'.repeat(32);
    const queryWrite = jest.fn().mockResolvedValue({ rows: [{ id: 1, name: 'n', url: 'https://8.8.8.8/h', events: ['sale.created'], is_active: true }] });
    const created = await svc.create(queryWrite, { name: 'n', url: 'https://8.8.8.8/h', events: ['sale.created'] });
    const stored = queryWrite.mock.calls[0][1][2];
    expect(stored).toMatch(/^enc:gcm:/);
    expect(stored).not.toContain(created.secret);
    expect(created.secret).toMatch(/^whsec_/);
  });
});
