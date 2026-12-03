// Edge cases on a real schema: where a dish's cost comes from, and the price-change note on reorder suggestions.
const Database = require('better-sqlite3');
const fs = require('node:fs');
const path = require('node:path');

const mockDb = new Database(':memory:');
mockDb.pragma('foreign_keys = ON');

jest.mock('../../electron/database/db', () => ({ db: mockDb, dbPath: ':memory:' }));
jest.mock('../../electron/services/notifications.service', () => ({ notify: jest.fn() }));

const authService = require('../../electron/services/auth.service');
const { getMenuEngineering } = require('../../electron/services/menuEngineering.service');
const { suggestPurchaseQuantities } = require('../../electron/services/ai/inventoryInsights');
const variantsRepo = require('../../electron/repositories/productVariants.repository');
const productsRepo = require('../../electron/repositories/products.repository');
const usersRepo = require('../../electron/repositories/users.repository');
const inventoryRepo = require('../../electron/repositories/inventory.repository');

function makeVariant(name, { cost, price, stock = 50 }) {
  const productId = productsRepo.create({ name, categoryId: null, description: '' });
  const variantId = variantsRepo.create({ productId, purchasePrice: cost, sellingPrice: price, stockQuantity: stock, lowStockThreshold: 1 });
  inventoryRepo.initializeVariantStock(inventoryRepo.getDefaultWarehouseId(), variantId, stock);
  return variantId;
}
function sell(variantId, qty, daysAgo, price) {
  const sale = mockDb.prepare("INSERT INTO sales (total_amount, payment_method, created_at) VALUES (?, 'cash', datetime('now', ?))").run(qty * price, `-${daysAgo} days`).lastInsertRowid;
  mockDb.prepare('INSERT INTO sale_items (sale_id, variant_id, quantity, unit_price) VALUES (?, ?, ?, ?)').run(sale, variantId, qty, price);
}
function bought(supplierId, variantId, price, daysAgo) {
  const id = mockDb.prepare("INSERT INTO purchases (supplier_id, invoice_number, total_amount, remaining_amount, payment_status, created_at) VALUES (?, 'INV', ?, ?, 'unpaid', datetime('now', ?))")
    .run(supplierId, price, price, `-${daysAgo} days`).lastInsertRowid;
  mockDb.prepare('INSERT INTO purchase_items (purchase_id, variant_id, product_name, quantity, purchase_price) VALUES (?, ?, ?, 1, ?)').run(id, variantId, 'x', price);
}
const recipe = (dish, ingredient, quantity) => mockDb.prepare('INSERT INTO recipe_items (variant_id, ingredient_variant_id, quantity) VALUES (?, ?, ?)').run(dish, ingredient, quantity);
const clearSales = () => mockDb.exec('DELETE FROM sale_items; DELETE FROM sales;');

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  mockDb.exec(fs.readFileSync(path.join(__dirname, '../../electron/database/schema.sql'), 'utf-8'));
  inventoryRepo.createBranch({ name: 'الفرع الرئيسي' });
  const bcrypt = require('bcryptjs');
  usersRepo.create({ username: 'admin', passwordHash: bcrypt.hashSync('admin123', 4), role: 'admin', forcePasswordChange: false });
  authService.login('admin', 'admin123');
});
afterAll(() => { console.log.mockRestore(); mockDb.close(); });

describe('where a dish gets its cost from', () => {
  const filler = [];
  beforeAll(() => {
    // four plain dishes with a purchase price, so the menu is big and busy enough to classify
    for (const [name, cost] of [['أ', 30], ['ب', 30], ['ج', 30], ['د', 30]]) {
      const id = makeVariant(name, { cost, price: 50 });
      filler.push(id);
      sell(id, 20, 3, 50);
    }
  });
  const find = (view, name) => Object.values(view.quadrants).flat().find((i) => i.name === name);

  test('a complete recipe wins over the dish\'s own purchase price', () => {
    const flour = makeVariant('دقيق', { cost: 10, price: 0 });
    const dish = makeVariant('فطيرة', { cost: 45, price: 50 }); // own purchase price says margin 5
    recipe(dish, flour, 2); // recipe says cost 20, margin 30
    sell(dish, 20, 3, 50);
    sell(makeVariant('هـ', { cost: 30, price: 50 }), 20, 3, 50);
    const item = find(getMenuEngineering(), 'فطيرة');
    expect(item.margin).toBe(30);
  });

  test('a recipe with an unpriced ingredient is not trusted, and the dish falls back to its own cost', () => {
    const mystery = makeVariant('مكون بلا سعر', { cost: 0, price: 0 });
    const dish = makeVariant('طاجن', { cost: 40, price: 50 });
    recipe(dish, mystery, 1);
    sell(dish, 20, 3, 50);
    expect(find(getMenuEngineering(), 'طاجن').margin).toBe(10);
  });

  test('a dish with no cost at all is left out instead of showing a fake margin', () => {
    const nocost = makeVariant('بدون تكلفة', { cost: 0, price: 50 });
    sell(nocost, 20, 3, 50);
    expect(find(getMenuEngineering(), 'بدون تكلفة')).toBeUndefined();
  });
});

describe('reorder suggestions carry the supplier price change', () => {
  let supplier;
  beforeAll(() => { clearSales(); supplier = mockDb.prepare("INSERT INTO suppliers (name) VALUES ('مورد الأسعار')").run().lastInsertRowid; });
  const suggestion = (variantId) => suggestPurchaseQuantities().suggestions.find((s) => s.variantId === variantId);

  test('two invoices from the last supplier give the change; a single invoice gives none', () => {
    const rising = makeVariant('سكر', { cost: 20, price: 30, stock: 1 });
    bought(supplier, rising, 100, 20);
    bought(supplier, rising, 125, 5);
    sell(rising, 30, 3, 30);

    const single = makeVariant('ملح', { cost: 20, price: 30, stock: 1 });
    bought(supplier, single, 100, 5);
    sell(single, 30, 3, 30);

    expect(suggestion(rising).priceChange).toEqual({ previousPrice: 100, lastPrice: 125, changePct: 25 });
    expect(suggestion(single).priceChange).toBeNull();
  });
});
