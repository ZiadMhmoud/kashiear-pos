/**
 * @file tracking.test.js
 * @description متابعة العميل لسيارته: سجل الأحداث، اللقطة العامة (من غير بيانات خاصة)، الصور، والنشر للـ Worker.
 */

jest.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] }, Notification: null }));
jest.mock('../../electron/services/auth.service', () => ({ requireAdmin: jest.fn(() => ({ id: null })) }));
jest.mock('../../electron/services/licenseClock.service', () => ({ getTimeEndpoint: jest.fn(() => 'https://fox.example.workers.dev/api/license/time') }));
const { db, initDatabase, runAllMigrations } = require('../../electron/database/db');
initDatabase();
runAllMigrations();
require('../../electron/database/migrations/autoWorkshop').ensureAutoWorkshop(db);

const https = require('node:https');
const workshop = require('../../electron/services/autoWorkshop.service');
const tracking = require('../../electron/services/tracking.service');
const localTrackingServer = require('../../electron/services/localTrackingServer.service');
const { resetTrackingRateLimits } = require('../../electron/services/rateLimiter');
const tlsPin = require('../../electron/security/tlsPin');
const licenseClock = require('../../electron/services/licenseClock.service');

const PHOTO = `data:image/jpeg;base64,${Buffer.from('tiny').toString('base64')}`;
let order;

// The test database is shared between runs and suites: leave no vehicles behind (they make the app guess the workshop sector).
const wipe = () => db.exec('DELETE FROM work_order_events; DELETE FROM work_order_photos; DELETE FROM work_order_lines; DELETE FROM work_orders; DELETE FROM vehicles;');
afterAll(async () => {
  tlsPin.clearPinnedAgents();
  await localTrackingServer.stop();
  wipe();
  db.exec("DELETE FROM customers WHERE phone = '01099998888'");
});

beforeAll(() => {
  wipe();
  db.exec("DELETE FROM customers WHERE phone = '01099998888'");
  const customerId = Number(db.prepare("INSERT INTO customers (name, phone) VALUES ('أحمد علي السيد', '01099998888')").run().lastInsertRowid);
  global.vehicle = workshop.createVehicle({ customer_id: customerId, plate: 'ل م ر 5570', make: 'هيونداي', model: 'توسان', year: 2019, odometer: 1000 });
});

beforeEach(() => {
  db.exec('DELETE FROM work_order_events; DELETE FROM work_order_photos; DELETE FROM work_order_lines; DELETE FROM work_orders;');
  order = workshop.openOrder({ vehicle_id: global.vehicle.id, odometer_in: 2000, complaint: 'صوت في الفرامل', warranty_days: 0 });
  workshop.addLine(order.id, { kind: 'labor', description: 'تغيير تيل الفرامل', quantity: 1, unit_price: 500 });
  workshop.addLine(order.id, { kind: 'labor', description: 'ضبط زوايا العجل', quantity: 1, unit_price: 300 });
});

afterEach(() => jest.restoreAllMocks());

describe('اللقطة اللي العميل بيشوفها', () => {
  test('بتبدأ باستلام السيارة وبتتبع تغيّر الحالة', () => {
    workshop.setStatus(order.id, 'diagnosing');
    workshop.setStatus(order.id, 'in_progress');
    const snap = tracking.buildSnapshot(order.id);
    expect(snap.order.status).toBe('in_progress');
    expect(snap.timeline.map((t) => t.title)).toEqual(['تم استلام سيارتك', 'بدأ الفحص', 'تمت الموافقة وبدأ العمل']);
    expect(snap.timeline[0].note).toContain('صوت في الفرامل');
  });

  test('مفيهاش تليفون ولا اسم العميل ولا أي تكلفة', () => {
    const json = JSON.stringify(tracking.buildSnapshot(order.id));
    expect(json).not.toContain('01099998888');
    expect(json).not.toContain('أحمد علي السيد');
    expect(json).not.toMatch(/unit_cost|cost|profit/i);
    expect(json).toContain('لمر5570');
  });

  test('البنود بتتعلّم تم لوحدها لما السيارة تجهز', () => {
    workshop.setStatus(order.id, 'in_progress');
    tracking.setLineDone(order.lines?.[0]?.id ?? workshop.getOrder(order.id).lines[0].id, true);
    let lines = tracking.buildSnapshot(order.id).lines;
    expect(lines.map((l) => l.done)).toEqual([true, false]);
    workshop.setStatus(order.id, 'ready');
    lines = tracking.buildSnapshot(order.id).lines;
    expect(lines.every((l) => l.done)).toBe(true);
    expect(tracking.buildSnapshot(order.id).due).toBe(800);
  });

  test('تحديث الفني بيظهر بعنوان وتفصيلة، وبيرفض الفاضي، وبيمنع التكرار بنفس المفتاح', () => {
    tracking.addUpdate(order.id, { title: 'تم تغيير التيل', note: 'ركّبنا طقم جديد', idempotencyKey: 'upd_btn_001' });
    tracking.addUpdate(order.id, { title: 'تم تغيير التيل', note: 'ركّبنا طقم جديد', idempotencyKey: 'upd_btn_001' });
    const notes = tracking.buildSnapshot(order.id).timeline.filter((t) => t.title === 'تم تغيير التيل');
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ title: 'تم تغيير التيل', note: 'ركّبنا طقم جديد' });
    expect(() => tracking.addUpdate(order.id, { title: '  ' })).toThrow('عنوان');
  });
});

describe('الصور', () => {
  test('بتتضاف وبتظهر في اللقطة وتتمسح', () => {
    const list = tracking.addPhoto(order.id, { phase: 'before', data: PHOTO, caption: 'قبل' });
    expect(tracking.buildSnapshot(order.id).photos).toHaveLength(1);
    tracking.removePhoto(list[0].id);
    expect(tracking.buildSnapshot(order.id).photos).toHaveLength(0);
  });

  test('بترفض ملف مش صورة، مرحلة غلط، وأكتر من 6', () => {
    expect(() => tracking.addPhoto(order.id, { phase: 'before', data: 'data:text/html;base64,AAAA' })).toThrow('غير صالحة');
    expect(() => tracking.addPhoto(order.id, { phase: 'middle', data: PHOTO })).toThrow('نوع');
    for (let i = 0; i < 6; i++) tracking.addPhoto(order.id, { phase: 'after', data: PHOTO });
    expect(() => tracking.addPhoto(order.id, { phase: 'after', data: PHOTO })).toThrow('الحد الأقصى');
  });
});

describe('الرابط والنشر', () => {
  test('الرمز بيتعمل مرة واحدة وبيفضل ثابت وبس يتخزن الـ hash بتاعه في القاعدة', () => {
    const crypto = require('node:crypto');
    const a = tracking.getLink(order.id);
    const b = tracking.getLink(order.id);
    expect(a.token).toBe(b.token);
    expect(a.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.url).toBe(`https://fox.example.workers.dev/t/${a.token}`);

    const row = db.prepare('SELECT tracking_token, tracking_token_hash, tracking_expires_at FROM work_orders WHERE id = ?').get(order.id);
    expect(row.tracking_token).toBeNull();
    expect(row.tracking_token_hash).toBe(crypto.createHash('sha256').update(a.token).digest('hex'));
    expect(row.tracking_expires_at).toBeTruthy();

    // Service returns only boolean has_tracking_link without leaking raw hash or encrypted vault blob
    const svcOrder = workshop.getOrder(order.id);
    expect(svcOrder.has_tracking_link).toBe(true);
    expect(svcOrder.tracking_token_hash).toBeUndefined();
    expect(svcOrder.tracking_token_enc).toBeUndefined();
  });

  test('من غير خادم ترخيص بيرجع رابط HTTPS مشفر من السيرفر وباركود QR ويفتح صفحة محدثة لحظياً', async () => {
    licenseClock.getTimeEndpoint.mockReturnValue(null);
    try {
      workshop.updateOrder(order.id, {
        expected_delivery_at: '2026-12-08T16:30',
        diagnosis: 'تآكل تيل الفرامل الأمامي\nرجة في الطارة عند 100 كم',
      });

      const link = await tracking.getLinkWithQr(order.id);
      expect(link.cloudUrl).toBeNull();
      expect(link.localhostUrl).toMatch(/^https:\/\/localhost:\d+\/t\/[A-Za-z0-9_-]{43}$/);
      expect(link.lanUrl).toMatch(/^https:\/\/.+:\d+\/t\/[A-Za-z0-9_-]{43}$/);
      expect(link.qrDataUrl).toMatch(/^data:image\/png;base64,/);

      const base = new URL(link.localhostUrl).origin;
      const pin = await tlsPin.fetchServerCertificate(base);
      expect(pin.fingerprint256).toBe(localTrackingServer.getActiveCertFingerprint());

      // Fetch HTML over pinned TLS
      const htmlRes = await new Promise((resolve, reject) => {
        https.get(link.localhostUrl, { ca: pin.pem, checkServerIdentity: () => undefined }, (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
        }).on('error', reject);
      });
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers['strict-transport-security']).toContain('max-age=');
      expect(htmlRes.text).toContain('ميعاد التسليم المتوقع');
      expect(htmlRes.text).toContain('المبلغ المتفق عليه');
      expect(htmlRes.text).toContain('الأعطال المكتشفة');
      expect(htmlRes.text).toContain('تآكل تيل الفرامل الأمامي');

      // JSON snapshot includes deterministic updated_at so 15s polling actually refreshes
      const dataRes = await tlsPin.pinnedRequest(`${link.localhostUrl}/data`, { pin });
      expect(dataRes.status).toBe(200);
      const snap1 = await dataRes.json();
      expect(snap1.updated_at).toMatch(/^[0-9a-f]{16}$/);
      expect(snap1.order.expected_delivery_at).toBe('2026-12-08T16:30');
      expect(snap1.order.diagnosis).toContain('رجة في الطارة');
      expect(snap1.faults).toHaveLength(2);
      expect(snap1.total).toBe(800);

      // Updating diagnosis changes updated_at
      workshop.updateOrder(order.id, { diagnosis: 'تآكل تيل الفرامل الأمامي\nتغيير فلتر الهواء' });
      const snap2 = await (await tlsPin.pinnedRequest(`${link.localhostUrl}/data`, { pin })).json();
      expect(snap2.updated_at).not.toBe(snap1.updated_at);

      // Cross-origin decision POST is blocked (403)
      const crossOriginRes = await tlsPin.pinnedRequest(`${link.localhostUrl}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example.com' },
        body: JSON.stringify({ decision: 'approve' }),
        pin,
      });
      expect(crossOriginRes.status).toBe(403);

      // Same-origin decision POST over HTTPS moves awaiting_approval -> in_progress
      workshop.setStatus(order.id, 'diagnosing');
      workshop.setStatus(order.id, 'awaiting_approval');
      const decRes = await tlsPin.pinnedRequest(`${link.localhostUrl}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base },
        body: JSON.stringify({ decision: 'approve' }),
        pin,
      });
      expect(decRes.status).toBe(200);
      expect(workshop.getOrder(order.id).status).toBe('in_progress');

      // Unknown token returns 404
      const missingRes = await tlsPin.pinnedRequest(
        `${link.localhostUrl.replace(link.token, 'unknown_token_1234567890')}/data`,
        { pin }
      );
      expect(missingRes.status).toBe(404);
    } finally {
      licenseClock.getTimeEndpoint.mockReturnValue('https://fox.example.workers.dev/api/license/time');
    }
  });

  test('بيبعت اللقطة مرة واحدة وميعيدهاش إلا لو اتغيّرت', async () => {
    const { token } = tracking.getLink(order.id);
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true });
    expect(await tracking.publishOne(order.id)).toBe(true);
    expect(await tracking.publishOne(order.id)).toBe(false);
    workshop.setStatus(order.id, 'diagnosing');
    expect(await tracking.publishOne(order.id)).toBe(true);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://fox.example.workers.dev/api/track/${token}`);
    expect(init.method).toBe('PUT');
    const body = JSON.parse(init.body);
    expect(body.key).toMatch(/^[0-9a-f]{64}$/);
    expect(body.device).toMatch(/^[0-9a-f]{64}$/);
  });

  test('لو النت واقف الأمر يفضل متعلّم عشان يتبعت بعدين', async () => {
    tracking.getLink(order.id);
    jest.spyOn(global, 'fetch').mockRejectedValue(new Error('offline'));
    await expect(tracking.publishOne(order.id)).rejects.toThrow('offline');
    jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true });
    expect(await tracking.publishOne(order.id)).toBe(true);
  });

  test('بيرفض لو الـ Worker رد بخطأ', async () => {
    tracking.getLink(order.id);
    jest.spyOn(global, 'fetch').mockResolvedValue({ ok: false, status: 403 });
    await expect(tracking.publishOne(order.id)).rejects.toThrow('403');
  });
});

describe('revoking the link', () => {
  test('tells the Worker, forgets the token, and the next link is a new one', async () => {
    const { token } = tracking.getLink(order.id);
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true, status: 200 });
    await tracking.revokeLink(order.id);
    expect(fetchMock.mock.calls[0][0]).toBe(`https://fox.example.workers.dev/api/track/${token}`);
    expect(fetchMock.mock.calls[0][1].method).toBe('DELETE');
    expect(db.prepare('SELECT tracking_token, tracking_token_hash FROM work_orders WHERE id = ?').get(order.id)).toEqual({
      tracking_token: null,
      tracking_token_hash: null,
    });
    expect(tracking.getLink(order.id).token).not.toBe(token);
  });

  test('keeps the link if the server cannot be reached, so it can be retried', async () => {
    const crypto = require('node:crypto');
    const { token } = tracking.getLink(order.id);
    jest.spyOn(global, 'fetch').mockRejectedValue(new Error('offline'));
    await expect(tracking.revokeLink(order.id)).rejects.toThrow('تعذر الوصول');
    const row = db.prepare('SELECT tracking_token, tracking_token_hash FROM work_orders WHERE id = ?').get(order.id);
    expect(row.tracking_token).toBeNull();
    expect(row.tracking_token_hash).toBe(crypto.createHash('sha256').update(token).digest('hex'));
  });

  test('an order with no link has nothing to revoke', async () => {
    const fetchMock = jest.spyOn(global, 'fetch');
    expect(await tracking.revokeLink(order.id)).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('the customer answers the quote on the page', () => {
  const answer = (decision) => jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => ({
    ok: true, status: 200, json: async () => ({ decision: JSON.parse(init.body).consume ? null : decision }),
  }));
  const waiting = () => { workshop.setStatus(order.id, 'diagnosing'); workshop.setStatus(order.id, 'awaiting_approval'); tracking.getLink(order.id); };

  test('an approval starts the work, leaves a note for the customer, and is confirmed afterwards', async () => {
    waiting();
    const fetchMock = answer('approve');
    expect(await tracking.applyDecision(order.id)).toBe('approve');
    expect(workshop.getOrder(order.id).status).toBe('in_progress');
    expect(tracking.buildSnapshot(order.id).timeline.some((t) => t.title === 'وافق العميل على العرض')).toBe(true);
    expect(JSON.parse(fetchMock.mock.calls.at(-1)[1].body).consume).toBe(true);
  });

  test('a refusal keeps the order waiting and says so in the history', async () => {
    waiting();
    answer('decline');
    expect(await tracking.applyDecision(order.id)).toBe('decline');
    expect(workshop.getOrder(order.id).status).toBe('awaiting_approval');
    expect(tracking.buildSnapshot(order.id).timeline.some((t) => t.title.includes('رفض'))).toBe(true);
  });

  test('no answer yet, or an order that is not waiting, changes nothing', async () => {
    waiting();
    answer(null);
    expect(await tracking.applyDecision(order.id)).toBeNull();
    expect(workshop.getOrder(order.id).status).toBe('awaiting_approval');

    workshop.setStatus(order.id, 'in_progress');
    global.fetch.mockClear();
    const fetchMock = global.fetch;
    expect(await tracking.applyDecision(order.id)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('free Tunnel & Cloud endpoint configuration', () => {
  afterEach(() => {
    tracking.setTrackingEndpoints({ publicUrl: '', cloudUrl: '' });
    licenseClock.getTimeEndpoint.mockReturnValue('https://fox.example.workers.dev/api/license/time');
  });

  test('rejects insecure http:// URLs and accepts https:// origins', () => {
    expect(() => tracking.setTrackingEndpoints({ publicUrl: 'http://my-shop.trycloudflare.com' })).toThrow('https://');
    expect(() => tracking.setTrackingEndpoints({ cloudUrl: 'http://fox-api.onrender.com' })).toThrow('https://');

    const saved = tracking.setTrackingEndpoints({
      publicUrl: 'https://my-shop.trycloudflare.com/some/path',
      cloudUrl: 'https://fox-api.onrender.com/',
    });
    expect(saved).toEqual({
      publicUrl: 'https://my-shop.trycloudflare.com',
      cloudUrl: 'https://fox-api.onrender.com',
      postDeliveryDays: 3,
    });
  });

  test('prioritizes Cloud API -> Cloudflare Tunnel -> LAN and skips localhost when Tunnel/Cloud is set', () => {
    licenseClock.getTimeEndpoint.mockReturnValue(null);

    tracking.setTrackingEndpoints({ publicUrl: 'https://garage-demo.trycloudflare.com', cloudUrl: '' });
    const tunnelLink = tracking.getLink(order.id);
    expect(tunnelLink.mode).toBe('tunnel');
    expect(tunnelLink.tunnelUrl).toBe(`https://garage-demo.trycloudflare.com/t/${tunnelLink.token}`);
    expect(tunnelLink.url).toBe(tunnelLink.tunnelUrl);

    tracking.setTrackingEndpoints({ cloudUrl: 'https://garage-api.onrender.com' });
    const cloudLink = tracking.getLink(order.id);
    expect(cloudLink.mode).toBe('cloud');
    expect(cloudLink.cloudUrl).toBe(`https://garage-api.onrender.com/t/${cloudLink.token}`);
    expect(cloudLink.url).toBe(cloudLink.cloudUrl);
  });
});

describe('link expiration, post-delivery tightening, strict allowlist, and SSE live push', () => {
  afterEach(() => {
    resetTrackingRateLimits();
    tracking.setTrackingEndpoints({ postDeliveryDays: 3 });
  });

  test('rejects expired links with 410 Gone and shortens expiry automatically after delivery/cancellation', async () => {
    tracking.setTrackingEndpoints({ postDeliveryDays: 2 });
    const { token } = await tracking.getLinkWithQr(order.id);
    const { localhostUrl } = localTrackingServer.getLocalUrls(token);
    const pin = await tlsPin.fetchServerCertificate(new URL(localhostUrl).origin);

    // Manually set custom expiry within 10 days -> stays valid
    const ext = tracking.setTrackingExpiry(order.id, 10);
    expect(Date.parse(ext.expiresAt)).toBeGreaterThan(Date.now() + 8 * 86_400_000);

    // Closing the order automatically tightens expiry to postDeliveryDays (2 days)
    workshop.setStatus(order.id, 'cancelled');
    const row = db.prepare('SELECT tracking_expires_at FROM work_orders WHERE id = ?').get(order.id);
    expect(Date.parse(row.tracking_expires_at)).toBeLessThanOrEqual(Date.now() + 2 * 86_400_000 + 5000);

    // Once expires_at passes, local HTTPS server returns 410 Gone
    db.prepare('UPDATE work_orders SET tracking_expires_at = ? WHERE id = ?').run('2020-01-01T00:00:00.000Z', order.id);
    const expiredRes = await tlsPin.pinnedRequest(`${localhostUrl}/data`, { pin });
    expect(expiredRes.status).toBe(410);
    expect((await expiredRes.json()).expired).toBe(true);
  });

  test('strict allowlist excludes purchase costs, profit margins, VIN, and internal notes even from parts lines', async () => {
    db.prepare("INSERT OR IGNORE INTO products (id, name) VALUES (9901, 'فلتر زيت أصلي')").run();
    db.prepare("INSERT OR IGNORE INTO product_variants (id, product_id, sku, purchase_price, selling_price, stock_quantity) VALUES (9901, 9901, 'SKU-9901', 120, 250, 5)").run();
    db.prepare("UPDATE vehicles SET vin = 'SECRET-VIN-12345', notes = 'ملاحظة داخلية سرية جدا' WHERE id = ?").run(global.vehicle.id);
    workshop.addLine(order.id, { kind: 'part', variant_id: 9901, quantity: 1 });

    const snap = tracking.buildSnapshot(order.id);
    const json = JSON.stringify(snap);
    expect(json).not.toContain('120');
    expect(json).not.toContain('SECRET-VIN-12345');
    expect(json).not.toContain('ملاحظة داخلية سرية جدا');
    expect(json).not.toMatch(/unit_cost|purchase_price|cost_price|profit|margin/i);
    expect(snap.lines.find((l) => l.description.includes('فلتر زيت'))).toEqual({
      description: 'فلتر زيت أصلي',
      quantity: 1,
      total: 250,
      done: false,
    });
  });

  test('pushes status updates immediately over SSE (/t/:token/stream) when the technician updates the order', async () => {
    const { token } = await tracking.getLinkWithQr(order.id);
    const pin = localTrackingServer.getActiveCertFingerprint();
    const { localhostUrl } = localTrackingServer.getLocalUrls(token);
    const parsed = new URL(`${localhostUrl}/stream`);

    const received = await new Promise((resolve, reject) => {
      const req = https.request({
        hostname: '127.0.0.1',
        port: parsed.port,
        path: parsed.pathname,
        method: 'GET',
        ca: undefined,
        rejectUnauthorized: false,
      }, (res) => {
        expect(res.statusCode).toBe(200);
        let buf = '';
        res.on('data', (chunk) => {
          buf += chunk.toString('utf8');
          if (buf.includes('event: update')) {
            req.destroy();
            resolve(buf);
          }
        });
        setTimeout(() => workshop.setStatus(order.id, 'diagnosing'), 60);
      });
      req.on('error', (err) => {
        if (err.code !== 'ECONNRESET') reject(err);
      });
      req.end();
    });

    expect(pin).toBeTruthy();
    expect(received).toContain('event: update');
    expect(received).toContain('"status":"diagnosing"');
  });

  test('enforces brute-force rate limit (429), has zero dangerouslySetInnerHTML in React, and isolates .env/DB passwords from desktop bundle', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const root = path.resolve(__dirname, '../..');

    // 1) Local tracking server locks out token enumeration (429 after >15 misses)
    const { token } = await tracking.getLinkWithQr(order.id);
    const { localhostUrl } = localTrackingServer.getLocalUrls(token);
    const origin = new URL(localhostUrl).origin;
    const pin = await tlsPin.fetchServerCertificate(origin);
    let lastStatus = 0;
    for (let i = 0; i < 17; i += 1) {
      const r = await tlsPin.pinnedRequest(`${origin}/t/guess_${i}_invalid`, { pin });
      lastStatus = r.status;
    }
    expect(lastStatus).toBe(429);

    // 2) Zero dangerouslySetInnerHTML across React components
    const walkJs = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((ent) => {
      const full = path.join(dir, ent.name);
      return ent.isDirectory() ? walkJs(full) : /\.(js|jsx)$/.test(ent.name) ? [full] : [];
    });
    const dangerousMatches = walkJs(path.join(root, 'src')).filter((f) => fs.readFileSync(f, 'utf8').includes('dangerouslySetInnerHTML'));
    expect(dangerousMatches).toEqual([]);

    // 3) .gitignore ignores .env* and package.json excludes server DB files / .env from desktop bundle
    expect(fs.readFileSync(path.join(root, '.gitignore'), 'utf8')).toMatch(/^\.env\*/m);
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    expect(pkg.build.files).toEqual(expect.arrayContaining(['!**/.env*', '!central-server.js', '!license-server/**']));
  });
});
