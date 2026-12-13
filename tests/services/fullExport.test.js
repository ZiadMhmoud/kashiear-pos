const Database = require('better-sqlite3');

jest.mock('electron', () => ({ dialog: {} }));
const {
  buildFullExportWorkbook,
  listExportableTables,
  previewExportableTable,
} = require('../../electron/services/export.service');

test('full export has every business table and no secrets', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, password_hash TEXT, recovery_key_hash TEXT);
    CREATE TABLE sales (id INTEGER PRIMARY KEY, total_amount REAL);
    CREATE TABLE settings (key TEXT, value TEXT);
    CREATE TABLE revoked_tokens (jti TEXT);
    CREATE VIRTUAL TABLE products_fts USING fts5(name);
    INSERT INTO users VALUES (1, 'owner', '$2b$secret', '$2b$rec');
    INSERT INTO sales VALUES (1, 99.5);
    INSERT INTO settings VALUES ('license_key', 'FOX1-X');
  `);

  const workbook = buildFullExportWorkbook(db);
  const sheets = workbook.worksheets.map((s) => s.name).sort();
  expect(sheets).toEqual(['sales', 'users']);

  const users = workbook.getWorksheet('users');
  expect(users.getRow(1).values.filter(Boolean)).toEqual(['id', 'username']);
  expect(users.getRow(2).values.filter(Boolean)).toEqual([1, 'owner']);
  expect(workbook.getWorksheet('sales').getRow(2).values.filter(Boolean)).toEqual([1, 99.5]);
});

test('listExportableTables and previewExportableTable filter secrets, search, and paginate safely', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT, phone TEXT, secret_token TEXT);
    CREATE TABLE settings (key TEXT, value TEXT);
    INSERT INTO customers VALUES (1, 'أحمد علي', '010111', 'tok-1');
    INSERT INTO customers VALUES (2, 'محمد حسن', '010222', 'tok-2');
    INSERT INTO customers VALUES (3, 'أحمد محمود', '010333', 'tok-3');
    INSERT INTO settings VALUES ('license_key', 'FOX1-X');
  `);

  const tables = listExportableTables(db);
  expect(tables).toEqual([
    { name: 'customers', columns: ['id', 'name', 'phone'], rowCount: 3 },
  ]);

  const page1 = previewExportableTable(db, 'customers', { page: 1, pageSize: 2 });
  expect(page1.columns).toEqual(['id', 'name', 'phone']);
  expect(page1.rows).toHaveLength(2);
  expect(page1.totalRows).toBe(3);
  expect(page1.totalPages).toBe(2);
  expect(page1.rows[0].secret_token).toBeUndefined();

  const searched = previewExportableTable(db, 'customers', { search: 'أحمد', page: 1, pageSize: 10 });
  expect(searched.filteredRows).toBe(2);
  expect(searched.rows.map((r) => r.name)).toEqual(['أحمد علي', 'أحمد محمود']);

  expect(() => previewExportableTable(db, 'settings')).toThrow('غير متاح للعرض');
});
