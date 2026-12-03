// Menu engineering view and supplier price rises, run on a real schema (so the SQL itself is proven,
// not just the logic): the view must agree with the restaurant pack's cards, costs stay admin-only,
// and a price rise only speaks up when it is big enough and the item actually sells.
const Database = require('better-sqlite3');
const fs = require('node:fs');
const path = require('node:path');

const mockDb = new Database(':memory:');
mockDb.pragma('foreign_keys = ON');

jest.mock('../../electron/database/db', () => ({ db: mockDb, dbPath: ':memory:' }));
jest.mock('../../electron/services/notifications.service', () => ({ notify: jest.fn() }));

const authService = require('../../electron/services/auth.service');
const { getMenuEngineering } = require('../../electron/services/menuEngineering.service');
const { priceChangeOf } = require('../../electron/services/ai/priceChange');
const aiRepo = require('../../electron/repositories/ai.repository');
const variantsRepo = require('../../electron/repositories/productVariants.repository');
const productsRepo = require('../../electron/repositories/products.repository');
const usersRepo = require('../../electron/repositories/users.repository');
const inventoryRepo = require('../../electron/repositories/inventory.repository');
const { InsightEngine } = require('../../electron/services/intelligence/insights/InsightEngine');

function makeVariant(name, { cost, price }) {
  const productId = productsRepo.create({ name, categoryId: null, description: '' });
  const variantId = variantsRepo.create({ productId, purchasePrice: cost, sellingPrice: price, stockQuantity: 50, lowStockThreshold: 1 });
  inventoryRepo.initializeVariantStock(inventoryRepo.getDefaultWarehouseId(), variantId, 50);
  return variantId;
}

// One sale of `qty` of an item `daysAgo` days back.
function sell(variantId, qty, daysAgo, price) {
  const sale = mockDb.prepare("INSERT INTO sales (total_amount, payment_method, created_at) VALUES (?, 'cash', datetime('now', ?))")
    .run(qty * price, `-${daysAgo} days`).lastInsertRowid;
  mockDb.prepare('INSERT INTO sale_items (sale_id, variant_id, quantity, unit_price) VALUES (?, ?, ?, ?)').run(sale, variantId, qty, price);
}

function bought(supplierId, variantId, price, daysAgo) {
  const id = mockDb.prepare(`INSERT INTO purchases (supplier_id, invoice_number, total_amount, remaining_amount, payment_status, created_at)
    VALUES (?, 'INV', ?, ?, 'unpaid', datetime('now', ?))`).run(supplierId, price, price, `-${daysAgo} days`).lastInsertRowid;
  mockDb.prepare('INSERT INTO purchase_items (purchase_id, variant_id, product_name, quantity, purchase_price) VALUES (?, ?, ?, 1, ?)').run(id, variantId, 'x', price);
}

const engine = () => new InsightEngine({ db: mockDb, now: () => new Date() });
const login = (u, p) => authService.login(u, p);

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  mockDb.exec(fs.readFileSync(path.join(__dirname, '../../electron/database/schema.sql'), 'utf-8'));
  inventoryRepo.createBranch({ name: 'الفرع الرئيسي' });
  const bcrypt = require('bcryptjs');
  usersRepo.create({ username: 'admin', passwordHash: bcrypt.hashSync('admin123', 4), role: 'admin', forcePasswordChange: false });
  usersRepo.create({ username: 'cashier', passwordHash: bcrypt.hashSync('cash123', 4), role: 'cashier', forcePasswordChange: false });
  login('admin', 'admin123');
});
afterAll(() => { console.log.mockRestore(); mockDb.close(); });

describe('priceChangeOf', () => {
  test('compares the newest price with the one before it, to one decimal', () => {
    expect(priceChangeOf([120, 100])).toEqual({ previousPrice: 100, lastPrice: 120, changePct: 20 });
    expect(priceChangeOf([96.5, 100])).toEqual({ previousPrice: 100, lastPrice: 96.5, changePct: -3.5 });
  });

  test('with fewer than two usable prices it does not guess', () => {
    expect(priceChangeOf([])).toBeNull();
    expect(priceChangeOf([100])).toBeNull();
    expect(priceChangeOf([100, 0])).toBeNull();
    expect(priceChangeOf([0, 100])).toBeNull();
  });
});

describe('recent purchase prices', () => {
  test('newest first, only from the chosen supplier when one is given', () => {
    const a = mockDb.prepare("INSERT INTO suppliers (name) VALUES ('أ')").run().lastInsertRowid;
    const b = mockDb.prepare("INSERT INTO suppliers (name) VALUES ('ب')").run().lastInsertRowid;
    const v = makeVariant('زيت', { cost: 50, price: 70 });
    bought(a, v, 50, 30);
    bought(b, v, 40, 20);
    bought(a, v, 55, 10);
    expect(aiRepo.getRecentPurchasePrices(v, a)).toEqual([55, 50]);
    expect(aiRepo.getRecentPurchasePrices(v, null)).toEqual([55, 40]);
    expect(aiRepo.getRecentPurchasePrices(v, b)).toEqual([40]);
    expect(aiRepo.getRecentPurchasePrices(9999, null)).toEqual([]);
  });
});

describe('supplier price rise insight', () => {
  let supplier;
  beforeAll(() => {
    supplier = mockDb.prepare("INSERT INTO suppliers (name) VALUES ('سوق العبور')").run().lastInsertRowid;
  });
  const riseOf = (variantId) => engine().run('retail').insights.find((i) => i.id === `price-rise:${variantId}:${supplier}`);

  test('a big rise on an item that sells is reported with its cost per month', () => {
    const tomato = makeVariant('طماطم', { cost: 20, price: 30 });
    bought(supplier, tomato, 100, 30);
    bought(supplier, tomato, 120, 3);
    for (let d = 1; d <= 20; d += 1) sell(tomato, 2, d, 30); // about 2 a day
    const found = riseOf(tomato);
    expect(found).toMatchObject({ kind: 'supplier_price_rise', severity: 'warning', data: { changePct: 20, previousPrice: 100, lastPrice: 120 } });
    expect(found.title).toContain('سوق العبور');
    expect(found.impactEGP).toBeGreaterThan(0);
    expect(found.action).toEqual({ page: 'suppliers', label: 'قارن الموردين' });
  });

  test('a small rise, an item that does not sell, and a price cut stay quiet', () => {
    const small = makeVariant('بصل', { cost: 10, price: 15 });
    bought(supplier, small, 100, 30);
    bought(supplier, small, 103, 3);
    for (let d = 1; d <= 20; d += 1) sell(small, 2, d, 15);
    expect(riseOf(small)).toBeUndefined();

    const unsold = makeVariant('زعفران', { cost: 10, price: 15 });
    bought(supplier, unsold, 100, 30);
    bought(supplier, unsold, 150, 3);
    expect(riseOf(unsold)).toBeUndefined();

    const cut = makeVariant('خيار', { cost: 10, price: 15 });
    bought(supplier, cut, 100, 30);
    bought(supplier, cut, 80, 3);
    for (let d = 1; d <= 20; d += 1) sell(cut, 2, d, 15);
    expect(riseOf(cut)).toBeUndefined();
  });

  test('the detector query runs on the real schema without failing', () => {
    expect(engine().run('retail').summary.failedDetectors).toBe(0);
  });

  test('a rise older than the window is not news any more', () => {
    const old = makeVariant('ثوم', { cost: 10, price: 15 });
    bought(supplier, old, 100, 300);
    bought(supplier, old, 140, 200);
    for (let d = 1; d <= 20; d += 1) sell(old, 2, d, 15);
    expect(riseOf(old)).toBeUndefined();
  });
});

describe('menu engineering view', () => {
  // [name, cost, price, units]: avg margin ends near 27, popular = about 14 units
  const MENU = [['شاورما', 20, 60, 30], ['بيتزا', 15, 60, 30], ['برجر كريسبي', 40, 50, 30], ['بطاطس', 50, 62, 30], ['سلطة جمبري', 10, 80, 2], ['شوربة عدس', 15, 20, 2]];
  const ids = {};

  beforeAll(() => {
    mockDb.exec('DELETE FROM sale_items; DELETE FROM sales;'); // the price-rise tests above left sold items behind
    for (const [name, cost, price, units] of MENU) {
      ids[name] = makeVariant(name, { cost, price });
      sell(ids[name], units, 3, price);
    }
  });

  test('every costed dish lands in one group, sorted by sales, and matches the engine cards', () => {
    const view = getMenuEngineering();
    expect(view.ready).toBe(true);
    const names = (list) => list.map((i) => i.name).sort();
    expect(names(view.quadrants.star)).toEqual(['بيتزا', 'شاورما']);
    expect(names(view.quadrants.plowhorse)).toEqual(['برجر كريسبي', 'بطاطس']);
    expect(names(view.quadrants.puzzle)).toEqual(['سلطة جمبري']);
    expect(names(view.quadrants.dog)).toEqual(['شوربة عدس']);

    // the cards the engine raises say the same thing about the same dishes (stars stay silent there)
    const cards = engine().run('cafe_restaurant').insights.filter((i) => i.kind === 'menu_engineering');
    const byClass = Object.fromEntries(cards.map((c) => [c.data.variantId, c.data.class]));
    expect(byClass[ids['برجر كريسبي']]).toBe('plowhorse');
    expect(byClass[ids['سلطة جمبري']]).toBe('puzzle');
    expect(byClass[ids['شوربة عدس']]).toBe('dog');
    expect(byClass[ids['شاورما']]).toBeUndefined();
  });

  test('only plowhorses get a suggested price, and it stays within 8% of today\'s', () => {
    const { quadrants } = getMenuEngineering();
    const burger = quadrants.plowhorse.find((i) => i.name === 'برجر كريسبي');
    expect(burger.suggestedPrice).toBe(54); // 50 + 4 (the 8% cap), rounded up to a half
    expect(burger.suggestedPrice).toBeLessThanOrEqual(burger.price * 1.08 + 0.5);
    for (const key of ['star', 'puzzle', 'dog']) for (const i of quadrants[key]) expect(i.suggestedPrice).toBeUndefined();
    expect(burger).toMatchObject({ margin: 10, marginPct: 20, units: 30 });
  });

  test('costs are the owner\'s business: a cashier is refused', () => {
    login('cashier', 'cash123');
    try {
      expect(() => getMenuEngineering()).toThrow();
    } finally {
      login('admin', 'admin123');
    }
  });

  test('with too few dishes or sales it says how far off it is instead of guessing', () => {
    mockDb.exec('DELETE FROM sale_items; DELETE FROM sales;');
    sell(ids['شاورما'], 5, 2, 60);
    const view = getMenuEngineering();
    expect(view).toEqual({ ready: false, costedItems: 1, units: 5 });
  });
});
