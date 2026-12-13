const Database = require('better-sqlite3-multiple-ciphers');
const path = require('node:path');
const fs = require('node:fs');
const {
  getDbKeyHex,
  hasDbKey,
  isPlaintextSqliteFile,
  applyCipherKey,
  encryptPlaintextFileInPlace,
  encryptExistingBackupsInDir,
} = require('../security/dbKey');
const { recordSecurityEvent } = require('../security/securityAudit');

let app;
try {
  app = require('electron').app;
} catch {
  app = null;
}

const isDev = !app?.isPackaged;
const defaultAppData = process.env.APPDATA || (process.platform === 'darwin' ? path.join(process.env.HOME || '', 'Library', 'Application Support') : __dirname);
// The project's own data/ folder in development, wherever the project lives.
const devDataDir = path.join(__dirname, '..', '..', 'data');
const fallbackDataDir = (isDev && fs.existsSync(devDataDir))
  ? devDataDir
  : path.join(defaultAppData, 'kashiear');

// Tests: every test file gets its own empty folder (jest isolates modules per file, so each load runs this),
// so no file inherits another file's data. Folders of earlier runs are swept here; one still held
// open (Windows) or younger than 10 minutes is left alone.
function makeTestDataDir() {
  const root = process.env.TEMP || require('node:os').tmpdir();
  try {
    for (const name of fs.readdirSync(root)) {
      if (!/^kashiear-[A-Za-z0-9]{6}$/.test(name)) continue;
      const old = path.join(root, name);
      try {
        if (Date.now() - fs.statSync(old).mtimeMs > 10 * 60 * 1000) fs.rmSync(old, { recursive: true, force: true });
      } catch {}
    }
  } catch {}
  return fs.mkdtempSync(path.join(root, 'kashiear-'));
}

const userDataDir = app?.getPath
  ? app.getPath('userData')
  : (process.env.FOX_USER_DATA_DIR || process.env.FOX_E2E_USER_DATA_DIR || (process.env.NODE_ENV === 'test' ? makeTestDataDir() : fallbackDataDir));
if (userDataDir !== ':memory:' && !fs.existsSync(userDataDir)) {
  try { fs.mkdirSync(userDataDir, { recursive: true }); } catch {}
}
// Only the account running the app may read the database folder (skipped for tests, which use a shared temp folder).
const dataLock = process.env.NODE_ENV !== 'test' ? require('../security/dataLock') : null;
if (dataLock) dataLock.lockToOwner(userDataDir);
const dbPath = userDataDir === ':memory:' ? ':memory:' : path.join(userDataDir, 'shop.db');
// Highest file in migrations/versions, or the 49 baseline when there are none.
const DATABASE_SCHEMA_VERSION = require('./migrations/versioned').latestSchemaVersion();
const SALES_SCHEMA_VERSION = 6;

const DATABASE_LOCK_TIMEOUT_MS = 30000;

let dbKeyHex = null;
if (dbPath !== ':memory:') {
  const allowEnvKey = !app?.isPackaged && Boolean(process.env.FOX_DB_KEY);
  if (fs.existsSync(dbPath) && !isPlaintextSqliteFile(dbPath) && !hasDbKey(userDataDir) && !allowEnvKey) {
    recordSecurityEvent({
      event: 'db_key_missing',
      title: 'ملف مفتاح التشفير (.db.key) مفقود أثناء وجود قاعدة بيانات مشفرة',
      severity: 'critical',
      userDataDir,
    });
    throw new Error('قاعدة البيانات مشفرة لكن ملف مفتاح التشفير (.db.key) غير موجود في مجلد البيانات.');
  }
  dbKeyHex = getDbKeyHex(userDataDir);
  if (isPlaintextSqliteFile(dbPath)) {
    encryptPlaintextFileInPlace(dbPath, dbKeyHex);
  }
  if (process.env.NODE_ENV !== 'test') {
    encryptExistingBackupsInDir(userDataDir, dbKeyHex);
    if (dataLock && !dataLock.lockSensitiveFiles(userDataDir)) {
      console.warn('تعذر تأمين كل ملفات ومجلدات البيانات الحساسة بصلاحيات المستخدم الحالي.');
    }
  }
}

const db = new Database(dbPath, {
  timeout: DATABASE_LOCK_TIMEOUT_MS,
});

function configureDatabaseConnection(database = db, keyHex = dbKeyHex) {
  if (!database || typeof database.pragma !== 'function') {
    return database;
  }

  if (keyHex && database.name && database.name !== ':memory:') {
    applyCipherKey(database, keyHex);
    try {
      database.prepare('SELECT count(*) AS c FROM sqlite_master').get();
      recordSecurityEvent({
        event: 'db_opened_encrypted',
        title: 'تم فتح قاعدة البيانات المشفرة بنجاح',
        severity: 'info',
        userDataDir: path.dirname(database.name),
        queueForDb: false,
      });
    } catch (err) {
      recordSecurityEvent({
        event: 'db_decryption_failed',
        title: 'فشل فك تشفير قاعدة البيانات (مفتاح غير مطابق أو تلف في الملف)',
        severity: 'critical',
        details: { error: err.message },
        userDataDir: path.dirname(database.name),
      });
      throw new Error(`تعذر فتح قاعدة البيانات المشفرة: ${err.message}`);
    }
  }

  try {
    database.pragma('foreign_keys = ON');
  } catch (e) {
    console.warn('تعذر ضبط foreign_keys = ON:', e.message);
  }

  try {
    database.pragma('journal_mode = WAL');
  } catch (e) {
    console.warn('تعذر ضبط journal_mode = WAL:', e.message);
  }

  try {
    database.pragma(`busy_timeout = ${DATABASE_LOCK_TIMEOUT_MS}`);
  } catch (e) {
    console.warn('تعذر ضبط busy_timeout:', e.message);
  }

  try {
    database.pragma('synchronous = NORMAL');
    database.pragma('cache_size = -64000');
    database.pragma('temp_store = MEMORY');
  } catch (e) {
    console.warn('تعذر ضبط إعدادات الأداء لقاعدة البيانات:', e.message);
  }

  return database;
}

function checkpointWalIfNeeded(database = db) {
  if (!database || typeof database.pragma !== 'function') return;

  try {
    database.pragma('wal_checkpoint(PASSIVE)');
  } catch {
    // Do not fail shutdown or backup because WAL checkpoint is advisory only.
  }
}

function closeDatabase() {
  if (!db || !db.open) return;

  try {
    checkpointWalIfNeeded(db);
  } catch {}

  try {
    db.close();
  } catch (err) {
    console.warn('تعذر إغلاق اتصال قاعدة البيانات بشكل نظيف:', err.message);
  }
}

configureDatabaseConnection(db);

module.exports = {
  db,
  dbPath,
  DATABASE_SCHEMA_VERSION,
  SALES_SCHEMA_VERSION,
  configureDatabaseConnection,
  checkpointWalIfNeeded,
  closeDatabase,
};
