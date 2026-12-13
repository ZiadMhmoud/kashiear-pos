/** @description Real shop.db (full schema) + real media files: back up, destroy, restore, and read everything back. */
jest.mock('electron', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const mockUserDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fox-restore-e2e-'));
  return {
    app: { relaunch: jest.fn(), exit: jest.fn(), getPath: jest.fn(() => mockUserDataDir) },
    dialog: {},
  };
});

const fs = require('node:fs');
const path = require('node:path');
const { db, dbPath, initDatabase, runAllMigrations } = require('../../electron/database/db');
const { getDbKeyHex, openEncryptedDatabase } = require('../../electron/security/dbKey');
const media = require('../../electron/services/mediaFiles');
const backupService = require('../../electron/services/backup.service');

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const mediaDir = path.join(path.dirname(dbPath), 'media');
const backupFile = path.join(path.dirname(dbPath), 'restore-test-backup.db');

beforeAll(() => {
  initDatabase();
  runAllMigrations();
});

afterAll(() => {
  try {
    require('../../electron/database/db').closeDatabase();
  } catch {}
  fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
});

test('backup then restore brings back rows and pictures', async () => {
  db.prepare("INSERT INTO settings (key, value) VALUES ('restore_marker', 'before disaster')").run();
  db.prepare("INSERT INTO products (name) VALUES ('بضاعة مهمة')").run();
  const ref = media.save(PNG);

  const backup = await backupService.backupNow(backupFile);
  expect(backup.success).toBe(true);
  expect(fs.existsSync(`${backupFile}.media`)).toBe(true);

  // Disaster: data gone, picture file gone.
  db.prepare("DELETE FROM settings WHERE key = 'restore_marker'").run();
  db.exec('PRAGMA foreign_keys = OFF; DELETE FROM products; PRAGMA foreign_keys = ON;');
  fs.rmSync(mediaDir, { recursive: true, force: true });
  expect(media.load(ref)).toBeNull();

  const result = await backupService.restoreDatabase(backupFile);
  expect(result.success).toBe(true);

  const restored = openEncryptedDatabase(dbPath, {
    keyHex: getDbKeyHex(path.dirname(dbPath)),
    readonly: true,
  });
  try {
    expect(restored.prepare("SELECT value FROM settings WHERE key = 'restore_marker'").get().value).toBe('before disaster');
    expect(restored.prepare("SELECT COUNT(*) AS n FROM products WHERE name = 'بضاعة مهمة'").get().n).toBe(1);
  } finally {
    restored.close();
  }
  expect(media.load(ref)).toBe(PNG);
});

test('legacy base64 pictures are moved out of the database and still read back', () => {
  const live = openEncryptedDatabase(dbPath, {
    keyHex: getDbKeyHex(path.dirname(dbPath)),
  });
  try {
    live.pragma('foreign_keys = OFF');
    live.prepare("INSERT INTO work_order_photos (work_order_id, phase, caption, data) VALUES (999, 'before', 'x', ?)").run(PNG);
    const moved = media.migrateLegacy(live);
    expect(moved).toBeGreaterThanOrEqual(1);
    const row = live.prepare("SELECT data FROM work_order_photos WHERE work_order_id = 999").get();
    expect(row.data).toMatch(/^file:/);
    expect(media.load(row.data)).toBe(PNG);
    expect(media.migrateLegacy(live)).toBe(0);
  } finally {
    live.close();
  }
});
