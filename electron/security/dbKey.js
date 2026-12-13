// Manages the 256-bit SQLCipher encryption key for shop.db and local database backups.
// The database key lives sealed in <userDataDir>/.db.key (AES-256-GCM wrapped with a machine + app key),
// so copying shop.db (or shop.db + .db.key) to another PC or opening it in SQLite tools fails.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const Database = require('better-sqlite3-multiple-ciphers');
const { recordSecurityEvent } = require('./securityAudit');

const KEY_FILE = '.db.key';
const KEY_PREFIX = 'enc:dbk:v1:';
const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'utf8');
const APP_WRAP_SECRET = 'foxcloud-pos-sqlcipher-wrap-v1:8f3c91a4d7b2e065c41928374650fa1b';
const PORTABLE_BACKUP_SECRET = 'foxcloud-pos-portable-backup-v1:4a9e2b71c80f6d3e52a190487bc613ef';

const keyCache = new Map();
let cachedMachineSalt = null;
let cachedWrappingKey = null;
let cachedPortableKeyHex = null;

function readMachineSalt() {
  if (cachedMachineSalt) return cachedMachineSalt;
  if (process.env.NODE_ENV === 'test') {
    cachedMachineSalt = 'foxcloud-test-machine-salt';
    return cachedMachineSalt;
  }

  let osId = null;
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5000,
      });
      osId = out.match(/MachineGuid\s+REG_SZ\s+(\S+)/)?.[1] || null;
    } else if (fs.existsSync('/etc/machine-id')) {
      osId = fs.readFileSync('/etc/machine-id', 'utf8').trim() || null;
    }
  } catch {
    osId = null;
  }

  cachedMachineSalt = osId
    ? `os:${osId.trim().toUpperCase()}`
    : `host:${os.hostname()}|${os.platform()}|${os.arch()}`;
  return cachedMachineSalt;
}

function getWrappingKey() {
  if (cachedWrappingKey) return cachedWrappingKey;
  const salt = readMachineSalt();
  let digest = crypto.createHmac('sha256', APP_WRAP_SECRET).update(salt).digest();
  for (let i = 0; i < 2000; i += 1) {
    digest = crypto.createHmac('sha256', APP_WRAP_SECRET).update(digest).digest();
  }
  cachedWrappingKey = digest;
  return cachedWrappingKey;
}

function sealKeyHex(keyHex) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getWrappingKey(), iv);
  const body = Buffer.concat([cipher.update(keyHex, 'utf8'), cipher.final()]);
  return `${KEY_PREFIX}${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${body.toString('hex')}`;
}

function unsealKeyHex(sealedText) {
  if (typeof sealedText !== 'string' || !sealedText.startsWith(KEY_PREFIX)) return null;
  const parts = sealedText.slice(KEY_PREFIX.length).split(':');
  if (parts.length !== 3) return null;
  const [ivHex, tagHex, bodyHex] = parts;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', getWrappingKey(), Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const plain = Buffer.concat([decipher.update(Buffer.from(bodyHex, 'hex')), decipher.final()]).toString('utf8');
    return /^[0-9a-f]{64}$/i.test(plain) ? plain.toLowerCase() : null;
  } catch {
    return null;
  }
}

function resolveKeyFile(userDataDir) {
  if (!userDataDir || userDataDir === ':memory:') return null;
  return path.join(path.resolve(userDataDir), KEY_FILE);
}

function hasDbKey(userDataDir) {
  const file = resolveKeyFile(userDataDir);
  return Boolean(file && fs.existsSync(file));
}

function isPackagedApp() {
  try {
    return Boolean(require('electron').app?.isPackaged);
  } catch {
    return false;
  }
}

function getDbKeyHex(userDataDir) {
  const override = !isPackagedApp() ? String(process.env.FOX_DB_KEY || '').trim() : '';
  if (override) {
    return /^[0-9a-f]{64}$/i.test(override)
      ? override.toLowerCase()
      : crypto.createHash('sha256').update(override).digest('hex');
  }

  if (!userDataDir || userDataDir === ':memory:') return null;
  const normalizedDir = path.resolve(userDataDir);
  if (keyCache.has(normalizedDir)) return keyCache.get(normalizedDir);

  const keyFile = resolveKeyFile(normalizedDir);
  if (fs.existsSync(keyFile)) {
    const raw = fs.readFileSync(keyFile, 'utf8').trim();
    const unsealed = unsealKeyHex(raw);
    if (!unsealed) {
      recordSecurityEvent({
        event: 'db_key_unreadable',
        title: 'تعذر فك مفتاح تشفير قاعدة البيانات (.db.key)',
        severity: 'critical',
        userDataDir: normalizedDir,
      });
      throw new Error('تعذر فك مفتاح تشفير قاعدة البيانات (.db.key). تأكد من تشغيل البرنامج على نفس الجهاز.');
    }
    keyCache.set(normalizedDir, unsealed);
    return unsealed;
  }

  const freshKeyHex = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(normalizedDir, { recursive: true });
  const tempKeyFile = `${keyFile}.${process.pid}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tempKeyFile, sealKeyHex(freshKeyHex), { mode: 0o600 });
  fs.renameSync(tempKeyFile, keyFile);
  keyCache.set(normalizedDir, freshKeyHex);
  recordSecurityEvent({
    event: 'db_key_generated',
    title: 'تم إنشاء مفتاح تشفير قاعدة البيانات (SQLCipher AES-256)',
    severity: 'info',
    userDataDir: normalizedDir,
  });
  return freshKeyHex;
}

function getPortableBackupKeyHex() {
  if (cachedPortableKeyHex) return cachedPortableKeyHex;
  let digest = crypto.createHash('sha256').update(PORTABLE_BACKUP_SECRET).digest();
  for (let i = 0; i < 1000; i += 1) {
    digest = crypto.createHmac('sha256', PORTABLE_BACKUP_SECRET).update(digest).digest();
  }
  cachedPortableKeyHex = digest.toString('hex');
  return cachedPortableKeyHex;
}

function isPlaintextSqliteFile(filePath) {
  if (!filePath || filePath === ':memory:' || !fs.existsSync(filePath)) return false;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size < SQLITE_HEADER.length) return false;
    const fd = fs.openSync(filePath, 'r');
    try {
      const buf = Buffer.alloc(SQLITE_HEADER.length);
      const bytesRead = fs.readSync(fd, buf, 0, SQLITE_HEADER.length, 0);
      return bytesRead === SQLITE_HEADER.length && buf.equals(SQLITE_HEADER);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

function validateKeyHex(keyHex) {
  if (typeof keyHex !== 'string' || !/^[0-9a-f]{64}$/i.test(keyHex)) {
    throw new Error('مفتاح تشفير قاعدة البيانات غير صالح');
  }
  return keyHex.toLowerCase();
}

function applyCipherKey(database, keyHex, { rekey = false } = {}) {
  if (!database || !database.name || database.name === ':memory:' || !keyHex) return database;
  const cleanHex = validateKeyHex(keyHex);
  database.pragma("cipher='sqlcipher'");
  database.pragma(`${rekey ? 'rekey' : 'key'}="x'${cleanHex}'"`);
  return database;
}

function openEncryptedDatabase(filePath, { keyHex, readonly = false, fileMustExist = false, timeout = 30000 } = {}) {
  const database = new Database(filePath, { readonly, fileMustExist, timeout });
  try {
    if (keyHex && filePath !== ':memory:') {
      applyCipherKey(database, keyHex);
    }
    return database;
  } catch (err) {
    try { database.close(); } catch {}
    throw err;
  }
}

function removeWalSidecars(filePath) {
  for (const suffix of ['-wal', '-shm']) {
    const sidecar = `${filePath}${suffix}`;
    if (fs.existsSync(sidecar)) {
      try { fs.unlinkSync(sidecar); } catch {}
    }
  }
}

function encryptPlaintextFileInPlace(filePath, keyHex) {
  if (!isPlaintextSqliteFile(filePath)) return false;
  const cleanHex = validateKeyHex(keyHex);

  const database = new Database(filePath, { timeout: 30000 });
  try {
    try { database.pragma('wal_checkpoint(TRUNCATE)'); } catch {}
    try { database.pragma('journal_mode = DELETE'); } catch {}
    applyCipherKey(database, cleanHex, { rekey: true });
    database.prepare('SELECT count(*) AS c FROM sqlite_master').get();
  } finally {
    database.close();
  }
  removeWalSidecars(filePath);
  recordSecurityEvent({
    event: 'db_plaintext_migrated',
    title: 'تم تشفير ملف قاعدة البيانات غير المشفر تلقائيًا (SQLCipher)',
    severity: 'info',
    details: { file: path.basename(filePath) },
    userDataDir: path.dirname(filePath),
  });
  return true;
}

function rekeyDatabaseFile(filePath, fromKeyHex, toKeyHex) {
  const toClean = validateKeyHex(toKeyHex);
  if (!fromKeyHex && isPlaintextSqliteFile(filePath)) {
    return encryptPlaintextFileInPlace(filePath, toClean);
  }
  const database = openEncryptedDatabase(filePath, { keyHex: fromKeyHex, fileMustExist: true });
  try {
    try { database.pragma('wal_checkpoint(TRUNCATE)'); } catch {}
    try { database.pragma('journal_mode = DELETE'); } catch {}
    applyCipherKey(database, toClean, { rekey: true });
    database.prepare('SELECT count(*) AS c FROM sqlite_master').get();
  } finally {
    database.close();
  }
  removeWalSidecars(filePath);
  recordSecurityEvent({
    event: 'db_plaintext_migrated',
    title: 'تم تشفير ملف قاعدة البيانات غير المشفر تلقائيًا (SQLCipher)',
    severity: 'info',
    details: { file: path.basename(filePath) },
    userDataDir: path.dirname(filePath),
  });
  return true;
}

function collectPlaintextAppFiles(userDataDir) {
  if (!userDataDir || userDataDir === ':memory:' || !fs.existsSync(userDataDir)) return [];
  const targets = [];

  try {
    for (const entry of fs.readdirSync(userDataDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      // Only app shop.* database/backup files (never Chromium internal *.db like declarative_performance_observer.db).
      if (/^shop\..*\.(db|bak)$/i.test(entry.name) && entry.name.toLowerCase() !== 'shop.db') {
        targets.push(path.join(userDataDir, entry.name));
      }
    }
  } catch {}

  for (const folderName of ['backups', 'pre-migration-backups']) {
    const dir = path.join(userDataDir, folderName);
    let stat;
    try {
      stat = fs.lstatSync(dir);
    } catch (err) {
      if (err.code !== 'ENOENT') {
        console.warn(`تعذر فحص مجلد نسخ قاعدة البيانات ${dir}:`, err.message);
      }
      continue;
    }
    if (!stat.isDirectory()) continue;

    const pendingDirectories = [dir];
    while (pendingDirectories.length) {
      const currentDir = pendingDirectories.pop();
      let entries;
      try {
        entries = fs.readdirSync(currentDir, { withFileTypes: true });
      } catch (err) {
        console.warn(`تعذر فحص مجلد نسخ قاعدة البيانات ${currentDir}:`, err.message);
        continue;
      }
      for (const entry of entries) {
        const entryPath = path.join(currentDir, entry.name);
        if (entry.isDirectory()) {
          pendingDirectories.push(entryPath);
        } else if (entry.isFile() && /\.(db|bak)$/i.test(entry.name)) {
          targets.push(entryPath);
        }
      }
    }
  }

  return targets.filter((filePath) => isPlaintextSqliteFile(filePath));
}

function encryptExistingBackupsInDir(userDataDir, keyHex) {
  if (!keyHex) return 0;
  let converted = 0;
  for (const filePath of collectPlaintextAppFiles(userDataDir)) {
    try {
      if (encryptPlaintextFileInPlace(filePath, keyHex)) converted += 1;
    } catch (err) {
      console.warn(`تعذر تشفير ملف النسخة الاحتياطية ${filePath}:`, err.message);
    }
  }
  if (converted > 0) {
    recordSecurityEvent({
      event: 'db_backups_encrypted',
      title: `تم تشفير ${converted} ملف نسخ احتياطي على القرص`,
      severity: 'info',
      details: { count: converted },
      userDataDir,
    });
  }
  return converted;
}

function _resetCache() {
  keyCache.clear();
  cachedMachineSalt = null;
  cachedWrappingKey = null;
  cachedPortableKeyHex = null;
}

module.exports = {
  KEY_FILE,
  getDbKeyHex,
  hasDbKey,
  getPortableBackupKeyHex,
  isPlaintextSqliteFile,
  applyCipherKey,
  openEncryptedDatabase,
  encryptPlaintextFileInPlace,
  rekeyDatabaseFile,
  encryptExistingBackupsInDir,
  _resetCache,
};
