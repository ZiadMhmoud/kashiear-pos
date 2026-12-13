const mockRegisteredHandlers = new Map();

jest.mock('../../electron/services/licenseGuard.service', () => ({ requireActiveLicense: jest.fn() }));
jest.mock('electron', () => ({
  ipcMain: {
    handle: jest.fn((channel, handler) => mockRegisteredHandlers.set(channel, handler)),
  },
}));

jest.mock('../../electron/services/auth.service', () => ({
  getCurrentSession: jest.fn(),
  runWithSession: jest.fn((session, callback) => callback()),
  runWithPermission: jest.fn((permission, callback) => callback()),
  requirePermission: jest.fn(),
}));


const authService = require('../../electron/services/auth.service');
const { requireActiveLicense } = require('../../electron/services/licenseGuard.service');
const { safeHandle } = require('../../electron/handlers/safeHandle');

describe('safeHandle IPC session context', () => {
  beforeEach(() => {
    mockRegisteredHandlers.clear();
    jest.clearAllMocks();
    authService.getCurrentSession.mockReturnValue({ id: 7, role: 'admin' });
    authService.runWithSession.mockImplementation((session, callback) => callback());
    authService.runWithPermission.mockImplementation((permission, callback) => callback());
  });

  test('runs a protected handler with the session belonging to its Electron window', async () => {
    const session = { id: 7, role: 'admin' };
    const event = { sender: { id: 42 } };
    const payload = { name: 'test' };
    const handler = jest.fn(() => 'created');
    authService.getCurrentSession.mockReturnValue(session);

    safeHandle('products:addWithVariant', handler);

    await expect(mockRegisteredHandlers.get('products:addWithVariant')(event, payload))
      .resolves.toBe('created');
    expect(authService.getCurrentSession).toHaveBeenCalledWith(42);
    expect(authService.runWithSession).toHaveBeenCalledWith(session, expect.any(Function));
    expect(authService.requirePermission).toHaveBeenCalledWith('products.create');
    expect(handler).toHaveBeenCalledWith(event, payload);
  });

  test('read-only LAN status polls work before login without tripping the tamper path', async () => {
    authService.getCurrentSession.mockReturnValue(null);
    for (const channel of ['lan:getRealtimeStatus', 'lan:getStatus', 'lan:getLocalIps']) {
      const handler = jest.fn(() => ({ ok: true }));
      safeHandle(channel, handler);
      await expect(mockRegisteredHandlers.get(channel)({ sender: { id: 1 } })).resolves.toEqual({ ok: true });
    }
    expect(authService.runWithSession).not.toHaveBeenCalled();
  });

  test('other LAN channels stay behind the admin check', async () => {
    authService.getCurrentSession.mockReturnValue(null);
    authService.requirePermission.mockImplementation(() => { throw new Error('يجب تسجيل الدخول أولاً'); });
    const handler = jest.fn();
    safeHandle('lan:startServer', handler);
    await expect(mockRegisteredHandlers.get('lan:startServer')({ sender: { id: 1, send: jest.fn(), isDestroyed: () => false } })).rejects.toThrow();
    expect(handler).not.toHaveBeenCalled();
  });

  test('rejects a protected handler when its window has no authenticated session', async () => {
    const handler = jest.fn();
    authService.getCurrentSession.mockReturnValue(null);
    authService.requirePermission.mockImplementation(() => {
      throw new Error('يجب تسجيل الدخول أولاً');
    });

    safeHandle('sales:create', handler);

    await expect(mockRegisteredHandlers.get('sales:create')({ sender: { id: 42 } }, {}))
      .rejects.toThrow('يجب تسجيل الدخول أولاً');
    expect(authService.runWithSession).toHaveBeenCalledWith(null, expect.any(Function));
    expect(handler).not.toHaveBeenCalled();
  });

  test('lets a busy cashier ring up more than the 5-per-40s write limit', async () => {
    const handler = jest.fn(() => 'sold');
    authService.requirePermission.mockImplementation(() => {});
    safeHandle('sales:create', handler);

    for (let sale = 0; sale < 8; sale += 1) {
      await expect(mockRegisteredHandlers.get('sales:create')({ sender: { id: 42 } }, {}))
        .resolves.toBe('sold');
    }
  });

  test.each(['auth:login', 'central:request'])(
    'keeps %s outside the local session wrapper',
    async (channel) => {
      const handler = jest.fn(() => 'handled');
      safeHandle(channel, handler);

      await expect(mockRegisteredHandlers.get(channel)({ sender: { id: 42 } }))
        .resolves.toBe('handled');
      // getCurrentSession may be read to key the login rate limit; what matters is
      // that these channels never run inside the local session/permission wrapper.
      expect(authService.runWithSession).not.toHaveBeenCalled();
      expect(authService.requirePermission).not.toHaveBeenCalled();
    }
  );

  test.each([
    'license:exportData',
    'license:previewData',
    'license:exportTable',
    'license:releaseDataPreview',
    'license:getAgreement',
  ])('keeps %s open when the license has expired so the owner can take their data out', async (channel) => {
    requireActiveLicense.mockRejectedValueOnce(new Error('انتهت مدة الترخيص'));
    const handler = jest.fn(() => 'allowed');
    safeHandle(channel, handler);

    await expect(mockRegisteredHandlers.get(channel)({ sender: { id: 1 } }, {}))
      .resolves.toBe('allowed');
    expect(handler).toHaveBeenCalled();
  });
});