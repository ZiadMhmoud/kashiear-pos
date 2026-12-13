const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { app, shell } = require('electron');
const crmRepo = require('../repositories/crmAdvanced.repository');
const { getDbKeyHex } = require('../security/dbKey');
const {
  encryptBuffer,
  decryptBuffer,
  isEncryptedBuffer,
  isEncryptedFile,
} = require('../security/fileEncryption');
const { createPrivateCopy } = require('../security/privateTempFiles');

const MAX_FILE_SIZE = 25 * 1024 * 1024;
const OPEN_COPY_LIFETIME_MS = 2 * 60 * 1000;
const MIME_TYPES = {
  '.csv': 'text/csv',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.txt': 'text/plain',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

function getStorageDirectory() {
  if (!app?.getPath) throw new Error('مساحة تخزين مرفقات CRM غير متاحة');
  return path.resolve(app.getPath('userData'), 'crm-attachments');
}

function getAttachmentKey() {
  const keyHex = getDbKeyHex(app.getPath('userData'));
  if (!keyHex) throw new Error('مفتاح تشفير مرفقات CRM غير متاح');
  return Buffer.from(crypto.hkdfSync(
    'sha256',
    Buffer.from(keyHex, 'hex'),
    Buffer.from('foxcloud-file-encryption-v1'),
    Buffer.from('crm-attachments'),
    32
  ));
}

function migratePlaintextAttachments() {
  const root = getStorageDirectory();
  if (!fs.existsSync(root)) return 0;
  const rootStat = fs.lstatSync(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error('مجلد مرفقات CRM غير صالح');
  }

  const key = getAttachmentKey();
  let migrated = 0;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const filePath = path.join(root, entry.name);
    if (entry.isSymbolicLink()) throw new Error('مجلد مرفقات CRM يحتوي على رابط رمزي غير مسموح');
    if (!entry.isFile()) continue;
    const stat = fs.statSync(filePath);
    if (stat.size > MAX_FILE_SIZE + 32) {
      throw new Error('حجم ملف مرفق CRM يتجاوز الحد المسموح به');
    }
    if (isEncryptedFile(filePath)) continue;
    const raw = fs.readFileSync(filePath);
    if (isEncryptedBuffer(raw)) continue;

    const tempPath = `${filePath}.${crypto.randomUUID()}.tmp`;
    const previousPath = `${filePath}.${crypto.randomUUID()}.plain`;
    try {
      fs.writeFileSync(tempPath, encryptBuffer(raw, key), { flag: 'wx', mode: 0o600 });
      fs.renameSync(filePath, previousPath);
      try {
        fs.renameSync(tempPath, filePath);
      } catch (error) {
        fs.renameSync(previousPath, filePath);
        throw error;
      }
      fs.unlinkSync(previousPath);
    } catch (error) {
      fs.rmSync(tempPath, { force: true });
      throw error;
    }
    migrated += 1;
  }
  return migrated;
}

function ensureSafeStoredPath(filePath) {
  const root = getStorageDirectory();
  const absolutePath = path.resolve(filePath);
  const relativePath = path.relative(root, absolutePath);
  if (!relativePath || relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
    throw new Error('مسار المرفق غير صالح');
  }
  if (!fs.existsSync(absolutePath)) return absolutePath;
  const realPath = fs.realpathSync(absolutePath);
  const realRelativePath = path.relative(fs.realpathSync(root), realPath);
  if (!realRelativePath || realRelativePath.startsWith('..') || path.isAbsolute(realRelativePath)) {
    throw new Error('مسار المرفق غير صالح');
  }
  return realPath;
}

// The extension is only a name: check the first bytes really match it.
const SIGNATURES = {
  '.pdf': [0x25, 0x50, 0x44, 0x46],
  '.png': [0x89, 0x50, 0x4e, 0x47],
  '.jpg': [0xff, 0xd8, 0xff],
  '.jpeg': [0xff, 0xd8, 0xff],
  '.docx': [0x50, 0x4b, 0x03, 0x04],
  '.xlsx': [0x50, 0x4b, 0x03, 0x04],
};

function contentMatchesExtension(filePath, extension) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const head = Buffer.alloc(8192);
    const read = fs.readSync(fd, head, 0, head.length, 0);
    const signature = SIGNATURES[extension];
    if (signature) return signature.every((byte, i) => head[i] === byte);
    return !head.subarray(0, read).includes(0); // csv/txt must be text, not binary
  } finally {
    fs.closeSync(fd);
  }
}

function addAttachment(recordType, recordId, sourcePath, userId) {
  if (!['customer', 'company', 'lead', 'opportunity'].includes(recordType)) {
    throw new Error('نوع السجل غير صحيح');
  }
  if (!Number.isInteger(Number(recordId)) || Number(recordId) < 1) {
    throw new Error('معرف السجل غير صحيح');
  }
  if (!crmRepo.recordExists(recordType, Number(recordId))) throw new Error('السجل غير موجود');

  const extension = path.extname(sourcePath).toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(MIME_TYPES, extension)) {
    throw new Error('نوع الملف غير مدعوم');
  }
  const stat = fs.statSync(sourcePath);
  if (!stat.isFile() || stat.size < 1 || stat.size > MAX_FILE_SIZE) {
    throw new Error('يجب أن يكون الملف أقل من 25 ميجابايت وغير فارغ');
  }

  if (!contentMatchesExtension(sourcePath, extension)) {
    throw new Error('محتوى الملف لا يطابق نوعه');
  }

  migratePlaintextAttachments();
  const storageDirectory = getStorageDirectory();
  fs.mkdirSync(storageDirectory, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') fs.chmodSync(storageDirectory, 0o700);
  if (process.env.NODE_ENV !== 'test') {
    if (!require('../security/dataLock').lockPathToOwner(storageDirectory, true)) {
      throw new Error('تعذر تأمين مجلد مرفقات CRM بصلاحيات المستخدم الحالي');
    }
  }
  const storedPath = path.join(storageDirectory, `${crypto.randomUUID()}${extension}`);
  const plain = fs.readFileSync(sourcePath);
  if (plain.length < 1 || plain.length > MAX_FILE_SIZE) {
    throw new Error('يجب أن يكون الملف أقل من 25 ميجابايت وغير فارغ');
  }
  const encrypted = encryptBuffer(plain, getAttachmentKey());
  fs.writeFileSync(storedPath, encrypted, { flag: 'wx', mode: 0o600 });

  try {
    return crmRepo.saveAttachment({
      record_type: recordType,
      record_id: Number(recordId),
      file_name: path.basename(sourcePath),
      file_path: storedPath,
      mime_type: MIME_TYPES[extension],
      size_bytes: stat.size,
    }, userId);
  } catch (error) {
    fs.unlinkSync(storedPath);
    throw error;
  }
}

function getAttachments(recordType, recordId) {
  if (!['customer', 'company', 'lead', 'opportunity'].includes(recordType)) {
    throw new Error('نوع السجل غير صحيح');
  }
  const id = Number(recordId);
  if (!Number.isInteger(id) || id < 1) throw new Error('معرف السجل غير صحيح');
  migratePlaintextAttachments();
  return crmRepo.getAttachments(recordType, id);
}

async function openAttachment(attachmentId) {
  const id = Number(attachmentId);
  if (!Number.isInteger(id) || id < 1) throw new Error('معرف المرفق غير صحيح');
  const attachment = crmRepo.getAttachmentById(id);
  if (!attachment) throw new Error('المرفق غير موجود');
  migratePlaintextAttachments();
  const storedPath = ensureSafeStoredPath(attachment.file_path);
  if (!fs.existsSync(storedPath)) throw new Error('ملف المرفق غير موجود على الجهاز');
  const extension = path.extname(storedPath).toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(MIME_TYPES, extension)) {
    throw new Error('نوع ملف المرفق غير مسموح بفتحه');
  }
  if (fs.statSync(storedPath).size > MAX_FILE_SIZE + 32) {
    throw new Error('حجم ملف مرفق CRM يتجاوز الحد المسموح به');
  }
  const plain = decryptBuffer(fs.readFileSync(storedPath), getAttachmentKey());
  const copy = createPrivateCopy(
    app,
    plain,
    extension,
    OPEN_COPY_LIFETIME_MS
  );
  let error;
  try {
    error = await shell.openPath(copy.filePath);
  } catch (openError) {
    copy.cleanup();
    throw openError;
  }
  if (error) copy.cleanup();
  if (error) throw new Error(`تعذر فتح الملف: ${error}`);
  return { opened: true };
}

function removeRecordAttachments(recordType, recordId) {
  migratePlaintextAttachments();
  const files = crmRepo.removeAttachments(recordType, recordId);
  for (const file of files) {
    const storedPath = ensureSafeStoredPath(file.file_path);
    if (fs.existsSync(storedPath)) fs.unlinkSync(storedPath);
  }
  return files.length;
}

module.exports = {
  addAttachment,
  getAttachments,
  openAttachment,
  removeRecordAttachments,
  migratePlaintextAttachments,
};
