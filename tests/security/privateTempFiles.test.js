const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  cleanupStaleDirectories,
  createPrivateCopy,
} = require('../../electron/security/privateTempFiles');

describe('private temporary files', () => {
  let userData;

  beforeEach(() => {
    userData = fs.mkdtempSync(path.join(os.tmpdir(), 'private-open-files-'));
  });

  afterEach(() => fs.rmSync(userData, { recursive: true, force: true }));

  test('keeps opened plaintext copies under userData and removes them on cleanup', () => {
    const copy = createPrivateCopy(
      { getPath: () => userData },
      Buffer.from('private'),
      '.txt',
      60_000
    );
    expect(copy.filePath).toContain(path.join(userData, 'open-files', 'fox-open-'));
    expect(fs.readFileSync(copy.filePath, 'utf8')).toBe('private');

    copy.cleanup();

    expect(fs.existsSync(copy.filePath)).toBe(false);
  });

  test('removes only stale managed temporary directories', () => {
    const root = path.join(userData, 'open-files');
    const stale = path.join(root, 'fox-open-old');
    const fresh = path.join(root, 'fox-open-new');
    fs.mkdirSync(stale, { recursive: true });
    fs.mkdirSync(fresh);
    const oldTime = new Date(Date.now() - 48 * 60 * 60 * 1000);
    fs.utimesSync(stale, oldTime, oldTime);

    cleanupStaleDirectories(root);

    expect(fs.existsSync(stale)).toBe(false);
    expect(fs.existsSync(fresh)).toBe(true);
  });
});
