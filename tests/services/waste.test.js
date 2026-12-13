// Waste log on a real schema: stock leaves (a dish through its recipe), the cost is
// kept at that moment, bad input is refused without touching stock, and only the
// owner reads the report.
const Database = require('better-sqlite3');
const fs = require('node:fs');
const path = require('node:path');

const mockDb = new Database(':memory:');
mockDb.pragma('foreign_keys = ON');

jest.mock('../../electron/database/db', () => ({ db: mockDb, dbPath: ':memory:' }));
jest.mock('../../electron/services/notifications.service', () => ({ notify: jest.fn() }));

const authService = require('../../electron/services/auth.service');
const waste = require('../../electron/services/waste.service');
const recipesService = require('../../electron/services/recipes.service');
const salesService = require('../../electron/services/sales.service');
const variantsRepo = require('../../electron/repositories/productVariants.repository');
const productsRepo = require('../../electron/repositories/products.repository');
const usersRepo = require('../../electron/repositories/users.repository');
const shiftsRepo = require('../../electron/repositories/shifts.repository');
const inventoryRepo = require('../../electron/repositories/inventory.repository');
const { ensureWasteLog } = require('../../electron/database/migrations/wasteLog');

const warehouse = () => inventoryRepo.getDefaultWarehouseId();
const stockOf = (id) => inventoryRepo.getStockQuantity(warehouse(), id);
const wasteRows = () => mockDb.prepare('SELECT * FROM waste_log').all();

function makeVariant(name, { cost, price, stock, kind = 'stock' }) {
  const productId = productsRepo.create({ name, categoryId: null, description: '', kind });
  const variantId = variantsRepo.create({ productId, purchasePrice: cost, sellingPrice: price, stockQuantity: stock, lowStockThreshold: 1 });
  inventoryRepo.initializeVariantStock(warehouse(), variantId, stock);
  return variantId;
}

let meat; let bun; let burger; let juice;

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  mockDb.exec(fs.readFileSync(path.join(__dirname, '../../electron/database/schema.sql'), 'utf-8'));
  inventoryRepo.createBranch({ name: 'الفرع الرئيسي' });
  const bcrypt = require('bcryptjs');
  usersRepo.create({ username: 'admin', passwordHash: bcrypt.hashSync('admin123', 4), role: 'admin', forcePasswordChange: false });
  usersRepo.create({ username: 'cashier', passwordHash: bcrypt.hashSync('cash123', 4), role: 'cashier', forcePasswordChange: false });
  authService.login('admin', 'admin123');
  shiftsRepo.openShift({ openingCash: 0, userId: usersRepo.getByUsername('admin').id, openedByName: 'admin' });
  meat = makeVariant('لحمة', { cost: 100, price: 0, stock: 10 });
  bun = makeVariant('عيش', { cost: 2, price: 0, stock: 20 });
  burger = makeVariant('برجر', { cost: 0, price: 80, stock: 0, kind: 'menu' });
  juice = makeVariant('عصير', { cost: 6, price: 20, stock: 12 });
  recipesService.setRecipe(burger, [{ variantId: meat, quantity: 0.2 }, { variantId: bun, quantity: 1 }]); // 22 per burger
});

afterAll(() => { console.log.mockRestore(); mockDb.close(); });

test('the migration can run again on an existing database without harm', () => {
  expect(() => { ensureWasteLog(mockDb); ensureWasteLog(mockDb); }).not.toThrow();
});

test('wasting a plain item takes it out of stock, keeps its cost, and leaves a stock movement', () => {
  const result = waste.recordWaste({ variantId: juice, quantity: 3, reason: 'spoiled', notes: 'التلاجة فصلت' });
  expect(result.cost).toBe(18);
  expect(stockOf(juice)).toBe(9);
  expect(wasteRows()).toHaveLength(1);
  expect(wasteRows()[0]).toMatchObject({ variant_id: juice, quantity: 3, unit_cost: 6, reason: 'spoiled', notes: 'التلاجة فصلت' });
  const movement = mockDb.prepare("SELECT * FROM inventory_movements WHERE reference_type = 'waste' AND variant_id = ?").get(juice);
  expect(movement).toMatchObject({ movement_type: 'adjustment', quantity_change: -3, reference_id: result.id });
  expect(movement.notes).toContain('تالف / فاسد');
});

test('wasting a dish takes its ingredients, not the dish, and costs what the recipe costs', () => {
  const result = waste.recordWaste({ variantId: burger, quantity: 2, reason: 'prep_error' });
  expect(result.cost).toBe(44);
  expect(stockOf(meat)).toBeCloseTo(9.6, 5);
  expect(stockOf(bun)).toBe(18);
  expect(stockOf(burger)).toBe(0);
  expect(mockDb.prepare("SELECT COUNT(*) AS n FROM inventory_movements WHERE reference_type = 'waste' AND reference_id = ?").get(result.id).n).toBe(2);
});

test('waste that is more than what is in stock is refused and nothing is logged or taken', () => {
  const before = { rows: wasteRows().length, meat: stockOf(meat), bun: stockOf(bun) };
  expect(() => waste.recordWaste({ variantId: burger, quantity: 500, reason: 'spoiled' })).toThrow('لا توجد كمية كافية');
  expect(wasteRows()).toHaveLength(before.rows);
  expect(stockOf(meat)).toBe(before.meat);
  expect(stockOf(bun)).toBe(before.bun);
});

test('bad quantity, reason, item or a missing note on "other" are refused', () => {
  const stock = stockOf(juice);
  expect(() => waste.recordWaste({ variantId: juice, quantity: 0, reason: 'spoiled' })).toThrow('كمية الهالك غير صالحة');
  expect(() => waste.recordWaste({ variantId: juice, quantity: -1, reason: 'spoiled' })).toThrow('كمية الهالك غير صالحة');
  expect(() => waste.recordWaste({ variantId: juice, quantity: 0.0005, reason: 'spoiled' })).toThrow('كمية الهالك غير صالحة');
  expect(() => waste.recordWaste({ variantId: juice, quantity: 'x', reason: 'spoiled' })).toThrow('كمية الهالك غير صالحة');
  expect(() => waste.recordWaste({ variantId: juice, quantity: 1, reason: 'bored' })).toThrow('سبب الهالك غير صالح');
  expect(() => waste.recordWaste({ variantId: juice, quantity: 1 })).toThrow('سبب الهالك غير صالح');
  expect(() => waste.recordWaste({ variantId: juice, quantity: 1, reason: 'other', notes: '  ' })).toThrow('اكتب سبب الهالك');
  expect(() => waste.recordWaste({ variantId: 99999, quantity: 1, reason: 'spoiled' })).toThrow('الصنف غير موجود');
  expect(() => waste.recordWaste({ variantId: 'abc', quantity: 1, reason: 'spoiled' })).toThrow('الصنف غير صالح');
  expect(stockOf(juice)).toBe(stock);
});

test('a fraction of a kilo can be wasted and "other" with a note is accepted', () => {
  const result = waste.recordWaste({ variantId: meat, quantity: 0.25, reason: 'other', notes: 'وقعت على الأرض' });
  expect(result.cost).toBe(25);
  expect(stockOf(meat)).toBeCloseTo(9.35, 5);
});

test('the report adds up cost by reason and by item and shows it against sales', () => {
  salesService.createSale({ items: [{ variantId: juice, quantity: 5 }], paymentMethod: 'cash' }); // 100
  const report = waste.getWasteReport();
  expect(report.summary.entries).toBe(3);
  expect(report.summary.cost).toBe(87); // 18 + 44 + 25
  expect(report.summary.pctOfSales).toBe(87);
  expect(report.byReason.map((r) => [r.reason, r.cost])).toEqual([['prep_error', 44], ['other', 25], ['spoiled', 18]]);
  expect(report.byItem[0]).toMatchObject({ name: 'برجر', quantity: 2, cost: 44 });
  expect(report.entries[0]).toMatchObject({ name: 'لحمة', reasonLabel: 'أخرى', notes: 'وقعت على الأرض', userName: 'admin', cost: 25 });
  const old = waste.getWasteReport({ startDate: '2020-01-01', endDate: '2020-01-31' });
  expect(old.summary).toEqual({ entries: 0, cost: 0, pctOfSales: null });
  expect(old.entries).toEqual([]);
});

test('the cost stays what it was when a price changes later', () => {
  mockDb.prepare('UPDATE product_variants SET purchase_price = 50 WHERE id = ?').run(juice);
  expect(waste.getWasteReport().byItem.find((i) => i.name === 'عصير').cost).toBe(18);
});

test('a cashier without stock rights cannot log waste or read the report; the reasons list is open', () => {
  authService.login('cashier', 'cash123');
  expect(() => waste.recordWaste({ variantId: juice, quantity: 1, reason: 'spoiled' })).toThrow('صلاحية');
  expect(() => waste.getWasteReport()).toThrow();
  expect(waste.getReasons().map((r) => r.key)).toEqual(['spoiled', 'expired', 'prep_error', 'dropped', 'returned', 'staff_meal', 'other']);
});
