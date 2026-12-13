// Restore from the cloud: what a shop pushed comes back onto a blank replacement device, safely.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const mockUserDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'cloud-restore-test-'));
jest.mock('electron', () => ({ app: { getPath: () => mockUserDataPath } }));
jest.mock('../../electron/services/notifications.service', () => ({ notify: jest.fn() }));
jest.mock('../../electron/services/session.service', () => ({ rotateSecret: jest.fn() }));

const originalUserDataDir = process.env.FOX_USER_DATA_DIR;
process.env.FOX_USER_DATA_DIR = ':memory:';
const { db, runAllMigrations, closeDatabase } = require('../../electron/database/db');
if (originalUserDataDir === undefined) delete process.env.FOX_USER_DATA_DIR;
else process.env.FOX_USER_DATA_DIR = originalUserDataDir;

const cloudSync = require('../../electron/services/cloudSync.service');
const { restoreFromCloud } = require('../../electron/services/cloudRestore.service');
const { SYNC_TABLES } = require('../../electron/database/migrations/syncMetadata');

const KEY = `fsk_${'a'.repeat(43)}`;
const OLD = '2026-01-01 10:00:00';
const cloud = new Map(); // "table:uuid" -> record, what the server would hold

function fakeServer() {
  global.fetch = jest.fn(async (url, init = {}) => {
    if (String(url).endsWith('/api/sync/push')) {
      const body = JSON.parse(zlib.gunzipSync(init.body).toString('utf8'));
      for (const r of body.records) cloud.set(`${r.table}:${r.uuid}`, r);
      return { ok: true, status: 200, json: async () => ({}) };
    }
    if (String(url).includes('/api/sync/pull')) {
      const table = new URL(url).searchParams.get('table');
      const records = [...cloud.values()].filter((r) => r.table === table && !r.deleted);
      return { ok: true, status: 200, json: async () => ({ records, hasMore: false }) };
    }
    return { ok: false, status: 404, json: async () => ({ error: 'x' }) };
  });
}

beforeAll(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  runAllMigrations();
  db.exec(`
    INSERT INTO users (id, username, password_hash, role, full_name) VALUES (1, 'owner', 'OLDOWNERHASH', 'admin', 'المالك');
    INSERT INTO users (id, username, password_hash, role) VALUES (2, 'sara', 'SARAHASH', 'cashier');
    INSERT INTO products (id, name) VALUES (1, 'قميص');
    INSERT INTO product_variants (id, product_id, sku, purchase_price, selling_price, stock_quantity)
      VALUES (1, 1, 'S-1', 50, 100, 10);
    INSERT INTO customers (id, name) VALUES (1, 'أحمد');
    INSERT INTO sales (id, user_id, total_amount, payment_method, created_at) VALUES (1, 2, 100, 'cash', '2026-01-01 09:00:00');
    INSERT INTO sale_items (sale_id, variant_id, quantity, unit_price, unit_cost) VALUES (1, 1, 1, 100, 50);
  `);
  for (const table of SYNC_TABLES) {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get(table)) db.prepare(`UPDATE ${table} SET updated_at = ?`).run(OLD);
  }
  fakeServer();
  cloudSync.configure({ baseUrl: 'https://cloud.example.com', deviceKey: KEY }, db);
  await cloudSync.syncOnce(db);

  // The device is lost: a blank one has only the owner the setup wizard just made.
  db.pragma('foreign_keys = OFF');
  for (const t of ['sale_items', 'sales', 'warehouse_stock', 'product_variants', 'products', 'customers', 'users']) db.exec(`DELETE FROM ${t}`);
  db.pragma('foreign_keys = ON');
  db.exec("INSERT INTO users (id, username, password_hash, role, recovery_key_hash) VALUES (9, 'Owner', 'NEWOWNERHASH', 'admin', 'NEWRECOVERY')");
  fakeServer();
});

afterAll(() => { console.log.mockRestore(); console.warn.mockRestore(); closeDatabase(); });

test('a blank device gets the shop back: sales, items, products, stock, customers and employees', async () => {
  const result = await restoreFromCloud(db);
  expect(result).toMatchObject({ requiresRelogin: true, restored: expect.objectContaining({ sales: 1, sale_items: 1, products: 1, customers: 1 }) });
  expect(db.prepare('SELECT total_amount, created_at FROM sales').get()).toEqual({ total_amount: 100, created_at: '2026-01-01 09:00:00' });
  expect(db.prepare('SELECT COUNT(*) AS n FROM sale_items').get().n).toBe(1);
  expect(db.prepare('SELECT name FROM customers').get().name).toBe('أحمد');
  // Stock must survive the warehouse triggers that recompute it.
  expect(db.prepare('SELECT stock_quantity FROM product_variants WHERE id = 1').get().stock_quantity).toBe(10);
  expect(db.prepare('SELECT SUM(quantity) AS q FROM warehouse_stock WHERE variant_id = 1').get().q).toBe(10);
  expect(require('../../electron/services/session.service').rotateSecret).toHaveBeenCalled();
});

test('the signed-in owner keeps their own password; everyone else is locked until reset', () => {
  const owner = db.prepare("SELECT * FROM users WHERE username = 'owner'").get();
  expect(owner).toMatchObject({ password_hash: 'NEWOWNERHASH', recovery_key_hash: 'NEWRECOVERY', force_password_change: 0 });
  const sara = db.prepare("SELECT * FROM users WHERE username = 'sara'").get();
  expect(sara.password_hash.startsWith('!restored:')).toBe(true);
  expect(sara.force_password_change).toBe(1);
  expect(db.prepare('SELECT COUNT(*) AS n FROM users').get().n).toBe(2);
});

test('what was restored is not uploaded again', async () => {
  global.fetch.mockClear();
  await cloudSync.syncOnce(db);
  expect(global.fetch.mock.calls.filter(([u]) => String(u).endsWith('/api/sync/push'))).toHaveLength(0);
});

test('refuses to run over a database that already has business data', async () => {
  await expect(restoreFromCloud(db)).rejects.toThrow(/جهاز جديد فاضي/);
});
