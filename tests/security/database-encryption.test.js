const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3-multiple-ciphers');
const {
  KEY_FILE,
  getDbKeyHex,
  hasDbKey,
  getPortableBackupKeyHex,
  isPlaintextSqliteFile,
  openEncryptedDatabase,
  encryptPlaintextFileInPlace,
  rekeyDatabaseFile,
  encryptExistingBackupsInDir,
  _resetCache,
} = require('../../electron/security/dbKey');

describe('Database full-file SQLCipher encryption (dbKey)', () => {
  let tmpDir;

  beforeEach(() => {
    _resetCache();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fox-db-enc-'));
  });

  afterEach(() => {
    _resetCache();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('generates a sealed .db.key and never exposes the raw key in plaintext', () => {
    expect(hasDbKey(tmpDir)).toBe(false);
    const keyHex = getDbKeyHex(tmpDir);
    expect(keyHex).toMatch(/^[0-9a-f]{64}$/);
    expect(hasDbKey(tmpDir)).toBe(true);

    const diskContent = fs.readFileSync(path.join(tmpDir, KEY_FILE), 'utf8');
    expect(diskContent.startsWith('enc:dbk:v1:')).toBe(true);
    expect(diskContent).not.toContain(keyHex);

    // Cached + persisted reload returns the exact same key
    _resetCache();
    expect(getDbKeyHex(tmpDir)).toBe(keyHex);
  });

  test('throws instead of overwriting when .db.key is corrupted', () => {
    getDbKeyHex(tmpDir);
    fs.writeFileSync(path.join(tmpDir, KEY_FILE), 'enc:dbk:v1:bad:bad:bad');
    _resetCache();
    expect(() => getDbKeyHex(tmpDir)).toThrow();
  });

  test('encrypts database files so SQLite tools without the key cannot read them', () => {
    const dbFile = path.join(tmpDir, 'shop.db');
    const keyHex = getDbKeyHex(tmpDir);

    const db = openEncryptedDatabase(dbFile, { keyHex });
    db.pragma('journal_mode = WAL');
    db.exec('CREATE TABLE products (id INTEGER PRIMARY KEY, name TEXT, price REAL)');
    db.prepare('INSERT INTO products (name, price) VALUES (?, ?)').run('شاي', 45);
    db.close();

    expect(isPlaintextSqliteFile(dbFile)).toBe(false);
    const rawText = fs.readFileSync(dbFile).toString('utf8');
    expect(rawText).not.toContain('SQLite format 3');
    expect(rawText).not.toContain('products');

    // Opening without key fails
    const noKey = new Database(dbFile, { readonly: true });
    expect(() => noKey.prepare('SELECT * FROM products').all()).toThrow();
    noKey.close();

    // Opening with wrong key fails
    const wrongKey = openEncryptedDatabase(dbFile, { keyHex: 'f'.repeat(64), readonly: true });
    expect(() => wrongKey.prepare('SELECT * FROM products').all()).toThrow();
    wrongKey.close();

    // Opening with the real key succeeds
    const valid = openEncryptedDatabase(dbFile, { keyHex, readonly: true });
    expect(valid.prepare('SELECT name, price FROM products').get()).toEqual({ name: 'شاي', price: 45 });
    valid.close();
  });

  test('migrates plaintext shop.db (including WAL data) and existing app backups, skipping Chromium DBs', () => {
    const dbFile = path.join(tmpDir, 'shop.db');
    const oldBackupRoot = path.join(tmpDir, 'shop.db.backup-before-zero-20261203.db');
    const dailyBackup = path.join(tmpDir, 'backups', 'kashiear-daily-2026-12-06.db');
    const nestedPreResetBackup = path.join(tmpDir, 'backups', 'pre-reset-2026-12-10', 'attempt-2', 'shop-before-reset.db');
    const nestedResetBackup = path.join(tmpDir, 'backups', 'reset-2026-12-10', 'shop.db.pre-schema-repair.bak');
    const preMigBackup = path.join(tmpDir, 'pre-migration-backups', 'shop-before-v1.0.2.db');
    const nestedPreMigBackup = path.join(tmpDir, 'pre-migration-backups', 'v1.0.1', 'older', 'shop-before-v1.0.1.db');
    const chromiumDb = path.join(tmpDir, 'declarative_performance_observer.db');

    for (const file of [dailyBackup, nestedPreResetBackup, nestedResetBackup, preMigBackup, nestedPreMigBackup]) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
    }

    // Plaintext live DB with uncommitted WAL checkpoint
    const plain = new Database(dbFile);
    plain.pragma('journal_mode = WAL');
    plain.pragma('wal_autocheckpoint = 0');
    plain.exec('CREATE TABLE sales (id INTEGER PRIMARY KEY, total REAL)');
    plain.prepare('INSERT INTO sales (total) VALUES (?)').run(120);
    plain.prepare('INSERT INTO sales (total) VALUES (?)').run(80);
    plain.close();

    for (const file of [
      oldBackupRoot,
      dailyBackup,
      nestedPreResetBackup,
      nestedResetBackup,
      preMigBackup,
      nestedPreMigBackup,
      chromiumDb,
    ]) {
      const d = new Database(file);
      try {
        d.exec("CREATE TABLE marker (v TEXT); INSERT INTO marker (v) VALUES ('ok')");
      } finally {
        d.close();
      }
    }

    const keyHex = getDbKeyHex(tmpDir);
    expect(encryptPlaintextFileInPlace(dbFile, keyHex)).toBe(true);
    const convertedBackups = encryptExistingBackupsInDir(tmpDir, keyHex);
    expect(convertedBackups).toBe(6);

    expect(isPlaintextSqliteFile(dbFile)).toBe(false);
    expect(isPlaintextSqliteFile(oldBackupRoot)).toBe(false);
    expect(isPlaintextSqliteFile(dailyBackup)).toBe(false);
    expect(isPlaintextSqliteFile(nestedPreResetBackup)).toBe(false);
    expect(isPlaintextSqliteFile(nestedResetBackup)).toBe(false);
    expect(isPlaintextSqliteFile(preMigBackup)).toBe(false);
    expect(isPlaintextSqliteFile(nestedPreMigBackup)).toBe(false);
    // Chromium's own DB must remain untouched
    expect(isPlaintextSqliteFile(chromiumDb)).toBe(true);

    const reopened = openEncryptedDatabase(dbFile, { keyHex, readonly: true });
    expect(reopened.prepare('SELECT SUM(total) AS sum FROM sales').get().sum).toBe(200);
    reopened.close();
  });

  test('rekeys between local key and portable backup key cleanly', () => {
    const dbFile = path.join(tmpDir, 'backup.db');
    const localKey = getDbKeyHex(tmpDir);
    const portableKey = getPortableBackupKeyHex();

    const db = openEncryptedDatabase(dbFile, { keyHex: localKey });
    db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)');
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('store', 'فوكس');
    db.close();

    rekeyDatabaseFile(dbFile, localKey, portableKey);

    // Old local key no longer opens the portable backup
    const withLocal = openEncryptedDatabase(dbFile, { keyHex: localKey, readonly: true });
    expect(() => withLocal.prepare('SELECT * FROM settings').all()).toThrow();
    withLocal.close();

    // Portable key opens it
    const withPortable = openEncryptedDatabase(dbFile, { keyHex: portableKey, readonly: true });
    expect(withPortable.prepare("SELECT value FROM settings WHERE key = 'store'").get().value).toBe('فوكس');
    withPortable.close();
  });
});

const {
  recordSecurityEvent,
  verifySecurityLogChain,
  flushToDbAudit,
  getLogPaths,
} = require('../../electron/security/securityAudit');

describe('Tamper-evident security audit logging (securityAudit)', () => {
  test('chains HMAC signatures on security-audit.log, detects tampering, and flushes alerts to DB audit', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fox-sec-audit-'));
    try {
      recordSecurityEvent({
        event: 'db_key_generated',
        title: 'تم إنشاء مفتاح التشفير',
        severity: 'info',
        userDataDir: dir,
      });
      recordSecurityEvent({
        event: 'db_debug_blocked',
        title: 'محاولة تشغيل بوضع الفحص',
        severity: 'critical',
        details: { flag: '--inspect' },
        userDataDir: dir,
      });

      const validCheck = verifySecurityLogChain(dir);
      expect(validCheck).toEqual({ valid: true, entries: 2, tamperedAt: null });

      const loggedActions = [];
      const notifications = [];
      const flushRes = flushToDbAudit({
        userDataDir: dir,
        auditService: { logAction: (a) => loggedActions.push(a) },
        notificationsService: { notify: (n) => notifications.push(n) },
      });
      expect(flushRes.flushed).toBe(2);
      expect(flushRes.tampered).toBe(false);
      expect(loggedActions.map((a) => a.actionType)).toEqual(['db_key_generated', 'db_debug_blocked']);
      expect(notifications).toHaveLength(1);
      expect(notifications[0].type).toBe('danger');

      // Tamper with line 1 of security-audit.log and confirm detection
      const { logFile } = getLogPaths(dir);
      const lines = fs.readFileSync(logFile, 'utf8').trim().split('\n');
      const tamperedFirst = JSON.parse(lines[0]);
      tamperedFirst.event = 'harmless_event';
      lines[0] = JSON.stringify(tamperedFirst);
      fs.writeFileSync(logFile, `${lines.join('\n')}\n`);

      const tamperedCheck = verifySecurityLogChain(dir);
      expect(tamperedCheck.valid).toBe(false);
      expect(tamperedCheck.tamperedAt).toBe(1);
      expect(tamperedCheck.reason).toBe('bad_signature');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('connection.js automatic encryption on startup', () => {
  test('auto-encrypts a pre-existing plaintext shop.db and opens it encrypted', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fox-conn-enc-'));
    const dbFile = path.join(dir, 'shop.db');
    const prevDir = process.env.FOX_USER_DATA_DIR;

    try {
      const legacy = new Database(dbFile);
      legacy.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT)');
      legacy.prepare('INSERT INTO users (username) VALUES (?)').run('owner');
      legacy.close();
      expect(isPlaintextSqliteFile(dbFile)).toBe(true);

      let loaded;
      jest.isolateModules(() => {
        process.env.FOX_USER_DATA_DIR = dir;
        loaded = require('../../electron/database/connection');
      });

      expect(loaded.db.prepare('SELECT username FROM users').get().username).toBe('owner');
      loaded.closeDatabase();

      expect(isPlaintextSqliteFile(dbFile)).toBe(false);
      expect(hasDbKey(dir)).toBe(true);
    } finally {
      if (prevDir === undefined) delete process.env.FOX_USER_DATA_DIR;
      else process.env.FOX_USER_DATA_DIR = prevDir;
      _resetCache();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('backupNow creates portable encrypted backups and restoreDatabase rekeys backups to the local key', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fox-real-backup-'));
    const usbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fox-real-usb-'));
    const exportPath = path.join(usbDir, 'manual-export.db');
    const legacyBackupPath = path.join(usbDir, 'legacy-plain.db');
    const prevDir = process.env.FOX_USER_DATA_DIR;

    try {
      jest.resetModules();
      process.env.FOX_USER_DATA_DIR = dir;
      jest.doMock('electron', () => ({
        app: {
          isPackaged: false,
          getPath: jest.fn(() => dir),
          relaunch: jest.fn(),
          exit: jest.fn(),
        },
        dialog: { showSaveDialogSync: jest.fn(), showOpenDialogSync: jest.fn() },
      }));
      const loadedDb = require('../../electron/database/db');
      loadedDb.initDatabase();
      loadedDb.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('store_name', 'متجر مشفر')").run();
      const backupService = require('../../electron/services/backup.service');
      const externalBackup = require('../../electron/services/externalBackup.service');

      // 1. Manual backupNow -> encrypted with portable key (not plaintext, not local key)
      const manualRes = await backupService.backupNow(exportPath);
      expect(manualRes.success).toBe(true);
      expect(isPlaintextSqliteFile(exportPath)).toBe(false);

      const portableDb = openEncryptedDatabase(exportPath, {
        keyHex: getPortableBackupKeyHex(),
        readonly: true,
      });
      expect(portableDb.prepare("SELECT value FROM settings WHERE key = 'store_name'").get().value).toBe('متجر مشفر');
      portableDb.close();

      // 2. Auto daily backup -> encrypted with local PC key + external USB copy uses portable key
      externalBackup.setFolder(usbDir);
      const dailyRes = await backupService.autoBackupDaily();
      expect(dailyRes.success).toBe(true);
      expect(isPlaintextSqliteFile(dailyRes.filePath)).toBe(false);

      const localKey = getDbKeyHex(dir);
      const localDaily = openEncryptedDatabase(dailyRes.filePath, { keyHex: localKey, readonly: true });
      expect(localDaily.prepare("SELECT value FROM settings WHERE key = 'store_name'").get().value).toBe('متجر مشفر');
      localDaily.close();

      expect(dailyRes.external.success).toBe(true);
      const usbCopy = openEncryptedDatabase(dailyRes.external.filePath, {
        keyHex: getPortableBackupKeyHex(),
        readonly: true,
      });
      expect(usbCopy.prepare("SELECT value FROM settings WHERE key = 'store_name'").get().value).toBe('متجر مشفر');
      usbCopy.close();

      // 3. Restoring a portable encrypted backup keeps live shop.db encrypted with local key
      await backupService.restoreDatabase(exportPath);
      const liveAfterPortable = openEncryptedDatabase(path.join(dir, 'shop.db'), { keyHex: localKey, readonly: true });
      expect(liveAfterPortable.prepare("SELECT value FROM settings WHERE key = 'store_name'").get().value).toBe('متجر مشفر');
      liveAfterPortable.close();

      // 4. Restoring a legacy plaintext backup encrypts live shop.db with local key
      const schemaSql = fs.readFileSync(path.join(__dirname, '../../electron/database/schema.sql'), 'utf8');
      const plain = new Database(legacyBackupPath);
      plain.exec(schemaSql);
      plain.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('store_name', 'نسخة قديمة')").run();
      plain.close();
      expect(isPlaintextSqliteFile(legacyBackupPath)).toBe(true);

      jest.resetModules();
      process.env.FOX_USER_DATA_DIR = dir;
      jest.doMock('electron', () => ({
        app: {
          isPackaged: false,
          getPath: jest.fn(() => dir),
          relaunch: jest.fn(),
          exit: jest.fn(),
        },
        dialog: { showSaveDialogSync: jest.fn(), showOpenDialogSync: jest.fn() },
      }));
      const loadedDb2 = require('../../electron/database/db');
      const backupService2 = require('../../electron/services/backup.service');

      await backupService2.restoreDatabase(legacyBackupPath);
      loadedDb2.closeDatabase();
      expect(isPlaintextSqliteFile(path.join(dir, 'shop.db'))).toBe(false);
      const liveAfterPlain = openEncryptedDatabase(path.join(dir, 'shop.db'), { keyHex: localKey, readonly: true });
      expect(liveAfterPlain.prepare("SELECT value FROM settings WHERE key = 'store_name'").get().value).toBe('نسخة قديمة');
      liveAfterPlain.close();
    } finally {
      jest.dontMock('electron');
      jest.resetModules();
      if (prevDir === undefined) delete process.env.FOX_USER_DATA_DIR;
      else process.env.FOX_USER_DATA_DIR = prevDir;
      _resetCache();
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(usbDir, { recursive: true, force: true });
    }
  });
});
