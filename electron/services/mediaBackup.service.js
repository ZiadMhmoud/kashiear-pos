const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {
  encryptBuffer,
  decryptBuffer,
  encryptFile,
  decryptFile,
} = require('../security/fileEncryption');

const MARKER_NAME = '.fox-media-backup';
const MANIFEST_NAME = '.manifest.enc';
const MARKER_CONTENT = 'FOX-MEDIA-BACKUP-v1';
const MAX_MANIFEST_SIZE = 32 * 1024 * 1024;
const MAX_MEDIA_FILES = 200000;

function ensureDirectory(directory) {
  try {
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new Error(`مسار مجلد الوسائط غير صالح: ${directory}`);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  }
  if (process.platform !== 'win32') fs.chmodSync(directory, 0o700);
  if (process.env.NODE_ENV !== 'test') {
    if (!require('../security/dataLock').lockPathToOwner(directory, true)) {
      throw new Error('تعذر تأمين مجلد الوسائط المستعادة بصلاحيات المستخدم الحالي');
    }
  }
}

function collectFiles(root) {
  const rootStat = fs.lstatSync(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error('مجلد الوسائط غير صالح');
  }
  const files = [];
  const pending = [root];
  while (pending.length) {
    const current = pending.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const filePath = path.join(current, entry.name);
      if (entry.isSymbolicLink()) throw new Error('مجلد الوسائط يحتوي على رابط رمزي غير مسموح');
      if (entry.isDirectory()) {
        pending.push(filePath);
      } else if (entry.isFile()) {
        files.push({
          path: filePath,
          relativePath: path.relative(root, filePath).split(path.sep).join('/'),
        });
        if (files.length > MAX_MEDIA_FILES) {
          throw new Error('عدد ملفات الوسائط يتجاوز الحد المسموح للنسخة الاحتياطية');
        }
      }
    }
  }
  return files;
}

function removeIfExists(filePath) {
  if (fs.existsSync(filePath)) fs.rmSync(filePath, { recursive: true, force: true });
}

function publishDirectory(stage, destination) {
  const previous = `${destination}.previous-${crypto.randomUUID()}`;
  const hadPrevious = fs.existsSync(destination);
  if (hadPrevious) fs.renameSync(destination, previous);
  try {
    fs.renameSync(stage, destination);
  } catch (error) {
    if (hadPrevious) fs.renameSync(previous, destination);
    throw error;
  }
  if (hadPrevious) {
    try {
      removeIfExists(previous);
    } catch (error) {
      const failed = `${destination}.failed-${crypto.randomUUID()}`;
      fs.renameSync(destination, failed);
      fs.renameSync(previous, destination);
      removeIfExists(failed);
      throw error;
    }
  }
}

async function createEncryptedMediaBackup(sourceDirectory, destinationDirectory, key) {
  if (!fs.existsSync(sourceDirectory)) return false;
  const files = collectFiles(sourceDirectory);
  const stage = `${destinationDirectory}.tmp-${crypto.randomUUID()}`;
  fs.mkdirSync(stage, { recursive: false, mode: 0o700 });
  try {
    const manifest = [];
    for (const file of files) {
      const encryptedName = `${crypto.randomUUID()}.enc`;
      await encryptFile(file.path, path.join(stage, encryptedName), key);
      manifest.push({ path: file.relativePath, encryptedName });
    }
    fs.writeFileSync(path.join(stage, MARKER_NAME), MARKER_CONTENT, { flag: 'wx', mode: 0o600 });
    const manifestBytes = Buffer.from(JSON.stringify(manifest), 'utf8');
    if (manifestBytes.length > MAX_MANIFEST_SIZE) {
      throw new Error('قائمة ملفات الوسائط أكبر من الحد المسموح للنسخة الاحتياطية');
    }
    fs.writeFileSync(path.join(stage, MANIFEST_NAME), encryptBuffer(manifestBytes, key), {
      flag: 'wx',
      mode: 0o600,
    });
    publishDirectory(stage, destinationDirectory);
    return true;
  } catch (error) {
    removeIfExists(stage);
    throw error;
  }
}

function safeRelativePath(root, relativePath) {
  if (typeof relativePath !== 'string' || !relativePath || relativePath.includes('\0')
    || path.isAbsolute(relativePath) || /^[a-zA-Z]:/.test(relativePath)) {
    throw new Error('مسار ملف الوسائط في النسخة غير صالح');
  }
  const parts = relativePath.replace(/\\/g, '/').split('/');
  if (parts.some((part) => {
    const deviceName = part.split('.')[0];
    return !part || part === '.' || part === '..'
      || /[<>:"|?*]/.test(part)
      || /[. ]$/.test(part)
      || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(deviceName);
  })) {
    throw new Error('مسار ملف الوسائط في النسخة غير صالح');
  }
  const resolved = path.resolve(root, ...parts);
  const relative = path.relative(root, resolved);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('مسار ملف الوسائط في النسخة غير صالح');
  }
  return resolved;
}

function mergeTree(source, destination) {
  ensureDirectory(destination);
  const pending = [{ source, destination }];
  while (pending.length) {
    const current = pending.pop();
    for (const entry of fs.readdirSync(current.source, { withFileTypes: true })) {
      const sourcePath = path.join(current.source, entry.name);
      const destinationPath = path.join(current.destination, entry.name);
      if (entry.isSymbolicLink()) throw new Error('مجلد الوسائط يحتوي على رابط رمزي غير مسموح');
      if (entry.isDirectory()) {
        if (fs.existsSync(destinationPath)) {
          const targetStat = fs.lstatSync(destinationPath);
          if (!targetStat.isDirectory() || targetStat.isSymbolicLink()) {
            throw new Error(`مسار وسائط الاستعادة غير صالح: ${destinationPath}`);
          }
        } else {
          fs.mkdirSync(destinationPath, { mode: 0o700 });
        }
        pending.push({ source: sourcePath, destination: destinationPath });
      } else if (entry.isFile() && !fs.existsSync(destinationPath)) {
        fs.copyFileSync(sourcePath, destinationPath, fs.constants.COPYFILE_EXCL);
        if (process.platform !== 'win32') fs.chmodSync(destinationPath, 0o600);
      } else if (entry.isFile()) {
        const targetStat = fs.lstatSync(destinationPath);
        if (!targetStat.isFile() || targetStat.isSymbolicLink()) {
          throw new Error(`مسار وسائط الاستعادة غير صالح: ${destinationPath}`);
        }
      }
    }
  }
}

async function restoreEncryptedMediaBackup(backupDirectory, destinationDirectory, key) {
  const markerPath = path.join(backupDirectory, MARKER_NAME);
  const manifestPath = path.join(backupDirectory, MANIFEST_NAME);
  const markerStat = fs.lstatSync(markerPath);
  const manifestStat = fs.lstatSync(manifestPath);
  if (!markerStat.isFile() || markerStat.isSymbolicLink()
    || markerStat.size !== Buffer.byteLength(MARKER_CONTENT)
    || !manifestStat.isFile() || manifestStat.isSymbolicLink()
    || manifestStat.size > MAX_MANIFEST_SIZE + 32
    || fs.readFileSync(markerPath, 'utf8') !== MARKER_CONTENT) {
    throw new Error('نسخة الوسائط المشفرة غير مكتملة أو غير صالحة');
  }

  const manifest = JSON.parse(decryptBuffer(fs.readFileSync(manifestPath), key).toString('utf8'));
  if (!Array.isArray(manifest) || manifest.length > MAX_MEDIA_FILES) {
    throw new Error('قائمة ملفات الوسائط في النسخة غير صالحة');
  }

  const stage = path.join(
    path.dirname(destinationDirectory),
    `.media-restore-${crypto.randomUUID()}`
  );
  fs.mkdirSync(stage, { recursive: false, mode: 0o700 });
  if (process.platform !== 'win32') fs.chmodSync(stage, 0o700);
  if (process.env.NODE_ENV !== 'test') {
    if (!require('../security/dataLock').lockPathToOwner(stage, true)) {
      removeIfExists(stage);
      throw new Error('تعذر تأمين ملفات الاستعادة المؤقتة بصلاحيات المستخدم الحالي');
    }
  }
  try {
    const targets = new Set();
    for (const item of manifest) {
      if (!item || typeof item.encryptedName !== 'string'
        || !/^[0-9a-f-]{36}\.enc$/.test(item.encryptedName)) {
        throw new Error('ملف مشفر غير صالح في نسخة الوسائط');
      }
      const target = safeRelativePath(stage, item.path);
      if (targets.has(target)) throw new Error('نسخة الوسائط تحتوي على مسارات مكررة');
      targets.add(target);
      const encryptedPath = path.join(backupDirectory, item.encryptedName);
      const encryptedStat = fs.lstatSync(encryptedPath);
      if (!encryptedStat.isFile() || encryptedStat.isSymbolicLink()) {
        throw new Error('ملف مشفر غير صالح في نسخة الوسائط');
      }
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      await decryptFile(encryptedPath, target, key);
    }
    mergeTree(stage, destinationDirectory);
  } finally {
    removeIfExists(stage);
  }
}

async function restoreMediaBackup(backupDirectory, destinationDirectory, key) {
  if (!fs.existsSync(backupDirectory)) return false;
  const stat = fs.lstatSync(backupDirectory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error('مجلد نسخة الوسائط غير صالح');
  }
  const hasMarker = fs.existsSync(path.join(backupDirectory, MARKER_NAME));
  const hasManifest = fs.existsSync(path.join(backupDirectory, MANIFEST_NAME));
  if (hasMarker || hasManifest) {
    await restoreEncryptedMediaBackup(backupDirectory, destinationDirectory, key);
  } else {
    mergeTree(backupDirectory, destinationDirectory);
  }
  return true;
}

module.exports = {
  createEncryptedMediaBackup,
  restoreMediaBackup,
};
