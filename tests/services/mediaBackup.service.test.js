const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  encryptBuffer,
} = require('../../electron/security/fileEncryption');
const {
  createEncryptedMediaBackup,
  restoreMediaBackup,
} = require('../../electron/services/mediaBackup.service');

describe('media backup encryption', () => {
  let root;
  let key;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'media-backup-'));
    key = crypto.randomBytes(32);
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  test('encrypts nested media and restores its original bytes', async () => {
    const source = path.join(root, 'media');
    const sidecar = path.join(root, 'backup.db.media');
    const restored = path.join(root, 'restored-media');
    const expected = Buffer.from('private customer image payload');
    fs.mkdirSync(path.join(source, 'customers'), { recursive: true });
    fs.writeFileSync(path.join(source, 'customers', 'photo.jpg'), expected);

    await createEncryptedMediaBackup(source, sidecar, key);

    const encryptedFiles = fs.readdirSync(sidecar)
      .filter((name) => name.endsWith('.enc') && name !== '.manifest.enc');
    expect(encryptedFiles).toHaveLength(1);
    expect(fs.readFileSync(path.join(sidecar, encryptedFiles[0])).includes(expected)).toBe(false);

    await restoreMediaBackup(sidecar, restored, key);
    expect(fs.readFileSync(path.join(restored, 'customers', 'photo.jpg'))).toEqual(expected);
  });

  test('continues to restore legacy plaintext media folders', async () => {
    const legacy = path.join(root, 'old-backup.db.media');
    const restored = path.join(root, 'restored-media');
    fs.mkdirSync(path.join(legacy, 'signatures'), { recursive: true });
    fs.writeFileSync(path.join(legacy, 'signatures', 'sign.png'), Buffer.from('legacy'));

    await restoreMediaBackup(legacy, restored, key);

    expect(fs.readFileSync(path.join(restored, 'signatures', 'sign.png'), 'utf8')).toBe('legacy');
  });

  test('rejects encrypted manifests with paths outside the media directory', async () => {
    const sidecar = path.join(root, 'crafted.db.media');
    const marker = '.fox-media-backup';
    fs.mkdirSync(sidecar);
    fs.writeFileSync(path.join(sidecar, marker), 'FOX-MEDIA-BACKUP-v1');
    fs.writeFileSync(
      path.join(sidecar, '.manifest.enc'),
      encryptBuffer(Buffer.from(JSON.stringify([{
        path: '../escape.txt',
        encryptedName: `${crypto.randomUUID()}.enc`,
      }])), key)
    );

    await expect(restoreMediaBackup(sidecar, path.join(root, 'restored'), key))
      .rejects.toThrow('مسار ملف الوسائط في النسخة غير صالح');
    expect(fs.existsSync(path.join(root, 'escape.txt'))).toBe(false);
  });
});
