const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { EventEmitter } = require('node:events');

const { parseJsonBody, sendCompressedJSON, GZIP_MIN_BYTES } = require('../../electron/utils/httpCompression');
const { getOrCreateCert } = require('../../electron/security/sslCert');
const tlsPin = require('../../electron/security/tlsPin');

function mockJsonRequest(buffer, headers = {}) {
  const req = new EventEmitter();
  req.headers = headers;
  req.destroy = jest.fn();
  process.nextTick(() => {
    req.emit('data', buffer);
    req.emit('end');
  });
  return req;
}

describe('HTTP compression & compact JSON helpers', () => {
  test('parseJsonBody decodes gzipped JSON requests', async () => {
    const payload = { records: [{ id: 1, name: 'منتج تجريبي' }] };
    const compressed = zlib.gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'));
    const parsed = await parseJsonBody(mockJsonRequest(compressed, { 'content-encoding': 'gzip' }), 1024 * 1024);
    expect(parsed).toEqual(payload);
  });

  test('parseJsonBody blocks zip-bomb payloads exceeding maxBytes', async () => {
    const big = Buffer.from(JSON.stringify({ data: 'a'.repeat(50_000) }), 'utf8');
    const compressed = zlib.gzipSync(big);
    expect(compressed.length).toBeLessThan(1024);
    await expect(
      parseJsonBody(mockJsonRequest(compressed, { 'content-encoding': 'gzip' }), 4096)
    ).rejects.toMatchObject({ statusCode: 413 });
  });

  test('parseJsonBody rejects corrupt gzip and unsupported Content-Encoding', async () => {
    await expect(
      parseJsonBody(mockJsonRequest(Buffer.from('not-gzip'), { 'content-encoding': 'gzip' }), 4096)
    ).rejects.toMatchObject({ statusCode: 400 });

    await expect(
      parseJsonBody(mockJsonRequest(Buffer.from('{}'), { 'content-encoding': 'br-unknown' }), 4096)
    ).rejects.toMatchObject({ statusCode: 415 });
  });

  test('sendCompressedJSON writes compact JSON and gzips payloads >= threshold over HTTP', async () => {
    const items = Array.from({ length: 40 }, (_, i) => ({ id: i, name: `صنف رقم ${i}`, price: 99.5 }));
    const server = http.createServer((req, res) => {
      if (req.url === '/small') return sendCompressedJSON(res, 200, { ok: true });
      return sendCompressedJSON(res, 200, { items });
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    try {
      const small = await new Promise((resolve, reject) => {
        http.get(`http://127.0.0.1:${port}/small`, { headers: { 'Accept-Encoding': 'gzip' } }, (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve({ headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
        }).on('error', reject);
      });
      expect(small.headers['content-encoding']).toBeUndefined();
      expect(small.body).toBe('{"ok":true}');

      const large = await new Promise((resolve, reject) => {
        http.get(`http://127.0.0.1:${port}/large`, { headers: { 'Accept-Encoding': 'gzip' } }, (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve({ headers: res.headers, raw: Buffer.concat(chunks) }));
        }).on('error', reject);
      });
      expect(large.headers['content-encoding']).toBe('gzip');
      const rawJson = JSON.stringify({ items });
      expect(Buffer.byteLength(rawJson)).toBeGreaterThanOrEqual(GZIP_MIN_BYTES);
      expect(large.raw.length).toBeLessThan(Buffer.byteLength(rawJson));
      expect(JSON.parse(zlib.gunzipSync(large.raw).toString('utf8'))).toEqual({ items });
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test('tlsPin.pinnedRequest transparently decompresses gzipped server responses', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fox-tls-gzip-'));
    const creds = getOrCreateCert(tmp);
    const items = Array.from({ length: 40 }, (_, i) => ({ id: i, sku: `SKU-${i}`, name: 'صنف مضغوط' }));

    const server = https.createServer({ key: creds.key, cert: creds.cert }, (_req, res) => {
      sendCompressedJSON(res, 200, { items });
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `https://127.0.0.1:${server.address().port}`;

    try {
      const pin = await tlsPin.fetchServerCertificate(baseUrl);
      const res = await tlsPin.pinnedRequest(`${baseUrl}/api/products`, { pin });
      expect(res.ok).toBe(true);
      expect(res.headers.get('content-encoding')).toBe('gzip');
      await expect(res.json()).resolves.toEqual({ items });
    } finally {
      tlsPin.clearPinnedAgents();
      server.closeIdleConnections?.();
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
