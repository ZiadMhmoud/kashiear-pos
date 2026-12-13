const crypto = require('node:crypto');
const fs = require('node:fs');
const { pipeline } = require('node:stream/promises');

const MAGIC = Buffer.from('FXF1');
const HEADER_SIZE = 32;

function validateKey(key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) {
    throw new Error('مفتاح تشفير الملف غير صالح');
  }
}

function isEncryptedBuffer(value) {
  return Buffer.isBuffer(value) && value.length >= MAGIC.length && value.subarray(0, MAGIC.length).equals(MAGIC);
}

function isEncryptedFile(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const magic = Buffer.alloc(MAGIC.length);
    const bytesRead = fs.readSync(fd, magic, 0, magic.length, 0);
    return bytesRead === MAGIC.length && magic.equals(MAGIC);
  } finally {
    fs.closeSync(fd);
  }
}

function encryptBuffer(plain, key) {
  validateKey(key);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), body]);
}

function decryptBuffer(encrypted, key) {
  validateKey(key);
  if (!isEncryptedBuffer(encrypted) || encrypted.length < HEADER_SIZE) {
    throw new Error('ملف مشفر غير صالح');
  }
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, encrypted.subarray(4, 16));
    decipher.setAuthTag(encrypted.subarray(16, 32));
    return Buffer.concat([decipher.update(encrypted.subarray(HEADER_SIZE)), decipher.final()]);
  } catch {
    throw new Error('تعذر فك تشفير الملف: الملف تالف أو تم العبث به');
  }
}

function readHeader(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(HEADER_SIZE);
    const bytesRead = fs.readSync(fd, header, 0, HEADER_SIZE, 0);
    if (bytesRead !== HEADER_SIZE || !header.subarray(0, 4).equals(MAGIC)) {
      throw new Error('ملف مشفر غير صالح');
    }
    return header;
  } finally {
    fs.closeSync(fd);
  }
}

async function encryptFile(sourcePath, destinationPath, key) {
  validateKey(key);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  fs.writeFileSync(destinationPath, Buffer.concat([MAGIC, iv, Buffer.alloc(16)]), {
    flag: 'wx',
    mode: 0o600,
  });

  try {
    await pipeline(
      fs.createReadStream(sourcePath),
      cipher,
      fs.createWriteStream(destinationPath, { flags: 'a', mode: 0o600 })
    );
    const fd = fs.openSync(destinationPath, 'r+');
    try {
      fs.writeSync(fd, cipher.getAuthTag(), 0, 16, 16);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    fs.rmSync(destinationPath, { force: true });
    throw error;
  }
}

async function decryptFile(sourcePath, destinationPath, key) {
  validateKey(key);
  const header = readHeader(sourcePath);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, header.subarray(4, 16));
  decipher.setAuthTag(header.subarray(16, 32));

  try {
    await pipeline(
      fs.createReadStream(sourcePath, { start: HEADER_SIZE }),
      decipher,
      fs.createWriteStream(destinationPath, { flags: 'wx', mode: 0o600 })
    );
  } catch (error) {
    fs.rmSync(destinationPath, { force: true });
    throw error;
  }
}

module.exports = {
  MAGIC,
  HEADER_SIZE,
  isEncryptedBuffer,
  isEncryptedFile,
  encryptBuffer,
  decryptBuffer,
  encryptFile,
  decryptFile,
};
