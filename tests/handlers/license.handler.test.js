const Database = require('better-sqlite3');

const mockHandlers = new Map();
let mockDb;
let testDb;

jest.mock('electron', () => ({ dialog: { showSaveDialogSync: jest.fn(() => null) } }));
jest.mock('../../electron/handlers/safeHandle', () => ({
  safeHandle: jest.fn((channel, handler) => mockHandlers.set(channel, handler)),
}));
jest.mock('../../electron/services/auth.service', () => ({
  login: jest.fn(),
  logout: jest.fn(),
}));
jest.mock('../../electron/database/db', () => ({
  get db() {
    return mockDb;
  },
}));
jest.mock('../../electron/services/licenseGuard.service', () => ({
  trustedNowFor: jest.fn(() => Date.now()),
}));
jest.mock('../../electron/services/licenseClock.service', () => ({
  hasNetworkAdapter: jest.fn(() => true),
  recheckIfFailed: jest.fn(),
  getReachability: jest.fn(() => true),
  getClockSkewMs: jest.fn(() => 0),
  claimLicense: jest.fn(),
}));
jest.mock('../../electron/services/licenseCertificate.service', () => ({
  getCertificate: jest.fn(() => null),
  syncCertificateToCloud: jest.fn(async () => null),
}));

const authService = require('../../electron/services/auth.service');
const { registerLicenseHandlers } = require('../../electron/handlers/license.handler');

describe('license.handler locked data browser', () => {
  beforeEach(() => {
    mockHandlers.clear();
    jest.clearAllMocks();
    testDb = new Database(':memory:');
    mockDb = testDb;
    testDb.exec(`
      CREATE TABLE products (id INTEGER PRIMARY KEY, name TEXT, price REAL);
      CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT);
      INSERT INTO products VALUES (1, 'قهوة تركي', 50);
      INSERT INTO customers VALUES (1, 'عميل 1');
    `);
    registerLicenseHandlers();
  });

  afterEach(() => {
    testDb.close();
  });

  test('rejects non-admin user from previewing locked data', async () => {
    authService.login.mockReturnValue({ token: 'tok-cashier', user: { id: 2, role: 'cashier', permissions: [] } });
    const handler = mockHandlers.get('license:previewData');

    await expect(handler({ sender: { id: 10 } }, { username: 'cashier', password: '123' }))
      .rejects.toThrow('مدير النظام فقط');
    expect(authService.logout).toHaveBeenCalledWith('tok-cashier');
  });

  test('allows admin to preview tables, switch tables via viewerToken, and release token', async () => {
    authService.login.mockReturnValue({ token: 'tok-admin', user: { id: 1, role: 'admin', permissions: ['*'] } });
    const previewHandler = mockHandlers.get('license:previewData');
    const releaseHandler = mockHandlers.get('license:releaseDataPreview');
    const senderEvent = { sender: { id: 10 } };

    const initial = await previewHandler(senderEvent, { username: 'admin', password: 'secret' });
    expect(authService.logout).toHaveBeenCalledWith('tok-admin');
    expect(initial.viewerToken).toMatch(/^[0-9a-f]{48}$/);
    expect(initial.tables.map((t) => t.name)).toEqual(['customers', 'products']);
    expect(initial.activeTable).toBe('customers');
    expect(initial.preview.rows).toEqual([{ id: 1, name: 'عميل 1' }]);

    // Subsequent browse uses viewerToken without calling login again
    authService.login.mockClear();
    const switched = await previewHandler(senderEvent, { viewerToken: initial.viewerToken, table: 'products' });
    expect(authService.login).not.toHaveBeenCalled();
    expect(switched.activeTable).toBe('products');
    expect(switched.preview.rows).toEqual([{ id: 1, name: 'قهوة تركي', price: 50 }]);

    // Another Electron window cannot reuse this viewerToken
    await expect(previewHandler({ sender: { id: 99 } }, { viewerToken: initial.viewerToken, table: 'products' }))
      .rejects.toThrow('انتهت جلسة استعراض البيانات');

    // Releasing ends the viewerToken
    await releaseHandler(senderEvent, initial.viewerToken);
    await expect(previewHandler(senderEvent, { viewerToken: initial.viewerToken, table: 'products' }))
      .rejects.toThrow('انتهت جلسة استعراض البيانات');
  });
});
