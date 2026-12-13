// Food cost report on a real schema: recipe cost at today's ingredient prices,
// margin, food-cost %, what sold in the period net of returns, and who may see it.
const Database = require('better-sqlite3');
const fs = require('node:fs');
const path = require('node:path');

const mockDb = new Database(':memory:');
mockDb.pragma('foreign_keys = ON');

jest.mock('../../electron/database/db', () => ({ db: mockDb, dbPath: ':memory:' }));
jest.mock('../../electron/services/notifications.service', () => ({ notify: jest.fn() }));

const authService = require('../../electron/services/auth.service');
const foodCost = require('../../electron/services/foodCost.service');
const recipesService = require('../../electron/services/recipes.service');
const salesService = require('../../electron/services/sales.service');
const variantsRepo = require('../../electron/repositories/productVariants.repository');
const productsRepo = require('../../electron/repositories/products.repository');
const usersRepo = require('../../electron/repositories/users.repository');
const shiftsRepo = require('../../electron/repositories/shifts.repository');
const inventoryRepo = require('../../electron/repositories/inventory.repository');

function makeVariant(name, { cost, price, kind = 'stock' }) {
  const productId = productsRepo.create({ name, categoryId: null, description: '', kind });
  const variantId = variantsRepo.create({ productId, purchasePrice: cost, sellingPrice: price, stockQuantity: 500, lowStockThreshold: 1 });
  inventoryRepo.initializeVariantStock(inventoryRepo.getDefaultWarehouseId(), variantId, 500);
  return variantId;
}

let meat; let bun; let cheese; let burger; let cheap; let plain;

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  mockDb.exec(fs.readFileSync(path.join(__dirname, '../../electron/database/schema.sql'), 'utf-8'));
  inventoryRepo.createBranch({ name: 'الفرع الرئيسي' });
  const bcrypt = require('bcryptjs');
  usersRepo.create({ username: 'admin', passwordHash: bcrypt.hashSync('admin123', 4), role: 'admin', forcePasswordChange: false });
  usersRepo.create({ username: 'cashier', passwordHash: bcrypt.hashSync('cash123', 4), role: 'cashier', forcePasswordChange: false });
  authService.login('admin', 'admin123');
  shiftsRepo.openShift({ openingCash: 0, userId: usersRepo.getByUsername('admin').id, openedByName: 'admin' });

  meat = makeVariant('لحمة', { cost: 100, price: 0 }); // per kg
  bun = makeVariant('عيش', { cost: 2, price: 0 });
  cheese = makeVariant('جبنة', { cost: 0, price: 0 }); // no purchase price yet
  burger = makeVariant('برجر', { cost: 0, price: 80, kind: 'menu' });
  cheap = makeVariant('ساندوتش', { cost: 0, price: 20, kind: 'menu' });
  plain = makeVariant('مياه', { cost: 3, price: 10 }); // no recipe
  recipesService.setRecipe(burger, [{ variantId: meat, quantity: 0.2 }, { variantId: bun, quantity: 1 }]); // 22
  recipesService.setRecipe(cheap, [{ variantId: meat, quantity: 0.15 }, { variantId: cheese, quantity: 1 }]); // cheese has no price
});

afterAll(() => { console.log.mockRestore(); mockDb.close(); });

const today = () => new Date().toISOString().slice(0, 10);
const find = (report, id) => report.items.find((i) => i.variantId === id);

test('a dish is costed from its recipe: cost, margin and food-cost percent', () => {
  const report = foodCost.getFoodCostReport();
  expect(find(report, burger)).toMatchObject({ name: 'برجر', price: 80, cost: 22, margin: 58, foodCostPct: 27.5, status: 'ok', unitsSold: 0, profit: 0 });
  expect(report.range.endDate).toBe(today());
});

test('a recipe with an ingredient that has no purchase price is flagged and kept out of the totals', () => {
  salesService.createSale({ items: [{ variantId: cheap, quantity: 2 }], paymentMethod: 'cash' });
  const report = foodCost.getFoodCostReport();
  expect(find(report, cheap)).toMatchObject({ hasMissingPrice: true, status: 'missing_price' });
  expect(report.summary.missingPrice).toBe(1);
  expect(report.summary.revenue).toBe(0);
});

test('sales in the period give units, revenue and profit from the cost at the time of the sale', () => {
  salesService.createSale({ items: [{ variantId: burger, quantity: 3 }], paymentMethod: 'cash' });
  mockDb.prepare('UPDATE product_variants SET purchase_price = 200 WHERE id = ?').run(meat); // meat gets pricier later
  const report = foodCost.getFoodCostReport();
  expect(find(report, burger)).toMatchObject({ unitsSold: 3, revenue: 240, profit: 174, cost: 42 }); // today's recipe cost: 0.2*200+2
  expect(find(report, burger).foodCostPct).toBe(52.5);
  expect(find(report, burger).status).toBe('high');
  expect(report.summary).toMatchObject({ revenue: 240, profit: 174, cost: 66, highFoodCost: 1 });
  expect(report.summary.foodCostPct).toBe(27.5); // the sold cost is what it was when sold
});

test('returned units are taken off, and a day range with no sales shows none', () => {
  const sale = mockDb.prepare("SELECT id FROM sales ORDER BY id DESC LIMIT 1").get();
  mockDb.prepare('INSERT INTO returns (sale_id, variant_id, quantity, refund_amount) VALUES (?, ?, 1, 80)').run(sale.id, burger);
  expect(find(foodCost.getFoodCostReport(), burger).unitsSold).toBe(2);
  const old = foodCost.getFoodCostReport({ startDate: '2020-01-01', endDate: '2020-01-31' });
  expect(find(old, burger).unitsSold).toBe(0);
  expect(old.summary.revenue).toBe(0);
});

test('a sold item with no recipe is listed apart and a recipe ingredient is not', () => {
  salesService.createSale({ items: [{ variantId: plain, quantity: 4 }], paymentMethod: 'cash' });
  const report = foodCost.getFoodCostReport();
  expect(report.noRecipe).toEqual([{ variantId: plain, name: 'مياه', unitsSold: 4 }]);
  expect(report.items.some((i) => i.variantId === plain)).toBe(false);
});

test('bad ranges are refused and a cashier cannot read the costs', () => {
  expect(() => foodCost.getFoodCostReport({ startDate: '2025-02-30', endDate: '2025-03-01' })).toThrow('الفترة غير صالحة');
  expect(() => foodCost.getFoodCostReport({ startDate: '2025-03-02', endDate: '2025-03-01' })).toThrow('الفترة غير صالحة');
  expect(() => foodCost.getFoodCostReport({ startDate: '2024-01-01', endDate: '2025-06-01' })).toThrow('أطول من سنة');
  expect(() => foodCost.getFoodCostReport({ startDate: '2025-03-01' })).toThrow('الفترة غير صالحة');
  authService.login('cashier', 'cash123');
  expect(() => foodCost.getFoodCostReport()).toThrow();
});
