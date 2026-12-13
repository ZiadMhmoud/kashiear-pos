jest.mock('electron', () => ({
  app: {
    isPackaged: true,
    getVersion: () => '1.0.2',
  },
  dialog: {},
  BrowserWindow: {},
}));

jest.mock('electron-updater', () => ({
  autoUpdater: {
    logger: null,
    autoDownload: false,
    autoInstallOnAppQuit: false,
  },
}));

jest.mock('electron-log', () => ({
  transports: { file: { level: 'info' } },
  error: jest.fn(),
  info: jest.fn(),
}));

const { supportsAutomaticUpdates } = require('../../electron/updater');

describe('automatic updater platform support', () => {
  test('supports packaged Windows and macOS apps', () => {
    expect(supportsAutomaticUpdates({ isPackaged: true, platform: 'win32' })).toBe(true);
    expect(supportsAutomaticUpdates({ isPackaged: true, platform: 'darwin' })).toBe(true);
  });

  test('supports Linux AppImage only and never enables development updates', () => {
    expect(supportsAutomaticUpdates({ isPackaged: true, platform: 'linux', appImage: '/opt/fox.AppImage' })).toBe(true);
    expect(supportsAutomaticUpdates({ isPackaged: true, platform: 'linux', appImage: '' })).toBe(false);
    expect(supportsAutomaticUpdates({ isPackaged: false, platform: 'win32' })).toBe(false);
  });
});
