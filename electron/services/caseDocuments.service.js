const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { app, shell } = require('electron');
const { getLegalKey } = require('../security/legalKey');
const casesRepository = require('../repositories/cases.repository');
const caseAccess = require('./caseAccess.service');
const { createPrivateCopy } = require('../security/privateTempFiles');
const { readValidatedFile, validateFileBuffer } = require('../security/uploadValidation');

const OPEN_COPY_LIFETIME_MS = 2 * 60 * 1000;
const MAX_FILE_SIZE = 25 * 1024 * 1024;
const ALLOWED_EXTENSIONS = new Set([
  '.csv', '.doc', '.docx', '.jpeg', '.jpg', '.pdf', '.png', '.rtf', '.txt', '.xls', '.xlsx',
]);

// Archived files are sealed with AES-256-GCM: MAGIC | iv(12) | tag(16) | ciphertext.
// The key is the legal key (security/legalKey.js), the same one that seals the sensitive database columns.
// shortcut: a file is read whole into memory (25 MB cap), upgrade to streams if the cap is raised.
const MAGIC = Buffer.from('FXE1');
let migrated = false;

function getStorageDirectory() {
  if (!app?.getPath) throw new Error('مساحة تخزين مستندات القضايا غير متاحة');
  return path.resolve(app.getPath('userData'), 'case-documents');
}

function seal(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getLegalKey(), iv);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), body]);
}

/** The file's real bytes. A file written before encryption existed (no magic) is returned as it is. */
function readPlain(filePath) {
  const raw = fs.readFileSync(filePath);
  if (!raw.subarray(0, 4).equals(MAGIC)) return raw;
  if (raw.length < 32) throw new Error('تعذر فك تشفير المستند: الملف تالف أو تم العبث به');
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', getLegalKey(), raw.subarray(4, 16));
    decipher.setAuthTag(raw.subarray(16, 32));
    return Buffer.concat([decipher.update(raw.subarray(32)), decipher.final()]);
  } catch {
    throw new Error('تعذر فك تشفير المستند: الملف تالف أو تم العبث به');
  }
}

function readStoredPlain(filePath) {
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size > MAX_FILE_SIZE + 32) {
    throw new Error('يجب ألا يتجاوز حجم الملف 25 ميجابايت');
  }
  const plain = readPlain(filePath);
  if (plain.length > MAX_FILE_SIZE) {
    throw new Error('يجب ألا يتجاوز حجم الملف 25 ميجابايت');
  }
  return plain;
}

/** Seals, once per run, any archived file saved in plain form before encryption was added. */
function migratePlaintextFiles() {
  if (migrated) return;
  const root = getStorageDirectory();
  if (!fs.existsSync(root)) {
    migrated = true;
    return;
  }
  const rootStat = fs.lstatSync(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error('مجلد مستندات القضايا غير صالح');
  }
  for (const dir of fs.readdirSync(root, { withFileTypes: true })) {
    const directory = path.join(root, dir.name);
    if (dir.isSymbolicLink()) throw new Error('مجلد مستندات القضايا يحتوي على رابط رمزي غير مسموح');
    if (!dir.isDirectory()) continue;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error('مجلد مستندات القضية يحتوي على رابط رمزي غير مسموح');
      if (!entry.isFile()) continue;
      if (fs.statSync(file).size > MAX_FILE_SIZE + 32) {
        throw new Error('مستند مؤرشف يتجاوز حد الحجم البالغ 25 ميجابايت');
      }
      const raw = fs.readFileSync(file);
      if (raw.subarray(0, 4).equals(MAGIC)) continue;
      if (raw.length > MAX_FILE_SIZE) {
        throw new Error('مستند مؤرشف يتجاوز حد الحجم البالغ 25 ميجابايت');
      }
      const tmp = `${file}.${crypto.randomUUID()}.tmp`;
      const previous = `${file}.${crypto.randomUUID()}.plain`;
      fs.writeFileSync(tmp, seal(raw), { flag: 'wx', mode: 0o600 });
      fs.renameSync(file, previous);
      try {
        fs.renameSync(tmp, file);
      } catch (error) {
        fs.renameSync(previous, file);
        fs.rmSync(tmp, { force: true });
        throw error;
      }
      fs.unlinkSync(previous);
    }
  }
  migrated = true;
}

function ensureStoredPath(filePath) {
  const root = getStorageDirectory();
  const absolutePath = path.resolve(filePath);
  const relativePath = path.relative(root, absolutePath);
  if (!relativePath || relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
    throw new Error('مسار المستند المؤرشف غير صالح');
  }
  const realPath = fs.realpathSync(absolutePath);
  const realRelativePath = path.relative(fs.realpathSync(root), realPath);
  if (!realRelativePath || realRelativePath.startsWith('..') || path.isAbsolute(realRelativePath)) {
    throw new Error('مسار المستند المؤرشف غير صالح');
  }
  return realPath;
}

function resolveDocumentPath(filePath) {
  const absolutePath = path.resolve(filePath);
  const root = getStorageDirectory();
  const relativePath = path.relative(root, absolutePath);
  if (!relativePath || relativePath.startsWith('..') || path.isAbsolute(relativePath)) return absolutePath;
  return ensureStoredPath(absolutePath);
}

function isManagedPath(filePath) {
  const absolutePath = path.resolve(filePath);
  const relativePath = path.relative(getStorageDirectory(), absolutePath);
  return Boolean(relativePath) && !relativePath.startsWith('..') && !path.isAbsolute(relativePath);
}

function copyIntoArchive(sourcePath, caseId) {
  const parsedCaseId = Number(caseId);
  if (!Number.isSafeInteger(parsedCaseId) || parsedCaseId < 1) {
    throw new Error('معرف القضية غير صالح');
  }
  if (typeof sourcePath !== 'string' || !sourcePath.trim()) {
    throw new Error('اختر ملفًا لإضافته إلى الأرشيف');
  }
  const extension = path.extname(sourcePath).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(extension)) throw new Error('نوع الملف غير مدعوم للأرشفة');

  let plain;
  if (isManagedPath(sourcePath)) {
    const managedPath = ensureStoredPath(sourcePath);
    plain = readStoredPlain(managedPath);
    validateFileBuffer(plain, extension);
  } else {
    try {
      plain = readValidatedFile(sourcePath, {
        maxBytes: MAX_FILE_SIZE,
        allowedExtensions: [...ALLOWED_EXTENSIONS],
      });
    } catch (error) {
      if (error.message === 'حجم الملف يتجاوز الحد المسموح به') {
        throw new Error('يجب ألا يتجاوز حجم الملف 25 ميجابايت');
      }
      throw error;
    }
  }

  migratePlaintextFiles();
  const storageRoot = getStorageDirectory();
  fs.mkdirSync(storageRoot, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') fs.chmodSync(storageRoot, 0o700);
  if (process.env.NODE_ENV !== 'test') {
    require('../security/dataLock').lockPathToOwner(storageRoot, true);
  }
  const directory = path.join(storageRoot, `case-${parsedCaseId}`);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') fs.chmodSync(directory, 0o700);
  if (process.env.NODE_ENV !== 'test') {
    require('../security/dataLock').lockPathToOwner(directory, true);
  }
  const storedPath = path.join(directory, `${crypto.randomUUID()}${extension}`);
  fs.writeFileSync(storedPath, seal(plain), { flag: 'wx', mode: 0o600 });
  return { file_path: storedPath, file_size: plain.length };
}

function getVersions(documentId) {
  if (!Number.isSafeInteger(Number(documentId)) || Number(documentId) < 1) {
    throw new Error('معرف المستند غير صالح');
  }
  const document = casesRepository.getDocumentById(documentId);
  if (!document) throw new Error('المستند غير موجود');
  caseAccess.assertCaseAccess(document.case_id);
  return casesRepository.getDocumentVersions(documentId);
}

async function openDocument(documentId, version = null) {
  if (!Number.isSafeInteger(Number(documentId)) || Number(documentId) < 1) {
    throw new Error('معرف المستند غير صالح');
  }
  const document = casesRepository.getDocumentById(documentId);
  if (!document) throw new Error('المستند غير موجود');
  caseAccess.assertCaseAccess(document.case_id);
  const archivedVersion = version == null
    ? null
    : casesRepository.getDocumentVersion(documentId, Number(version));
  if (version != null && !archivedVersion) throw new Error('نسخة المستند غير موجودة');
  const targetPath = resolveDocumentPath(archivedVersion?.file_path || document.file_path);
  if (!fs.existsSync(targetPath)) throw new Error('الملف المؤرشف غير موجود على الجهاز');
  // Never hand the system an executable: only the document types the archive accepts are opened.
  if (!ALLOWED_EXTENSIONS.has(path.extname(targetPath).toLowerCase())) throw new Error('نوع الملف مش مسموح بفتحه من الأرشيف');
  migratePlaintextFiles();
  // The viewer gets a short-lived plain copy; the archive itself stays sealed.
  const copy = createPrivateCopy(
    app,
    readStoredPlain(targetPath),
    path.extname(targetPath).toLowerCase(),
    OPEN_COPY_LIFETIME_MS
  );
  let openError;
  try {
    openError = await shell.openPath(copy.filePath);
  } catch (error) {
    copy.cleanup();
    throw error;
  }
  if (openError) {
    copy.cleanup();
    throw new Error(`تعذر فتح المستند: ${openError}`);
  }
  return { opened: true };
}

function downloadDocument(documentId, destinationPath, version = null) {
  if (!Number.isSafeInteger(Number(documentId)) || Number(documentId) < 1) {
    throw new Error('معرف المستند غير صالح');
  }
  const document = casesRepository.getDocumentById(documentId);
  if (!document) throw new Error('المستند غير موجود');
  caseAccess.assertCaseAccess(document.case_id);
  const archivedVersion = version == null
    ? null
    : casesRepository.getDocumentVersion(documentId, Number(version));
  if (version != null && !archivedVersion) throw new Error('نسخة المستند غير موجودة');
  const sourcePath = resolveDocumentPath(archivedVersion?.file_path || document.file_path);
  if (!fs.existsSync(sourcePath)) throw new Error('الملف المؤرشف غير موجود على الجهاز');
  if (typeof destinationPath !== 'string' || !destinationPath.trim()) {
    throw new Error('مسار حفظ التنزيل غير صالح');
  }
  migratePlaintextFiles();
  fs.writeFileSync(destinationPath, readStoredPlain(sourcePath));
  return { saved: true, path: destinationPath };
}

function createDocument(data) {
  caseAccess.assertCaseAccess(data.case_id);
  const storedFile = copyIntoArchive(data.source_path, data.case_id);
  try {
    return casesRepository.createDocument({
      ...data,
      file_path: storedFile.file_path,
      file_size: storedFile.file_size,
    });
  } catch (error) {
    fs.unlinkSync(storedFile.file_path);
    throw error;
  }
}

function updateDocument(id, data) {
  if (!Number.isSafeInteger(Number(id)) || Number(id) < 1) {
    throw new Error('معرف المستند غير صالح');
  }
  const existing = casesRepository.getDocumentById(id);
  if (!existing) throw new Error('المستند غير موجود');
  caseAccess.assertCaseAccess(existing.case_id);
  const updateData = { ...data };
  if (typeof data.title === 'string') updateData.title = data.title.trim();
  let newFile = null;
  if (data.source_path) {
    newFile = copyIntoArchive(data.source_path, existing.case_id);
    updateData.versionFile = {
      ...newFile,
      uploaded_by: data.uploaded_by || null,
    };
  }
  try {
    const updated = casesRepository.updateDocument(id, updateData);
    if (!updated) throw new Error('المستند غير موجود');
    return updated;
  } catch (error) {
    if (newFile && fs.existsSync(newFile.file_path)) fs.unlinkSync(newFile.file_path);
    throw error;
  }
}

function restoreVersion(documentId, version, userId) {
  if (!Number.isSafeInteger(Number(documentId)) || Number(documentId) < 1
    || !Number.isSafeInteger(Number(version)) || Number(version) < 1) {
    throw new Error('معرف المستند أو النسخة غير صالح');
  }
  const document = casesRepository.getDocumentById(documentId);
  if (!document) throw new Error('المستند غير موجود');
  caseAccess.assertCaseAccess(document.case_id);
  const archivedVersion = casesRepository.getDocumentVersion(documentId, Number(version));
  if (!archivedVersion) throw new Error('نسخة المستند غير موجودة');
  const sourcePath = resolveDocumentPath(archivedVersion.file_path);
  if (!fs.existsSync(sourcePath)) throw new Error('ملف النسخة غير موجود على الجهاز');
  const restored = copyIntoArchive(sourcePath, document.case_id);
  try {
    return casesRepository.updateDocument(documentId, {
      versionFile: { ...restored, uploaded_by: userId || null },
    });
  } catch (error) {
    fs.unlinkSync(restored.file_path);
    throw error;
  }
}

function deleteDocument(documentId) {
  if (!Number.isSafeInteger(Number(documentId)) || Number(documentId) < 1) {
    throw new Error('معرف المستند غير صالح');
  }
  const document = casesRepository.getDocumentById(documentId);
  if (!document) throw new Error('المستند غير موجود');
  caseAccess.assertCaseAccess(document.case_id);
  const result = casesRepository.deleteDocument(documentId);
  if (!result.changes) throw new Error('المستند غير موجود');
  for (const filePath of new Set(result.files)) {
    if (!isManagedPath(filePath)) continue;
    const storedPath = ensureStoredPath(filePath);
    if (fs.existsSync(storedPath)) fs.unlinkSync(storedPath);
  }
  return { deleted: true };
}

module.exports = {
  migratePlaintextFiles,
  createDocument,
  updateDocument,
  deleteDocument,
  getVersions,
  openDocument,
  downloadDocument,
  restoreVersion,
};
