const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const OPEN_FILES_DIR = 'open-files';
const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

function safeRemove(directory) {
  try {
    fs.rmSync(directory, { recursive: true, force: true });
  } catch (error) {
    console.warn(`تعذر حذف نسخة الملف المؤقت ${directory}:`, error.message);
  }
}

function cleanupStaleDirectories(root, now = Date.now()) {
  if (!fs.existsSync(root)) return;
  const rootStat = fs.lstatSync(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error('مجلد الملفات المؤقتة غير صالح');
  }
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.name.startsWith('fox-open-') || !entry.isDirectory()) continue;
    const directory = path.join(root, entry.name);
    let stat;
    try {
      stat = fs.lstatSync(directory);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    if (stat.isSymbolicLink()) continue;
    if (now - stat.mtimeMs > STALE_AFTER_MS) safeRemove(directory);
  }
}

function createPrivateCopy(app, contents, extension, lifetimeMs) {
  if (!app?.getPath || !/^\.[a-z0-9]{1,10}$/i.test(extension)
    || !Number.isFinite(lifetimeMs) || lifetimeMs <= 0) {
    throw new Error('تعذر إنشاء نسخة مؤقتة آمنة للملف');
  }
  const userData = app.getPath('userData');
  const root = path.join(userData, OPEN_FILES_DIR);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const rootStat = fs.lstatSync(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error('مجلد الملفات المؤقتة غير صالح');
  }
  if (process.platform !== 'win32') fs.chmodSync(root, 0o700);
  cleanupStaleDirectories(root);

  if (process.env.NODE_ENV !== 'test') {
    if (!require('./dataLock').lockPathToOwner(root, true)) {
      throw new Error('تعذر تأمين مجلد الملفات المؤقتة بصلاحيات المستخدم الحالي');
    }
  }

  const directory = fs.mkdtempSync(path.join(root, 'fox-open-'));
  if (process.platform !== 'win32') fs.chmodSync(directory, 0o700);
  if (process.env.NODE_ENV !== 'test') {
    if (!require('./dataLock').lockPathToOwner(directory, true)) {
      safeRemove(directory);
      throw new Error('تعذر تأمين مجلد فتح الملف بصلاحيات المستخدم الحالي');
    }
  }

  const filePath = path.join(directory, `${crypto.randomUUID()}${extension}`);
  try {
    fs.writeFileSync(filePath, contents, { flag: 'wx', mode: 0o600 });
    if (process.env.NODE_ENV !== 'test') {
      if (!require('./dataLock').lockPathToOwner(filePath, false)) {
        throw new Error('تعذر تأمين نسخة الملف المؤقت بصلاحيات المستخدم الحالي');
      }
    }
  } catch (error) {
    safeRemove(directory);
    throw error;
  }

  let cleaned = false;
  let timer;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearTimeout(timer);
    process.removeListener('exit', cleanup);
    safeRemove(directory);
  };
  timer = setTimeout(cleanup, lifetimeMs);
  timer.unref?.();
  process.once('exit', cleanup);
  return { filePath, cleanup };
}

module.exports = {
  OPEN_FILES_DIR,
  createPrivateCopy,
  cleanupStaleDirectories,
};
