// Cloud sync, desktop side: every syncable row reaches the server once, and a
// failed push is retried on the next run.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const mockUserDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'cloud-sync-test-'));
jest.mock('electron', () => ({ app: { getPath: () => mockUserDataPath } }));
jest.mock('../../electron/services/notifications.service', () => ({ notify: jest.fn() }));

const originalUserDataDir = process.env.FOX_USER_DATA_DIR;
process.env.FOX_USER_DATA_DIR = ':memory:';
const { db, runAllMigrations, closeDatabase } = require('../../electron/database/db');
if (originalUserDataDir === undefined) delete process.env.FOX_USER_DATA_DIR;
else process.env.FOX_USER_DATA_DIR = originalUserDataDir;

const cloudSync = require('../../electron/services/cloudSync.service');

const KEY = `fsk_${'a'.repeat(43)}`;
const OLD = '2026-01-01 10:00:00';

function decodePushBody(init) {
  const raw = init.headers?.['Content-Encoding'] === 'gzip'
    ? zlib.gunzipSync(init.body).toString('utf8')
    : init.body;
  return JSON.parse(raw);
}

function pushedRecords() {
  return global.fetch.mock.calls.filter(([url]) => String(url).endsWith('/api/sync/push')).flatMap(([, init]) => decodePushBody(init).records);
}

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  runAllMigrations();
  db.exec(`
    INSERT INTO users (id, username, password_hash, role) VALUES (1, 'owner', 'x', 'admin');
    INSERT INTO products (id, name) VALUES (1, 'قميص');
    INSERT INTO product_variants (id, product_id, sku, purchase_price, selling_price, stock_quantity)
      VALUES (1, 1, 'S-1', 50, 100, 10);
    INSERT INTO customers (id, name) VALUES (1, 'أحمد');
    INSERT INTO sales (id, user_id, total_amount, payment_method) VALUES (1, 1, 100, 'cash');
    INSERT INTO sale_items (sale_id, variant_id, quantity, unit_price, unit_cost) VALUES (1, 1, 1, 100, 50);
  `);
  // Rows written in the current second wait for the next run; date them in the past.
  for (const table of ['products', 'product_variants', 'customers', 'sales', 'sale_items', 'users', 'branches', 'warehouses']) {
    db.prepare(`UPDATE ${table} SET updated_at = ?`).run(OLD);
  }
});

beforeEach(() => {
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
});

afterAll(() => {
  console.log.mockRestore();
  console.warn.mockRestore();
  closeDatabase();
  fs.rmSync(mockUserDataPath, { recursive: true, force: true });
});

test('does nothing until a device key is configured', async () => {
  await expect(cloudSync.syncOnce(db)).resolves.toEqual({ skipped: true });
  expect(global.fetch).not.toHaveBeenCalled();
});

test('refuses plain http and malformed keys', () => {
  expect(() => cloudSync.configure({ baseUrl: 'http://cloud.example.com', deviceKey: KEY })).toThrow('HTTPS');
  expect(() => cloudSync.configure({ baseUrl: 'https://cloud.example.com', deviceKey: 'abc' })).toThrow('مفتاح');
});

test('stores the device key encrypted', () => {
  cloudSync.configure({ baseUrl: 'https://cloud.example.com/', deviceKey: KEY });
  const stored = fs.readFileSync(path.join(mockUserDataPath, 'cloud-sync.json'), 'utf8');
  expect(stored).not.toContain(KEY);
  expect(cloudSync.getStatus()).toMatchObject({ configured: true, baseUrl: 'https://cloud.example.com' });
});

test('first run pushes every row, ledgers included, with the device key', async () => {
  await expect(cloudSync.syncOnce(db)).resolves.toEqual({ pushed: 8 });
  const [url, init] = global.fetch.mock.calls[0];
  expect(url).toBe('https://cloud.example.com/api/sync/push');
  expect(init.headers.Authorization).toBe(`Bearer ${KEY}`);
  expect(init.headers['Content-Encoding']).toBe('gzip');
  const records = pushedRecords();
  expect(Buffer.byteLength(init.body)).toBeLessThan(Buffer.byteLength(JSON.stringify({ records })));
  expect(records.map((r) => r.table).sort()).toEqual(
    ['branches', 'customers', 'product_variants', 'products', 'sale_items', 'sales', 'users', 'warehouses']
  );
  const sale = records.find((r) => r.table === 'sales');
  expect(sale).toMatchObject({ updated_at: '2026-01-01T10:00:00.000Z', data: { id: 1, total_amount: 100 } });
  expect(sale.data).not.toHaveProperty('is_synced');
  expect(sale.data.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000Z$/);
});

test('a second run with no changes pushes nothing', async () => {
  await expect(cloudSync.syncOnce(db)).resolves.toEqual({ pushed: 0 });
  expect(global.fetch).not.toHaveBeenCalled();
});

test('a changed row is pushed again; a failed push is retried next run', async () => {
  db.prepare("UPDATE customers SET name = 'أحمد علي', updated_at = '2026-01-02 09:00:00' WHERE id = 1").run();
  global.fetch.mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({ error: 'busy' }) });
  await expect(cloudSync.syncOnce(db)).rejects.toThrow('busy');
  expect(cloudSync.getStatus().lastError).toBe('busy');

  global.fetch.mockClear();
  await expect(cloudSync.syncOnce(db)).resolves.toEqual({ pushed: 1 });
  expect(pushedRecords()).toEqual([expect.objectContaining({ table: 'customers', data: expect.objectContaining({ name: 'أحمد علي' }) })]);
  expect(cloudSync.getStatus().lastError).toBeNull();
});

test('toIso reads SQLite UTC timestamps', () => {
  expect(cloudSync.toIso('2026-03-04 05:06:07')).toBe('2026-03-04T05:06:07.000Z');
  expect(cloudSync.toIso('garbage')).toBeNull();
});

test('shows the message from an erp-api error body, and warns once that the key was rejected', async () => {
  const { notify } = require('../../electron/services/notifications.service');
  notify.mockClear();
  db.prepare("UPDATE customers SET updated_at = '2026-01-03 09:00:00' WHERE id = 1").run();
  global.fetch.mockResolvedValueOnce({
    ok: false, status: 401, json: async () => ({ error: { code: 'DEVICE_KEY_INVALID', message: 'مفتاح الجهاز غير صالح' } }),
  });
  await expect(cloudSync.syncOnce(db)).rejects.toThrow('مفتاح الجهاز غير صالح');
  // The user never opens the settings card on their own, so a dead key has to reach them.
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({
    dedupeKey: 'cloudSync:key-rejected', linkPage: 'settings',
  }));
});

test('saving a new server or key sends every row again', async () => {
  await cloudSync.syncOnce(db);
  global.fetch.mockClear();
  cloudSync.configure({ baseUrl: 'https://erp-api.example.com', deviceKey: KEY }, db);
  await expect(cloudSync.syncOnce(db)).resolves.toEqual({ pushed: 8 });
  expect(global.fetch.mock.calls[0][0]).toBe('https://erp-api.example.com/api/sync/push');
});

test('saving a new server while a run is uploading still sends every row to the new server', async () => {
  cloudSync.configure({ baseUrl: 'https://old.example.com', deviceKey: KEY }, db);
  global.fetch.mockImplementationOnce(async () => {
    // the owner saves a new server while the first batch is in flight
    cloudSync.configure({ baseUrl: 'https://new.example.com', deviceKey: KEY }, db);
    return { ok: true, json: async () => ({}) };
  });
  await cloudSync.syncOnce(db);
  global.fetch.mockClear();
  await cloudSync.syncOnce(db);
  const urls = global.fetch.mock.calls.map(([url]) => url);
  expect(urls.every((u) => u.startsWith('https://new.example.com'))).toBe(true);
  expect(pushedRecords()).toHaveLength(8);
});

test('network failures are reported in Arabic', async () => {
  cloudSync.configure({ baseUrl: 'https://erp-api.example.com', deviceKey: KEY }, db);
  global.fetch.mockRejectedValueOnce(new TypeError('fetch failed'));
  await expect(cloudSync.syncOnce(db)).rejects.toThrow('تعذر الوصول لخادم المزامنة');
  const timeout = new Error('The operation was aborted due to timeout');
  timeout.name = 'TimeoutError';
  global.fetch.mockRejectedValueOnce(timeout);
  await expect(cloudSync.syncOnce(db)).rejects.toThrow('خادم المزامنة اتأخر في الرد');
});

test('a deleted row is pushed once as a tombstone', async () => {
  db.exec(`INSERT INTO product_variants (id, product_id, sku, purchase_price, selling_price, stock_quantity)
    VALUES (2, 1, 'S-2', 50, 100, 3)`);
  const { uuid } = db.prepare('SELECT uuid FROM product_variants WHERE id = 2').get();
  db.prepare('DELETE FROM product_variants WHERE id = 2').run();
  db.prepare('UPDATE sync_tombstones SET deleted_at = ? WHERE uuid = ?').run(OLD, uuid);

  await cloudSync.syncOnce(db);
  expect(pushedRecords()).toContainEqual(
    { table: 'product_variants', uuid, updated_at: '2026-01-01T10:00:00.000Z', deleted: true, data: {} }
  );
  global.fetch.mockClear();
  await expect(cloudSync.syncOnce(db)).resolves.toEqual({ pushed: 0 });
});

test('employee password hashes never leave the device', async () => {
  cloudSync.configure({ baseUrl: 'https://erp-api.example.com', deviceKey: KEY }, db);
  await cloudSync.syncOnce(db);
  const user = pushedRecords().find((r) => r.table === 'users');
  expect(user.data.username).toBe('owner');
  expect(user.data).not.toHaveProperty('password_hash');
  expect(user.data).not.toHaveProperty('recovery_key_hash');
});

describe('pictures', () => {
  const crypto = require('node:crypto');
  const { app } = require('electron');
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.from('fake-image-body')]);
  let file;

  beforeAll(() => {
    const dir = path.join(app.getPath('userData'), 'images');
    fs.mkdirSync(dir, { recursive: true });
    file = path.join(dir, 'p1.png');
    fs.writeFileSync(file, PNG);
  });

  // The update trigger stamps "now" on any change, which a run holds back for a second; date it back afterwards.
  function setPicture(value, at = OLD) {
    db.prepare('UPDATE products SET image_path = ?').run(value);
    db.prepare('UPDATE products SET updated_at = ?').run(at);
  }

  async function pushFreshProduct(imagePath) {
    cloudSync.configure({ baseUrl: 'https://erp-api.example.com', deviceKey: KEY }, db);
    setPicture(imagePath);
    global.fetch.mockClear();
    await cloudSync.syncOnce(db);
  }
  const uploads = () => global.fetch.mock.calls.filter(([url]) => url.endsWith('/api/sync/files'));

  test('a product picture is uploaded once and the record carries its hash, not the local path', async () => {
    await pushFreshProduct(file);
    const sha = crypto.createHash('sha256').update(PNG).digest('hex');
    expect(uploads()).toHaveLength(1);
    expect(JSON.parse(uploads()[0][1].body)).toMatchObject({ sha256: sha, mime: 'image/png' });
    expect(pushedRecords().find((r) => r.table === 'products').data.image_path).toBe(`cloud-file:${sha}`);
    setPicture(file, '2026-01-05 10:00:00');
    global.fetch.mockClear();
    await cloudSync.syncOnce(db);
    expect(pushedRecords().some((r) => r.table === 'products')).toBe(true);
    expect(uploads()).toHaveLength(0); // same picture: already sent
  });

  test('a path outside the images folder is never read or leaked', async () => {
    await pushFreshProduct(path.join(os.tmpdir(), 'secret.png'));
    expect(uploads()).toHaveLength(0);
    expect(pushedRecords().find((r) => r.table === 'products').data.image_path).toBeNull();
  });

  test('a picture the server refuses does not block the sync', async () => {
    global.fetch = jest.fn(async (url) => (url.endsWith('/api/sync/files')
      ? { ok: false, status: 400, json: async () => ({ error: 'bad' }) }
      : { ok: true, json: async () => ({}) }));
    cloudSync.configure({ baseUrl: 'https://erp-api.example.com', deviceKey: KEY }, db);
    db.exec('DELETE FROM sync_files_sent');
    setPicture(file);
    await expect(cloudSync.syncOnce(db)).resolves.toMatchObject({ pushed: expect.any(Number) });
    expect(pushedRecords().find((r) => r.table === 'products').data.image_path).toBeNull();
  });
});

test('a pin follows its server: kept when only the key changes, dropped when the address does', () => {
  const file = path.join(mockUserDataPath, 'cloud-sync.json');
  const pin = 'a'.repeat(64);
  const withPin = () => {
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...stored, pins: [pin] }));
  };
  cloudSync.configure({ baseUrl: 'https://one.example.com', deviceKey: KEY }, db);
  withPin();
  expect(cloudSync.getStatus().pinned).toBe(true);
  cloudSync.configure({ baseUrl: 'https://one.example.com', deviceKey: `fsk_${'b'.repeat(43)}` }, db);
  expect(cloudSync.getStatus().pinned).toBe(true);
  cloudSync.configure({ baseUrl: 'https://two.example.com', deviceKey: KEY }, db);
  expect(cloudSync.getStatus().pinned).toBe(false);
});
