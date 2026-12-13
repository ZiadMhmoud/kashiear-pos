const childProcess = require('node:child_process');
jest.mock('node:child_process', () => ({
  spawnSync: jest.fn(() => ({ status: 0 })),
}));

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = childProcess;
const { lockSensitiveFiles } = require('../../electron/security/dataLock');

describe('sensitive data directory permissions', () => {
  let root;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'data-lock-'));
    spawnSync.mockClear();
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  test('locks nested CRM, media, and temporary-open-file directories', () => {
    const folders = ['crm-attachments', 'media', 'open-files'];
    for (const folder of folders) {
      const nested = path.join(root, folder, 'nested');
      fs.mkdirSync(nested, { recursive: true });
      fs.writeFileSync(path.join(nested, 'item.bin'), 'private');
    }

    expect(lockSensitiveFiles(root)).toBe(true);

    if (process.platform === 'win32') {
      expect(spawnSync).toHaveBeenCalledWith(
        'icacls',
        expect.arrayContaining(['/reset', '/T', '/C']),
        expect.objectContaining({ windowsHide: true })
      );
      // /T must never be combined with the folder-only (OI)(CI) grant: that empties every file's ACL.
      for (const [, args] of spawnSync.mock.calls) {
        if (args.includes('/grant:r') && args.some((a) => a.includes('(OI)(CI)'))) expect(args).not.toContain('/T');
      }
    } else {
      for (const folder of folders) {
        expect(fs.statSync(path.join(root, folder)).mode & 0o777).toBe(0o700);
        expect(fs.statSync(path.join(root, folder, 'nested')).mode & 0o777).toBe(0o700);
        expect(fs.statSync(path.join(root, folder, 'nested', 'item.bin')).mode & 0o777).toBe(0o600);
      }
    }
  });
});
