const { dialog, app } = require('electron');
const Database = require('better-sqlite3-multiple-ciphers');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { db, dbPath, closeDatabase } = require('../database/db');
const {
  getDbKeyHex,
  hasDbKey,
  getPortableBackupKeyHex,
  isPlaintextSqliteFile,
  openEncryptedDatabase,
  rekeyDatabaseFile,
} = require('../security/dbKey');
const { recordSecurityEvent } = require('../security/securityAudit');
const { logError } = require('./logger.service');
const legalBackup = require('./legalBackup.service');
const mediaBackup = require('./mediaBackup.service');

function getLocalDbKey() {
  if (!dbPath || dbPath === ':memory:') return null;
  const dir = path.dirname(dbPath);
  return hasDbKey(dir) ? getDbKeyHex(dir) : null;
}

function openBackupDatabase(filePath, { readonly = false } = {}) {
  let fileSize = 0;
  try {
    fileSize = fs.statSync(filePath).size;
  } catch {}

  if (isPlaintextSqliteFile(filePath) || (fileSize > 0 && fileSize < 4096)) {
    const database = new Database(filePath, { readonly, fileMustExist: true });
    try {
      database.prepare('SELECT count(*) AS c FROM sqlite_master').get();
      return { database, keyKind: 'plain', keyHex: null };
    } catch (err) {
      database.close();
      throw err;
    }
  }

  const candidates = [];
  const localKey = getLocalDbKey();
  if (localKey) candidates.push({ keyKind: 'local', keyHex: localKey });
  candidates.push({ keyKind: 'portable', keyHex: getPortableBackupKeyHex() });

  let lastError;
  for (const candidate of candidates) {
    let database;
    try {
      database = openEncryptedDatabase(filePath, {
        keyHex: candidate.keyHex,
        readonly,
        fileMustExist: true,
      });
      database.prepare('SELECT count(*) AS c FROM sqlite_master').get();
      return { database, keyKind: candidate.keyKind, keyHex: candidate.keyHex };
    } catch (err) {
      lastError = err;
      if (database) {
        try { database.close(); } catch {}
      }
    }
  }

  throw lastError || new Error('تعذر فتح ملف النسخة الاحتياطية: الملف تالف أو مشفر بمفتاح غير معروف');
}

function verifyDatabase(filePath, expectedKeyHex) {
  const database = expectedKeyHex !== undefined
    ? openEncryptedDatabase(filePath, { keyHex: expectedKeyHex, readonly: true, fileMustExist: true })
    : openBackupDatabase(filePath, { readonly: true }).database;
  try {
    if (database.pragma('integrity_check', { simple: true }) !== 'ok') {
      throw new Error('ملف قاعدة البيانات تالف ولا يمكن استخدامه');
    }
  } finally {
    database.close();
  }
}

// Tables every database written by this app has; a file without them is not ours.
const REQUIRED_TABLES = ['users', 'settings', 'sales'];

function quoteIdentifier(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

/**
 * Make a restore candidate safe to load. A backup is a whole database, so a
 * crafted one could carry triggers or views that act on every later write.
 * Only triggers/views identical to the ones in the current database survive;
 * migrations recreate any the older backup legitimately lacks.
 */
function sanitizeRestoreCandidate(candidatePath) {
  const { database: live } = openBackupDatabase(dbPath, { readonly: true });
  let liveVersion;
  let knownObjects;
  try {
    liveVersion = live.pragma('user_version', { simple: true }) || 0;
    knownObjects = new Map(live.prepare(
      "SELECT type || ':' || name AS id, sql FROM sqlite_master WHERE type IN ('trigger', 'view')"
    ).all().map((row) => [row.id, row.sql]));
  } finally {
    live.close();
  }

  const { database: candidate, keyKind, keyHex } = openBackupDatabase(candidatePath);
  try {
    const tables = new Set(candidate.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
    if (REQUIRED_TABLES.some((table) => !tables.has(table))) {
      throw new Error('هذا الملف ليس نسخة احتياطية من قاعدة بيانات البرنامج');
    }
    if ((candidate.pragma('user_version', { simple: true }) || 0) > liveVersion) {
      throw new Error('هذه النسخة الاحتياطية من إصدار أحدث من البرنامج. حدّث البرنامج أولاً ثم أعد الاستعادة');
    }

    const objects = candidate.prepare("SELECT type, name, sql FROM sqlite_master WHERE type IN ('trigger', 'view')").all();
    for (const { type, name, sql } of objects) {
      if (knownObjects.get(`${type}:${name}`) !== sql) {
        candidate.exec(`DROP ${type === 'view' ? 'VIEW' : 'TRIGGER'} IF EXISTS ${quoteIdentifier(name)}`);
      }
    }
    return { keyKind, keyHex };
  } finally {
    candidate.close();
  }
}

/** Default manual-backup location: the user's own Documents folder, not a shared drive root. */
function getDefaultBackupPath() {
  return path.join(app.getPath('documents'), `foxcloud-backup-${new Date().toISOString().slice(0, 10)}.db`);
}

function makeTempPath(filePath, label) {
  return path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${label}.${crypto.randomUUID()}.tmp`
  );
}

function replaceFileAtomically(tempPath, filePath) {
  const previousPath = makeTempPath(filePath, 'previous');
  const hadPreviousFile = fs.existsSync(filePath);

  if (hadPreviousFile) fs.renameSync(filePath, previousPath);
  try {
    fs.renameSync(tempPath, filePath);
  } catch (error) {
    if (hadPreviousFile) fs.renameSync(previousPath, filePath);
    throw error;
  }

  if (hadPreviousFile) {
    try {
      fs.unlinkSync(previousPath);
    } catch (error) {
      logError('RemovePreviousBackup', error);
    }
  }
}

function copyAndSync(sourcePath, destPath) {
  fs.copyFileSync(sourcePath, destPath);
  const fd = fs.openSync(destPath, 'r+');
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function removeDatabaseSidecars() {
  for (const suffix of ['-wal', '-shm']) {
    const sidecarPath = `${dbPath}${suffix}`;
    if (fs.existsSync(sidecarPath)) fs.unlinkSync(sidecarPath);
  }
}

const mediaDir = () => path.join(path.dirname(dbPath), 'media');

async function backupToFile(filePath, { portable = false } = {}) {
  const tempPath = makeTempPath(filePath, 'backup');
  try {
    const localKey = getLocalDbKey();
    const useVacuum = Boolean(localKey && typeof db.prepare === 'function');
    if (useVacuum) {
      db.prepare('VACUUM INTO ?').run(tempPath);
    } else {
      await db.backup(tempPath);
    }

    let verifyKey = useVacuum ? localKey : undefined;
    if (portable && useVacuum) {
      const portableKey = getPortableBackupKeyHex();
      rekeyDatabaseFile(tempPath, localKey, portableKey);
      verifyKey = portableKey;
    }

    verifyDatabase(tempPath, verifyKey);
    replaceFileAtomically(tempPath, filePath);
    if (dbPath && dbPath !== ':memory:') {
      recordSecurityEvent({
        event: 'db_backup_created',
        title: `تم إنشاء نسخة احتياطية ${useVacuum ? 'مشفرة' : ''} لقاعدة البيانات`,
        severity: 'info',
        details: { target: path.basename(filePath), portable: Boolean(portable), encrypted: useVacuum },
        userDataDir: path.dirname(dbPath),
        queueForDb: false,
      });
    }
  } catch (error) {
    if (fs.existsSync(tempPath)) {
      try {
        fs.unlinkSync(tempPath);
      } catch (cleanupError) {
        logError('CleanupBackupTemp', cleanupError);
      }
    }
    throw error;
  }
}

/**
 * Perform a manual backup of the database.
 * Returns a consistent object containing both filePath and path.
 */
async function backupNow(destFilePath) {
  try {
    const savePath = destFilePath || dialog.showSaveDialogSync({
      title: 'حفظ نسخة احتياطية',
      defaultPath: getDefaultBackupPath(),
      filters: [{ name: 'Database Backup', extensions: ['db'] }],
    });

    // If the user cancelled the dialog (or destFilePath was falsy), signal cancellation.
    if (!savePath) return { success: false, canceled: true, filePath: null, path: null };

    await backupToFile(savePath, { portable: true });
    // The portable database key also seals the media sidecar, while old plaintext sidecars remain restorable.
    if (fs.existsSync(mediaDir())) {
      const key = Buffer.from(getPortableBackupKeyHex(), 'hex');
      await mediaBackup.createEncryptedMediaBackup(mediaDir(), `${savePath}.media`, key);
    }
    // Case documents and the id of their key go beside the backup (the key itself never does).
    const legal = legalBackup.backupBeside(savePath);
    if (legal.success === false) logError('BackupLegalDocuments', new Error(legal.message));
    return { success: true, filePath: savePath, path: savePath, ...(legal.skipped ? {} : { legal }) };
  } catch (err) {
    logError('BackupNow', err);
    let msg = err.message || 'فشل النسخ الاحتياطي';
    if (msg.includes('database or disk is full')) {
      msg = 'database or disk is full (المساحة على القرص المختار ممتلئة تماماً، يرجى اختيار مسار حفظ على القرص D أو فلاش ميموري)';
    }
    return {
      success: false,
      message: msg,
      filePath: null,
      path: null,
    };
  }
}

/**
 * Restore the database from a selected backup file.
 * Returns { success: true } on success, otherwise throws.
 */
async function restoreFromBackup() {
  try {
    const result = dialog.showOpenDialogSync({
      title: 'اختر ملف النسخة الاحتياطية',
      filters: [{ name: 'Database Backup', extensions: ['db'] }],
      properties: ['openFile'],
    });

    if (!result || result.length === 0) return { success: false, canceled: true };
    return await restoreDatabase(result[0]);
  } catch (err) {
    logError('RestoreBackup', err);
    throw new Error(err.message || 'فشل استعادة النسخ الاحتياطي');
  }
}

async function restoreDatabase(sourceFilePath, { recoveryKey } = {}) {
  let restoreTempPath;
  let emergencyBackupPath;
  let databaseClosed = false;

  try {
    if (!sourceFilePath || !fs.existsSync(sourceFilePath)) {
      throw new Error('ملف النسخة الاحتياطية غير موجود');
    }
    verifyDatabase(sourceFilePath);
    // Stops here, before anything is replaced, when the backup needs a recovery key this PC does not have.
    const legalPlan = await legalBackup.prepareRestore(sourceFilePath, { recoveryKey });

    restoreTempPath = makeTempPath(dbPath, 'restore');
    copyAndSync(sourceFilePath, restoreTempPath);
    verifyDatabase(restoreTempPath);
    const candidateInfo = sanitizeRestoreCandidate(restoreTempPath);

    if (!fs.existsSync(dbPath)) {
      throw new Error('ملف قاعدة البيانات الحالية غير موجود لإنشاء نسخة طوارئ');
    }
    const localKey = getLocalDbKey();
    if (localKey && candidateInfo.keyKind !== 'local') {
      rekeyDatabaseFile(restoreTempPath, candidateInfo.keyHex, localKey);
    }
    emergencyBackupPath = `${dbPath}.before-restore-${Date.now()}-${crypto.randomUUID()}.bak`;
    await backupToFile(emergencyBackupPath);

    closeDatabase();
    databaseClosed = true;
    removeDatabaseSidecars();
    replaceFileAtomically(restoreTempPath, dbPath);
    restoreTempPath = null;
    removeDatabaseSidecars();
    verifyDatabase(dbPath);
    try {
      if (fs.existsSync(`${sourceFilePath}.media`)) {
        const key = Buffer.from(getPortableBackupKeyHex(), 'hex');
        await mediaBackup.restoreMediaBackup(`${sourceFilePath}.media`, mediaDir(), key);
      }
    } catch (mediaError) {
      logError('RestoreMedia', mediaError);
    }
    try {
      legalPlan.adopt?.();
      legalBackup.restoreDocuments(sourceFilePath);
    } catch (docsError) {
      logError('RestoreLegalDocuments', docsError);
    }
    // The restored revoked_tokens table is older than the live one, so logged-out
    // tokens could work again: rotate the secret so everyone signs in afresh.
    require('./session.service').rotateSecret();
    if (dbPath && dbPath !== ':memory:') {
      recordSecurityEvent({
        event: 'db_restore_completed',
        title: 'تمت استعادة قاعدة البيانات وإعادة تشفيرها بمفتاح الجهاز',
        severity: 'warning',
        details: { source: path.basename(sourceFilePath), sourceKeyKind: candidateInfo.keyKind },
        userDataDir: path.dirname(dbPath),
      });
    }

    app.relaunch();
    app.exit(0);
    return { success: true, message: 'تمت استعادة قاعدة البيانات بنجاح' };
  } catch (error) {
    // Before anything was replaced: the screen asks for the key (or shows why the server refused) and tries again.
    if (error.code === 'RECOVERY_KEY_REQUIRED' || error.name === 'LegalCloudError') throw error;
    logError('RestoreDatabase', error);
    if (dbPath && dbPath !== ':memory:') {
      recordSecurityEvent({
        event: 'db_restore_rejected',
        title: 'تم رفض أو فشل استعادة نسخة احتياطية لقاعدة البيانات',
        severity: 'warning',
        details: { source: sourceFilePath ? path.basename(sourceFilePath) : null, error: error.message },
        userDataDir: path.dirname(dbPath),
      });
    }
    if (restoreTempPath && fs.existsSync(restoreTempPath)) {
      try {
        fs.unlinkSync(restoreTempPath);
      } catch (cleanupError) {
        logError('CleanupRestoreTemp', cleanupError);
      }
    }

    if (databaseClosed && emergencyBackupPath && fs.existsSync(emergencyBackupPath)) {
      let recoveryTempPath;
      try {
        recoveryTempPath = makeTempPath(dbPath, 'recovery');
        copyAndSync(emergencyBackupPath, recoveryTempPath);
        verifyDatabase(recoveryTempPath);
        removeDatabaseSidecars();
        replaceFileAtomically(recoveryTempPath, dbPath);
        recoveryTempPath = null;
        removeDatabaseSidecars();
        app.relaunch();
        app.exit(0);
      } catch (recoveryError) {
        logError('RestoreRollback', recoveryError);
      } finally {
        if (recoveryTempPath && fs.existsSync(recoveryTempPath)) {
          try {
            fs.unlinkSync(recoveryTempPath);
          } catch (cleanupError) {
            logError('CleanupRecoveryTemp', cleanupError);
          }
        }
      }
    }
    throw new Error(error.message || 'فشل استعادة النسخ الاحتياطي');
  }
}

async function autoBackupOnClose() {
  const backupsDir = path.join(app.getPath('userData'), 'backups');
  fs.mkdirSync(backupsDir, { recursive: true });
  const backupPath = path.join(
    backupsDir,
    `kashiear-auto-${new Date().toISOString().replace(/[:.]/g, '-')}.db`
  );

  await backupToFile(backupPath);
  legalBackup.backupInto(backupsDir);
  const shutdownBackups = fs.readdirSync(backupsDir)
    .filter((file) => file.startsWith('kashiear-auto-') && file.endsWith('.db'))
    .sort()
    .reverse();
  for (const file of shutdownBackups.slice(5)) {
    try {
      fs.unlinkSync(path.join(backupsDir, file));
    } catch (err) {
      logError('PruneAutoBackup', err);
    }
  }

  return { success: true, filePath: backupPath };
}

async function autoBackupDaily() {
  const backupsDir = path.join(app.getPath('userData'), 'backups');
  fs.mkdirSync(backupsDir, { recursive: true });
  const dateKey = new Date().toISOString().slice(0, 10);
  const backupPath = path.join(backupsDir, `kashiear-daily-${dateKey}.db`);

  const localKey = getLocalDbKey();
  if (fs.existsSync(backupPath) && !(localKey && isPlaintextSqliteFile(backupPath))) {
    try {
      verifyDatabase(backupPath, localKey || undefined);
      return { success: true, skipped: true, filePath: backupPath, external: syncExternalBackup(backupPath) };
    } catch (error) {
      logError('VerifyExistingDailyBackup', error);
    }
  }

  await backupToFile(backupPath);
  legalBackup.backupInto(backupsDir);

  const cutoffDate = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  for (const file of fs.readdirSync(backupsDir)) {
    const match = file.match(/^kashiear-daily-(\d{4}-\d{2}-\d{2})\.db$/);
    if (match && match[1] < cutoffDate) {
      try {
        fs.unlinkSync(path.join(backupsDir, file));
      } catch (err) {
        logError('PruneAutoBackup', err);
      }
    }
  }

  return { success: true, filePath: backupPath, external: syncExternalBackup(backupPath) };
}

// Copies today's backup off this PC and reminds the owner when that has not happened lately.
// Errors stay here: the local backup above already succeeded.
function syncExternalBackup(backupPath) {
  try {
    const externalBackup = require('./externalBackup.service');
    const result = externalBackup.copyToExternal(backupPath);
    externalBackup.remindIfStale();
    return result;
  } catch (error) {
    logError('SyncExternalBackup', error);
    return { success: false, reason: 'error', message: error.message };
  }
}

module.exports = {
  getDefaultBackupPath,
  backupNow,
  restoreFromBackup,
  restoreDatabase,
  autoBackupOnClose,
  autoBackupDaily,
};