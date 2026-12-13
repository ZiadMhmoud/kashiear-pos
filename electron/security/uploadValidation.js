const fs = require('node:fs');
const path = require('node:path');

const CHUNK_SIZE = 64 * 1024;
const IMAGE_SIGNATURES = {
  '.jpg': (buffer) => buffer.length >= 3
    && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff,
  '.jpeg': (buffer) => buffer.length >= 3
    && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff,
  '.png': (buffer) => buffer.length >= 8
    && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  '.webp': (buffer) => buffer.length >= 12
    && buffer.toString('ascii', 0, 4) === 'RIFF'
    && buffer.toString('ascii', 8, 12) === 'WEBP',
};
const DOCUMENT_SIGNATURES = {
  ...IMAGE_SIGNATURES,
  '.doc': (buffer) => isOleDocument(buffer),
  '.docx': (buffer) => isZip(buffer),
  '.pdf': (buffer) => buffer.length >= 5 && buffer.toString('ascii', 0, 5) === '%PDF-',
  '.rtf': (buffer) => /^\{\\rtf[0-9]?/.test(buffer.toString('ascii', 0, Math.min(buffer.length, 16))),
  '.xls': (buffer) => isOleDocument(buffer),
  '.xlsx': (buffer) => isZip(buffer),
};

function isOleDocument(buffer) {
  return buffer.length >= 8
    && buffer.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));
}

function isZip(buffer) {
  return buffer.length >= 4
    && buffer[0] === 0x50 && buffer[1] === 0x4b
    && buffer[2] === 0x03 && buffer[3] === 0x04;
}

function isPlainText(buffer) {
  const text = buffer.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(buffer)) return false;
  for (const byte of buffer) {
    if (byte <= 0x08 || byte === 0x0b || byte === 0x0c || (byte >= 0x0e && byte <= 0x1f)) {
      return false;
    }
  }
  return true;
}

function validateFileBuffer(buffer, extension) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('يجب أن يكون الملف غير فارغ');
  }
  const normalizedExtension = String(extension || '').toLowerCase();
  const signature = DOCUMENT_SIGNATURES[normalizedExtension];
  if (signature && !signature(buffer)) {
    throw new Error('محتوى الملف لا يطابق نوعه');
  }
  if (['.csv', '.txt'].includes(normalizedExtension) && !isPlainText(buffer)) {
    throw new Error('محتوى الملف لا يطابق نوعه');
  }
  return buffer;
}

function readValidatedFile(filePath, { maxBytes, allowedExtensions }) {
  if (typeof filePath !== 'string' || !filePath.trim()
    || !Number.isSafeInteger(maxBytes) || maxBytes < 1
    || !Array.isArray(allowedExtensions)) {
    throw new Error('بيانات الملف غير صالحة');
  }
  const extension = path.extname(filePath).toLowerCase();
  if (!allowedExtensions.includes(extension)) {
    throw new Error('نوع الملف غير مدعوم');
  }

  let fd;
  try {
    const pathStat = fs.lstatSync(filePath);
    if (!pathStat.isFile() || pathStat.isSymbolicLink()) {
      throw new Error('يجب اختيار ملف عادي');
    }

    const noFollow = typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0;
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | noFollow);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size < 1) {
      throw new Error('يجب أن يكون الملف غير فارغ');
    }
    if (stat.size > maxBytes) {
      throw new Error('حجم الملف يتجاوز الحد المسموح به');
    }

    const chunks = [];
    let totalBytes = 0;
    while (true) {
      const remainingWithOverflowByte = maxBytes - totalBytes + 1;
      const chunk = Buffer.allocUnsafe(Math.min(CHUNK_SIZE, remainingWithOverflowByte));
      const bytesRead = fs.readSync(fd, chunk, 0, chunk.length, totalBytes);
      if (bytesRead === 0) break;
      totalBytes += bytesRead;
      if (totalBytes > maxBytes) {
        throw new Error('حجم الملف يتجاوز الحد المسموح به');
      }
      chunks.push(chunk.subarray(0, bytesRead));
    }

    if (totalBytes === 0) throw new Error('يجب أن يكون الملف غير فارغ');
    return validateFileBuffer(Buffer.concat(chunks, totalBytes), extension);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

module.exports = {
  readValidatedFile,
  validateFileBuffer,
};
