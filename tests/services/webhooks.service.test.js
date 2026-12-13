const crypto = require('node:crypto');

jest.mock('../../electron/database/db', () => {
  const Database = require('better-sqlite3');
  return { db: new Database(':memory:') };
});
jest.mock('../../electron/security/vault', () => ({
  encryptSecret: (v) => `enc:${v}`,
  decryptSecret: (v) => String(v).replace(/^enc:/, ''),
}));

// Real guard, fake DNS: the "evil" host resolves to the cloud metadata address, everything else to a public IP.
jest.mock('node:dns', () => ({
  promises: {
    lookup: jest.fn(async (host) => [{ address: host === 'evil.test' ? '169.254.169.254' : '93.184.216.34' }]),
  },
}));

jest.mock('node:https', () => ({ request: jest.fn() }));

const { EventEmitter } = require('node:events');
const https = require('node:https');
const { safeLookup } = require('../../electron/security/safeUrl');
const { db } = require('../../electron/database/db');
const { ensureWebhooks } = require('../../electron/database/migrations/webhooks');
const webhooks = require('../../electron/services/webhooks.service');

describe('webhooks service', () => {
  // `transport` stands in for the network: https.request is wired to it, resolving { status } or rejecting.
  let transport;
  beforeAll(() => ensureWebhooks(db));
  beforeEach(() => {
    db.exec('DELETE FROM webhook_outbox; DELETE FROM webhooks');
    transport = jest.fn().mockResolvedValue({ status: 200 });
    https.request.mockReset().mockImplementation((url, options, onResponse) => {
      const req = new EventEmitter();
      req.destroy = (error) => req.emit('error', error);
      // microtasks only, so the suite's single setImmediate tick still lets a dispatch finish
      req.end = (body) => transport(url, { method: options.method, headers: options.headers, body }).then(
        (r) => onResponse({ statusCode: r.status, resume() {} }),
        (error) => req.emit('error', error),
      );
      return req;
    });
  });

  test('rejects bad input', async () => {
    await expect(webhooks.create({ name: '', url: 'https://a.test', events: ['sale.created'] })).rejects.toThrow('اسم');
    await expect(webhooks.create({ name: 'x', url: 'ftp://a.test', events: ['sale.created'] })).rejects.toThrow('http');
    await expect(webhooks.create({ name: 'x', url: 'https://a.test', events: ['nope'] })).rejects.toThrow('حدث');
  });

  test('SSRF: an internal address is refused when saving, on create and on update', async () => {
    for (const url of ['https://evil.test/hook', 'https://127.0.0.1/x', 'https://[::1]/x', 'https://10.0.0.5/x', 'https://2130706433/x']) {
      await expect(webhooks.create({ name: 'ssrf', url, events: ['sale.created'] })).rejects.toThrow('داخلي');
    }
    const hook = await webhooks.create({ name: 'ok', url: 'https://a.test/hook', events: ['sale.created'] });
    await expect(webhooks.update(hook.id, { name: 'ok', url: 'https://evil.test/hook', events: ['sale.created'] })).rejects.toThrow('داخلي');
    expect(webhooks.list()).toHaveLength(1);
  });

  describe('retry outbox', () => {
    const tick = () => new Promise((r) => setImmediate(r));
    const queued = () => db.prepare('SELECT * FROM webhook_outbox').all();
    const makeDue = () => db.exec("UPDATE webhook_outbox SET next_at = datetime('now', '-1 minute')");

    test('a dropped connection is queued and sent again later with the same body', async () => {
      await webhooks.create({ name: 'shop', url: 'https://a.test/hook', events: ['sale.created'] });
      transport = jest.fn().mockRejectedValue(new Error('offline'));
      webhooks.dispatch('sale.created', { id: 7 });
      await tick();
      expect(queued()).toHaveLength(1);
      const firstBody = transport.mock.calls[0][1].body;

      await webhooks.retryPending();
      expect(transport).toHaveBeenCalledTimes(1); // not due yet

      makeDue();
      transport = jest.fn().mockResolvedValue({ ok: true, status: 200 });
      await webhooks.retryPending();
      expect(transport.mock.calls[0][1].body).toBe(firstBody);
      expect(queued()).toHaveLength(0);
    });

    test('a server error is retried, a refusal (4xx) is not', async () => {
      await webhooks.create({ name: 'shop', url: 'https://a.test/hook', events: ['sale.created'] });
      transport = jest.fn().mockResolvedValue({ ok: false, status: 503 });
      webhooks.dispatch('sale.created', { id: 1 });
      await tick();
      expect(queued()).toHaveLength(1);

      db.exec('DELETE FROM webhook_outbox');
      transport = jest.fn().mockResolvedValue({ ok: false, status: 400 });
      webhooks.dispatch('sale.created', { id: 2 });
      await tick();
      expect(queued()).toHaveLength(0);
    });

    test('gives up after the fifth failed delivery', async () => {
      await webhooks.create({ name: 'shop', url: 'https://a.test/hook', events: ['sale.created'] });
      transport = jest.fn().mockRejectedValue(new Error('offline'));
      webhooks.dispatch('sale.created', { id: 7 });
      await tick();
      for (let i = 0; i < 3; i++) { makeDue(); await webhooks.retryPending(); expect(queued()).toHaveLength(1); }
      makeDue();
      await webhooks.retryPending();
      expect(queued()).toHaveLength(0);
      expect(transport).toHaveBeenCalledTimes(5);
    });

    test('a deleted or switched-off hook drops its queued deliveries', async () => {
      const hook = await webhooks.create({ name: 'shop', url: 'https://a.test/hook', events: ['sale.created'] });
      transport = jest.fn().mockRejectedValue(new Error('offline'));
      webhooks.dispatch('sale.created', { id: 7 });
      await tick();
      await webhooks.update(hook.id, { name: 'shop', url: 'https://a.test/hook', events: ['sale.created'], is_active: false });
      makeDue();
      await webhooks.retryPending();
      expect(queued()).toHaveLength(0);
    });
  });

  test('dispatch posts a signed body only to active hooks subscribed to the event', async () => {
    const hook = await webhooks.create({ name: 'shop', url: 'https://a.test/hook', events: ['sale.created'] });
    await webhooks.create({ name: 'off', url: 'https://b.test', events: ['sale.created'], is_active: false });
    await webhooks.create({ name: 'other', url: 'https://c.test', events: ['customer.created'] });
    expect(hook.secret).toMatch(/^whsec_/);

    webhooks.dispatch('sale.created', { id: 7 });
    await new Promise((r) => setImmediate(r));

    expect(transport).toHaveBeenCalledTimes(1);
    const [url, init] = transport.mock.calls[0];
    expect(url).toBe('https://a.test/hook');
    expect(JSON.parse(init.body)).toMatchObject({ event: 'sale.created', data: { id: 7 } });
    const expected = `sha256=${crypto.createHmac('sha256', hook.secret).update(init.body).digest('hex')}`;
    expect(init.headers['X-Fox-Signature']).toBe(expected);
    expect(webhooks.list().find((h) => h.id === hook.id).last_status).toBe(200);
  });

  test('SSRF: a legacy hook already saved with an internal address is never fetched or retried', async () => {
    const repo = require('../../electron/repositories/webhooks.repository');
    for (const url of ['https://evil.test/hook', 'https://127.0.0.1/x', 'https://[::1]/x']) {
      const hook = repo.createWebhook({ name: 'legacy', url, events: ['sale.created'], is_active: true, secret: 's' });
      await expect(webhooks.test(hook.id)).resolves.toMatchObject({ ok: false, retry: false });
    }
    expect(transport).not.toHaveBeenCalled();
  });

  test('a redirect is not followed and is never retried', async () => {
    transport = jest.fn().mockResolvedValue({ status: 302 });
    const hook = await webhooks.create({ name: 'shop', url: 'https://a.test/hook', events: ['sale.created'] });
    await expect(webhooks.test(hook.id)).resolves.toMatchObject({ ok: false, status: 302, retry: false });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  test('SSRF: the connection uses the checked lookup, and a rebind to an internal address is refused without retry', async () => {
    const hook = await webhooks.create({ name: 'shop', url: 'https://a.test/hook', events: ['sale.created'] });
    await webhooks.test(hook.id);
    expect(https.request.mock.calls[0][1].lookup).toBe(safeLookup);

    transport = jest.fn().mockRejectedValue(Object.assign(new Error('x'), { code: 'EBLOCKED' }));
    await expect(webhooks.test(hook.id)).resolves.toMatchObject({ ok: false, retry: false, error: expect.stringContaining('داخلي') });
  });

  test('a hook that keeps failing is switched off, and the admin re-enabling it resets the counter', async () => {
    const { AUTO_DISABLE_AFTER } = require('../../electron/repositories/webhooks.repository');
    transport = jest.fn().mockResolvedValue({ status: 500 });
    const hook = await webhooks.create({ name: 'flaky', url: 'https://a.test/hook', events: ['sale.created'] });

    for (let i = 0; i < AUTO_DISABLE_AFTER - 1; i++) await webhooks.test(hook.id);
    expect(webhooks.list()[0]).toMatchObject({ is_active: true });
    await webhooks.test(hook.id);
    expect(webhooks.list()[0]).toMatchObject({ is_active: false, disabled_reason: expect.stringContaining('تلقائيًا') });

    // Admin re-enables the hook; the counter must restart so a one-off blip does not instantly disable it again.
    await webhooks.update(hook.id, { name: 'flaky', url: 'https://a.test/hook', events: ['sale.created'], is_active: true });
    expect(webhooks.list()[0]).toMatchObject({ is_active: true, consecutive_failures: 0, disabled_reason: null });

    // A success before the limit also resets.
    transport = jest.fn().mockResolvedValue({ status: 500 });
    for (let i = 0; i < 5; i++) await webhooks.test(hook.id);
    transport = jest.fn().mockResolvedValue({ status: 200 });
    await webhooks.test(hook.id);
    expect(webhooks.list()[0].consecutive_failures).toBe(0);
  });

  test('a failing endpoint is recorded, not thrown', async () => {
    transport = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));
    const hook = await webhooks.create({ name: 'dead', url: 'https://dead.test:1', events: ['sale.created'] });
    await expect(webhooks.test(hook.id)).resolves.toMatchObject({ ok: false, error: 'فشل الاتصال' });
    expect(webhooks.list()[0].last_error).toBe('فشل الاتصال'); // the raw ECONNREFUSED stays out of the UI
  });
});
