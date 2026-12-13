'use strict';

const zlib = require('node:zlib');
const { promisify } = require('node:util');
const { sanitizeInputValue } = require('../security/inputSanitizer');

const gunzipAsync = promisify(zlib.gunzip);
const inflateAsync = promisify(zlib.inflate);

const GZIP_MIN_BYTES = 1024;
const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024;

function makeHttpError(message, statusCode) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function acceptsGzip(acceptEncodingHeader) {
  if (!acceptEncodingHeader) return false;
  return /\bgzip\b/i.test(String(acceptEncodingHeader));
}

/**
 * Decode an HTTP body buffer according to Content-Encoding while capping
 * decompressed output size to guard against zip-bomb payloads.
 */
async function decodeCompressedBuffer(buffer, contentEncoding, maxOutputLength) {
  const encoding = String(contentEncoding || '').trim().toLowerCase();
  if (!encoding || encoding === 'identity') {
    return buffer;
  }

  const decompress = encoding === 'gzip' || encoding === 'x-gzip'
    ? gunzipAsync
    : encoding === 'deflate'
      ? inflateAsync
      : null;

  if (!decompress) {
    throw makeHttpError('ترميز المحتوى غير مدعوم', 415);
  }

  try {
    return await decompress(buffer, maxOutputLength ? { maxOutputLength } : undefined);
  } catch (err) {
    if (err?.code === 'ERR_BUFFER_TOO_LARGE') {
      throw makeHttpError('حجم البيانات بعد فك الضغط تجاوز الحد المسموح', 413);
    }
    throw makeHttpError('بيانات مضغوطة غير صالحة', 400);
  }
}

/**
 * Read, optionally gunzip/inflate, and parse a JSON request body with strict byte limits.
 */
function parseJsonBody(req, maxBytes = DEFAULT_MAX_BODY_BYTES, { sanitize = true } = {}) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bodySize = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      bodySize += chunk.length;
      if (bodySize > maxBytes) {
        req.destroy();
        fail(makeHttpError(`حجم البيانات المرسلة تجاوز الحد المسموح (${Math.round(maxBytes / (1024 * 1024))}MB)`, 413));
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', async () => {
      if (settled) return;
      settled = true;
      const rawBuffer = Buffer.concat(chunks);
      if (rawBuffer.length === 0) return resolve({});
      try {
        // Bound decompressed size to maxBytes as well so small compressed bombs cannot exhaust RAM.
        const decoded = await decodeCompressedBuffer(rawBuffer, req.headers?.['content-encoding'], maxBytes);
        const text = decoded.toString('utf8');
        if (!text) return resolve({});
        const parsed = JSON.parse(text);
        resolve(sanitize ? sanitizeInputValue(parsed) : parsed);
      } catch (err) {
        if (err?.statusCode) return reject(err);
        reject(makeHttpError('صيغة JSON غير صالحة', 400));
      }
    });

    req.on('error', fail);
  });
}

/**
 * Send compact JSON, gzip-compressing payloads >= GZIP_MIN_BYTES when the client accepts gzip.
 */
function sendCompressedJSON(res, statusCode, data, extraHeaders = {}) {
  const raw = Buffer.from(JSON.stringify(data), 'utf8');
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    ...extraHeaders,
  };

  if (raw.length >= GZIP_MIN_BYTES && acceptsGzip(res.req?.headers?.['accept-encoding'])) {
    zlib.gzip(raw, (err, compressed) => {
      if (res.writableEnded || res.destroyed) return;
      if (!err && compressed.length < raw.length) {
        res.writeHead(statusCode, {
          ...headers,
          'Content-Encoding': 'gzip',
          Vary: 'Accept-Encoding',
          'Content-Length': String(compressed.length),
        });
        res.end(compressed);
        return;
      }
      res.writeHead(statusCode, { ...headers, 'Content-Length': String(raw.length) });
      res.end(raw);
    });
    return;
  }

  res.writeHead(statusCode, { ...headers, 'Content-Length': String(raw.length) });
  res.end(raw);
}

module.exports = {
  GZIP_MIN_BYTES,
  DEFAULT_MAX_BODY_BYTES,
  acceptsGzip,
  decodeCompressedBuffer,
  parseJsonBody,
  sendCompressedJSON,
};
