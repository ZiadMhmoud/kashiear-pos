const mockSettings = new Map();
const mockFetch = jest.fn();
const mockDb = {
  prepare: jest.fn((sql) => ({
    all: () => (sql.includes('FROM customers') ? [{
      id: 1,
      uuid: 'customer-1',
      name: 'Test customer',
      phone: '01000000000',
      email: null,
      loyalty_points: 0,
      is_active: 1,
      updated_at: '2026-12-12 08:00:00',
    }] : []),
    get: () => ({ uuid: 'customer-1', is_synced: 1 }),
    run: jest.fn(),
  })),
};

jest.mock('../../electron/security/deviceId', () => ({ getDeviceId: () => 'a'.repeat(64) }));
jest.mock('../../electron/services/logger.service', () => ({ logError: jest.fn() }));
jest.mock('../../electron/database/db', () => ({ db: mockDb }));
jest.mock('../../electron/database/transaction', () => ({ transactionOf: () => ({ wrap: (fn) => fn }) }));
jest.mock('../../electron/repositories/settings.repository', () => ({
  get: (key) => mockSettings.get(key) ?? null,
  set: (key, value) => {
    mockSettings.set(key, String(value));
    return { key, value };
  },
}));
jest.mock('../../electron/services/circuitBreaker.service', () => ({ guardedFetch: (...args) => mockFetch(...args) }));

const service = require('../../electron/services/cloudCustomerSync.service');

const response = (ok, body, status = ok ? 200 : 503) => ({
  ok,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
});

describe('Cloudflare customer-sync disclosure', () => {
  beforeEach(() => {
    mockSettings.clear();
    mockFetch.mockReset();
    mockDb.prepare.mockClear();
  });

  test('does not push, pull, or auto-sync customer data before the owner accepts the disclosure', async () => {
    expect(await service.pushCustomersToCloud()).toMatchObject({ success: false });
    expect(await service.pullCustomersFromCloud()).toMatchObject({ success: false });
    expect(await service.syncSingleCustomer(1)).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  test('records an admin acceptance and then permits customer sync', async () => {
    mockFetch.mockResolvedValue(response(true, { success: true, count: 1 }));

    const accepted = service.acceptDisclosure(7);
    expect(accepted).toMatchObject({ accepted: true, acceptedBy: '7', version: '1.0' });
    expect(accepted.acceptedAt).toBeTruthy();

    const result = await service.pushCustomersToCloud();
    expect(result).toMatchObject({ success: true, count: 1 });
    expect(mockFetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/sync/customers'),
      expect.objectContaining({ method: 'POST' })
    );
  });

  test('disabling sync deletes the cloud archive and clears the accepted disclosure', async () => {
    service.acceptDisclosure(7);
    mockFetch.mockResolvedValue(response(true, { success: true, count: 3 }));

    const result = await service.revokeDisclosure(7);
    expect(result).toMatchObject({ success: true, accepted: false, deletedCount: 3, revocationPending: false });
    expect(mockFetch.mock.calls[0][1].method).toBe('DELETE');
  });

  test('an owner can purge a legacy cloud archive without accepting the current disclosure', async () => {
    mockFetch.mockResolvedValue(response(true, { success: true, count: 2 }));

    const result = await service.revokeDisclosure(7);

    expect(result).toMatchObject({ success: true, accepted: false, deletedCount: 2 });
    expect(mockFetch.mock.calls[0][1].method).toBe('DELETE');
  });

  test('a failed cloud deletion keeps sync disabled and records a retryable pending state', async () => {
    service.acceptDisclosure(7);
    mockFetch.mockResolvedValueOnce(response(false, { error: 'offline' }, 503));

    const result = await service.revokeDisclosure(7);
    expect(result).toMatchObject({ success: false, enabled: false, deletionPending: true });
    expect(service.getDisclosureStatus()).toMatchObject({ accepted: false, revocationPending: true });

    mockFetch.mockResolvedValueOnce(response(true, { success: true, count: 0 }));
    const retried = await service.revokeDisclosure(7);
    expect(retried).toMatchObject({ success: true, accepted: false, revocationPending: false });
  });

  test('anonymizing a synced customer deletes only that customer from its cloud archive', async () => {
    mockFetch.mockResolvedValue(response(true, { success: true, count: 1 }));

    await expect(service.deleteCustomerFromCloud(1)).resolves.toMatchObject({ success: true });
    const [url, options] = mockFetch.mock.calls[0];
    expect(new URL(url).searchParams.get('uuid')).toBe('customer-1');
    expect(options.method).toBe('DELETE');
  });
});
