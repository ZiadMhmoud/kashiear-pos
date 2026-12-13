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

const { supportsAutomaticUpdates, describeUpdateError } = require('../../electron/updater');

describe('update error messages', () => {
  test('hides raw updater output (headers, URLs) behind short Arabic text', () => {
    const raw = new Error('Cannot find latest.yml in the latest release artifacts (https://github.com/x/y/releases/download/v1/latest.yml): HttpError: 404\nheaders: {...}');
    expect(describeUpdateError(raw, 'fallback')).toBe('ملف التحديث غير منشور على الخادم بعد.');
    expect(describeUpdateError(new Error('getaddrinfo ENOTFOUND github.com'), 'fallback')).toMatch(/الإنترنت/);
    expect(describeUpdateError(new Error('sha512 checksum mismatch'), 'fallback')).toMatch(/سلامة/);
    expect(describeUpdateError(new Error('weird'), 'fallback')).toBe('fallback');
  });
});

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
