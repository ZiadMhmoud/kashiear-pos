const mockRegisteredHandlers = new Map();

jest.mock('electron', () => ({
  app: {
    relaunch: jest.fn(),
    quit: jest.fn(),
  },
}));

jest.mock('../../electron/services/auth.service', () => ({
  requireAuth: jest.fn(),
}));

jest.mock('../../electron/updater', () => ({
  getUpdateStatus: jest.fn(),
  checkForAppUpdate: jest.fn(),
  installDownloadedUpdate: jest.fn(),
}));

jest.mock('../../electron/services/releaseHistory.service', () => ({
  getReleaseHistory: jest.fn(),
}));

jest.mock('../../electron/handlers/safeHandle', () => ({
  safeHandle: jest.fn((channel, handler, options) => {
    mockRegisteredHandlers.set(channel, { handler, options });
  }),
}));

const { app } = require('electron');
const authService = require('../../electron/services/auth.service');
const updater = require('../../electron/updater');
const releaseHistory = require('../../electron/services/releaseHistory.service');
const { registerAppHandlers } = require('../../electron/handlers/app.handler');

describe('app restart handler', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRegisteredHandlers.clear();
    registerAppHandlers();
  });

  test('requires an authenticated caller and relaunches the application', async () => {
    const event = { sender: { id: 12 } };
    const { handler, options } = mockRegisteredHandlers.get('app:restart');

    options.authorize(event);
    expect(handler(event)).toEqual({ success: true });

    expect(authService.requireAuth).toHaveBeenCalledWith(12);
    expect(app.relaunch).toHaveBeenCalledTimes(1);
    expect(app.quit).toHaveBeenCalledTimes(1);
  });

  test('authenticated clients can read update state, check, install, and view release history', async () => {
    const event = { sender: { id: 12 } };
    const state = { state: 'downloaded', currentVersion: '1.0.2' };
    const releases = [{ tag: 'v1.0.3', version: '1.0.3' }];
    updater.getUpdateStatus.mockReturnValue(state);
    updater.checkForAppUpdate.mockResolvedValue(state);
    updater.installDownloadedUpdate.mockReturnValue({ success: true });
    releaseHistory.getReleaseHistory.mockResolvedValue(releases);

    const calls = [
      ['app:getUpdateStatus', [], state],
      ['app:checkForUpdate', [], state],
      ['app:installUpdate', [], { success: true }],
      ['app:getReleaseHistory', [true], releases],
    ];

    for (const [channel, args, expected] of calls) {
      const { handler, options } = mockRegisteredHandlers.get(channel);
      options.authorize(event);
      const result = handler(event, ...args);
      if (result && typeof result.then === 'function') {
        await expect(result).resolves.toEqual(expected);
      } else {
        expect(result).toEqual(expected);
      }
    }

    expect(authService.requireAuth).toHaveBeenCalledTimes(4);
    expect(releaseHistory.getReleaseHistory).toHaveBeenCalledWith(true);
  });
});
