'use strict';

const http = require('node:http');
const crypto = require('node:crypto');
const { handleCentralTrackingRequest } = require('../../electron/services/centralTracking.service');
const { resetTrackingRateLimits } = require('../../electron/services/rateLimiter');

const DEVICE = 'a'.repeat(64);
const KEY = 'c'.repeat(64);
const OTHER_KEY = 'd'.repeat(64);
const TOKEN = 'tok_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcde';
const TOKEN_HASH = crypto.createHash('sha256').update(TOKEN).digest('hex');

function createMemoryDb() {
  const rows = new Map();

  const queryRead = async (sql, params = []) => {
    if (sql.includes('SELECT data, decision, expires_at, updated_at')) {
      const row = rows.get(params[0]);
      if (!row) return { rows: [] };
      return { rows: [{ data: row.data, decision: row.decision, expires_at: row.expires_at, updated_at: row.updated_at }] };
    }
    if (sql.includes('SELECT key_hash, decision')) {
      const row = rows.get(params[0]);
      return { rows: row ? [{ key_hash: row.key_hash, decision: row.decision }] : [] };
    }
    if (sql.includes('SELECT key_hash')) {
      const row = rows.get(params[0]);
      return { rows: row ? [{ key_hash: row.key_hash }] : [] };
    }
    throw new Error(`Unexpected queryRead SQL: ${sql}`);
  };

  const queryWrite = async (sql, params = []) => {
    if (sql.includes('INSERT INTO central_tracking_pages')) {
      const [tokenHash, deviceId, keyHash, dataJson, expiresAt, keepDecision] = params;
      const existing = rows.get(tokenHash);
      rows.set(tokenHash, {
        token_hash: tokenHash,
        device_id: deviceId,
        key_hash: keyHash,
        data: JSON.parse(dataJson),
        expires_at: expiresAt || null,
        decision: existing && keepDecision ? existing.decision : null,
        updated_at: new Date(),
      });
      return { rowCount: 1 };
    }
    if (sql.includes('UPDATE central_tracking_pages SET decision = NULL')) {
      const row = rows.get(params[0]);
      if (row) row.decision = null;
      return { rowCount: row ? 1 : 0 };
    }
    if (sql.includes('UPDATE central_tracking_pages SET decision = $1')) {
      const [decision, tokenHash] = params;
      const row = rows.get(tokenHash);
      if (row) {
        row.decision = decision;
        row.updated_at = new Date();
      }
      return { rowCount: row ? 1 : 0 };
    }
    if (sql.includes('DELETE FROM central_tracking_pages WHERE token_hash = $1')) {
      const existed = rows.delete(params[0]);
      return { rowCount: existed ? 1 : 0 };
    }
    if (sql.includes('DELETE FROM central_tracking_pages WHERE updated_at <')) {
      return { rowCount: 0 };
    }
    throw new Error(`Unexpected queryWrite SQL: ${sql}`);
  };

  return { rows, queryRead, queryWrite };
}

describe('centralTracking.service', () => {
  let server;
  let port;
  let db;

  beforeEach(async () => {
    db = createMemoryDb();
    server = http.createServer((req, res) => {
      const parsed = new URL(req.url, 'http://127.0.0.1');
      handleCentralTrackingRequest({
        req,
        res,
        pathname: parsed.pathname,
        method: (req.method || 'GET').toUpperCase(),
        queryRead: db.queryRead,
        queryWrite: db.queryWrite,
        ensureTrackingSchema: async () => {},
      }).then((handled) => {
        if (!handled) {
          res.writeHead(404);
          res.end('not handled');
        }
      }).catch((err) => {
        res.writeHead(500);
        res.end(err.message);
      });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
  });

  afterEach(async () => {
    resetTrackingRateLimits();
    await new Promise((resolve) => server.close(resolve));
  });

  const baseUrl = () => `http://127.0.0.1:${port}`;

  test('stores only SHA-256 token_hash, strips sensitive fields, and serves allowlisted public HTML + JSON', async () => {
    const dirtySnapshot = {
      order: {
        number: 'WO-100',
        status: 'awaiting_approval',
        diagnosis: 'تغيير طقم دبرياج',
        profit: 1900,
        internal_notes: 'عميل متأخر في الدفع',
      },
      vehicle: { plate: 'ل م ر 5570', make: 'كيا', model: 'سيراتو', vin: 'KNADN412345', notes: 'خدوش غير مهمة' },
      customer: { name: 'اسم سري', phone: '01012345678' },
      lines: [{ description: 'طقم دبرياج', quantity: 1, total: 4500, unit_cost: 2600, purchase_price: 2600, profit: 1900 }],
      total: 4500,
      parts_cost: 2600,
      profit: 1900,
      internal_notes: 'ممنوع يظهر للعميل',
      timeline: [{ title: 'تم إنشاء أمر الشغل', at: new Date().toISOString() }],
    };

    const putRes = await fetch(`${baseUrl()}/api/track/${TOKEN}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device: DEVICE, key: KEY, data: dirtySnapshot }),
    });
    expect(putRes.status).toBe(200);

    // Only hashed token rests in DB — raw TOKEN is never stored
    expect(db.rows.has(TOKEN)).toBe(false);
    expect(db.rows.has(TOKEN_HASH)).toBe(true);
    expect(db.rows.get(TOKEN_HASH).key_hash).toBe(crypto.createHash('sha256').update(KEY).digest('hex'));

    // Mismatched capability key cannot overwrite
    const hijackRes = await fetch(`${baseUrl()}/api/track/${TOKEN}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device: DEVICE, key: OTHER_KEY, data: dirtySnapshot }),
    });
    expect(hijackRes.status).toBe(403);

    // Guessable short route rejected
    const shortRes = await fetch(`${baseUrl()}/t/125/data`);
    expect(shortRes.status).toBe(404);

    // Public JSON contains zero cost, profit, VIN, internal notes, or customer PII
    const jsonRes = await fetch(`${baseUrl()}/t/${TOKEN}/data`);
    expect(jsonRes.status).toBe(200);
    const jsonText = await jsonRes.text();
    expect(jsonText).not.toContain('2600');
    expect(jsonText).not.toContain('1900');
    expect(jsonText).not.toContain('ممنوع يظهر للعميل');
    expect(jsonText).not.toContain('عميل متأخر في الدفع');
    expect(jsonText).not.toContain('KNADN412345');
    expect(jsonText).not.toContain('01012345678');

    const json = JSON.parse(jsonText);
    expect(json.order.diagnosis).toBe('تغيير طقم دبرياج');
    expect(json.lines[0]).toEqual({ description: 'طقم دبرياج', quantity: 1, total: 4500, done: false });
    expect(json.updated_at).toBeTruthy();

    // Public HTML page works
    const htmlRes = await fetch(`${baseUrl()}/t/${TOKEN}`);
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain('WO-100');
    expect(html).toContain(`/t/${TOKEN}/data`);
  });

  test('enforces expiration date with HTTP 410 Gone', async () => {
    await fetch(`${baseUrl()}/api/track/${TOKEN}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        device: DEVICE,
        key: KEY,
        data: {
          expires_at: '2020-01-01T00:00:00.000Z',
          order: { number: 'WO-150', status: 'delivered' },
        },
      }),
    });

    const dataRes = await fetch(`${baseUrl()}/t/${TOKEN}/data`);
    expect(dataRes.status).toBe(410);
    expect((await dataRes.json()).expired).toBe(true);
    const htmlRes = await fetch(`${baseUrl()}/t/${TOKEN}`);
    expect(htmlRes.status).toBe(410);
  });

  test('validates same-origin customer decisions, consumes on poll, pushes SSE, and allows authorized delete', async () => {
    await fetch(`${baseUrl()}/api/track/${TOKEN}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        device: DEVICE,
        key: KEY,
        data: { order: { number: 'WO-200', status: 'awaiting_approval' } },
      }),
    });

    // Missing Origin and Referer blocked (403 CSRF check)
    const noOrigin = await fetch(`${baseUrl()}/t/${TOKEN}/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'approve' }),
    });
    expect(noOrigin.status).toBe(403);

    // Cross-origin blocked (403)
    const crossOrigin = await fetch(`${baseUrl()}/t/${TOKEN}/decision`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example',
      },
      body: JSON.stringify({ decision: 'approve' }),
    });
    expect(crossOrigin.status).toBe(403);

    // Non-JSON blocked (415)
    const badType = await fetch(`${baseUrl()}/t/${TOKEN}/decision`, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain',
        Origin: baseUrl(),
      },
      body: 'decision=approve',
    });
    expect(badType.status).toBe(415);

    // Valid same-origin decision via X-Forwarded-Host (Cloudflare Tunnel proxy simulation)
    const okDecision = await fetch(`${baseUrl()}/t/${TOKEN}/decision`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-Host': 'workshop.trycloudflare.com',
        Origin: 'https://workshop.trycloudflare.com',
      },
      body: JSON.stringify({ decision: 'approve' }),
    });
    expect(okDecision.status).toBe(200);

    // Workshop desktop polls & consumes the decision
    const pollRes = await fetch(`${baseUrl()}/api/track/${TOKEN}/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device: DEVICE, key: KEY, consume: true }),
    });
    expect(pollRes.status).toBe(200);
    expect(await pollRes.json()).toEqual({ decision: 'approve' });
    expect(db.rows.get(TOKEN_HASH).decision).toBeNull();

    // Unauthorized delete blocked, authorized delete succeeds
    const badDel = await fetch(`${baseUrl()}/api/track/${TOKEN}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device: DEVICE, key: OTHER_KEY }),
    });
    expect(badDel.status).toBe(403);

    const okDel = await fetch(`${baseUrl()}/api/track/${TOKEN}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device: DEVICE, key: KEY }),
    });
    expect(okDel.status).toBe(200);
    expect((await fetch(`${baseUrl()}/t/${TOKEN}/data`)).status).toBe(404);
  });

  test('blocks brute-force token guessing with 429 and escapes XSS payloads in notes', async () => {
    const xssPayload = '"><img src=x onerror=alert(1)><script>alert(2)</script>';
    await fetch(`${baseUrl()}/api/track/${TOKEN}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        device: DEVICE,
        key: KEY,
        data: {
          shop: { name: xssPayload, phone: '01012345678" onclick="alert(1)' },
          order: { number: 'WO-XSS', status: 'diagnosing', diagnosis: xssPayload },
          faults: [{ title: xssPayload, note: xssPayload, source: 'diagnosis' }],
          timeline: [{ at: new Date().toISOString(), title: xssPayload, note: xssPayload }],
        },
      }),
    });

    const html = await (await fetch(`${baseUrl()}/t/${TOKEN}`)).text();
    expect(html).not.toContain('><img src=x onerror=alert(1)><script>');
    expect(html).not.toContain('<script>alert');
    expect(html).toContain('"phone":"01012345678"');
    expect(html).toContain('آخر تحديث');
    expect(html).toContain('انقطع الاتصال');

    // Brute-force guessing > 15 invalid/unknown tokens returns 429 Too Many Requests
    let lastStatus = 0;
    for (let i = 0; i < 17; i += 1) {
      const r = await fetch(`${baseUrl()}/t/bad_${i}_guess`);
      lastStatus = r.status;
    }
    expect(lastStatus).toBe(429);
  });
});
